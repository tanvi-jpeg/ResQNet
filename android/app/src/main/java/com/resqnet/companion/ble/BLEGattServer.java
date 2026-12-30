package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.os.Build;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * BLE GATT peripheral server with CCCD notification descriptors,
 * connection tracking, MTU-aware packet reassembly, and Android 13+ compatibility.
 */
public class BLEGattServer {
    public interface MessageCallback {
        void onPacketReceived(BluetoothDevice device, String jsonPayload);
    }

    private final Context context;
    private final MessageCallback callback;
    private final BLEProtocol.PacketReassembler reassembler = new BLEProtocol.PacketReassembler();
    private final Map<String, BluetoothDevice> connectedClients = new ConcurrentHashMap<>();
    private final Map<String, Integer> clientMtuMap = new ConcurrentHashMap<>();
    private final Map<String, byte[]> lastAckByDevice = new ConcurrentHashMap<>();
    private BluetoothGattServer gattServer;

    private final BluetoothGattServerCallback serverCallback = new BluetoothGattServerCallback() {
        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            if (device == null || device.getAddress() == null) return;
            String addr = device.getAddress();
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                connectedClients.put(addr, device);
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connectedClients.remove(addr);
                clientMtuMap.remove(addr);
                lastAckByDevice.remove(addr);
                reassembler.clearPeer(addr);
            }
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int mtu) {
            if (device != null && device.getAddress() != null && mtu >= BLEProtocol.DEFAULT_MTU) {
                clientMtuMap.put(device.getAddress(), mtu);
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onCharacteristicWriteRequest(
                BluetoothDevice device,
                int requestId,
                BluetoothGattCharacteristic characteristic,
                boolean preparedWrite,
                boolean responseNeeded,
                int offset,
                byte[] value
        ) {
            try {
                if (characteristic != null && BLEProtocol.MESSAGE_CHAR_UUID.equals(characteristic.getUuid()) && value != null) {
                    String addr = device != null ? device.getAddress() : "peer";
                    String completeJson = reassembler.acceptFrame(addr, value);
                    if (completeJson != null) {
                        callback.onPacketReceived(device, completeJson);
                    }
                } else if (characteristic != null && BLEProtocol.ACK_CHAR_UUID.equals(characteristic.getUuid()) && value != null) {
                    String addr = device != null ? device.getAddress() : "peer";
                    String completeAck = reassembler.acceptFrame(addr, value);
                    if (completeAck != null) {
                        callback.onPacketReceived(device, completeAck);
                    }
                }
                if (responseNeeded && gattServer != null && device != null) {
                    gattServer.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value);
                }
            } catch (SecurityException | RuntimeException ignored) {
                // Prevent crash if permissions revoked or peer disconnects mid-write
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onCharacteristicReadRequest(
                BluetoothDevice device,
                int requestId,
                int offset,
                BluetoothGattCharacteristic characteristic
        ) {
            try {
                if (gattServer == null || device == null) return;
                byte[] data = new byte[0];
                if (characteristic != null && BLEProtocol.ACK_CHAR_UUID.equals(characteristic.getUuid())) {
                    byte[] saved = lastAckByDevice.get(device.getAddress());
                    if (saved != null) {
                        data = saved;
                    }
                }
                byte[] slice = offset >= data.length ? new byte[0] : Arrays.copyOfRange(data, offset, data.length);
                gattServer.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, slice);
            } catch (SecurityException | RuntimeException ignored) {
                // Ignore disconnect race
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onDescriptorWriteRequest(
                BluetoothDevice device,
                int requestId,
                BluetoothGattDescriptor descriptor,
                boolean preparedWrite,
                boolean responseNeeded,
                int offset,
                byte[] value
        ) {
            try {
                if (responseNeeded && gattServer != null && device != null) {
                    gattServer.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value);
                }
            } catch (SecurityException | RuntimeException ignored) {
                // Ignore disconnect race
            }
        }
    };

    public BLEGattServer(Context context, MessageCallback callback) {
        this.context = context;
        this.callback = callback;
    }

    @SuppressLint("MissingPermission")
    public void start() {
        if (gattServer != null) return;
        try {
            BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
            if (bm == null) return;
            gattServer = bm.openGattServer(context, serverCallback);
            if (gattServer == null) return;

            BluetoothGattService service = new BluetoothGattService(
                    BLEProtocol.SERVICE_UUID,
                    BluetoothGattService.SERVICE_TYPE_PRIMARY
            );
            BluetoothGattCharacteristic msgChar = new BluetoothGattCharacteristic(
                    BLEProtocol.MESSAGE_CHAR_UUID,
                    BluetoothGattCharacteristic.PROPERTY_WRITE
                            | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE
                            | BluetoothGattCharacteristic.PROPERTY_NOTIFY,
                    BluetoothGattCharacteristic.PERMISSION_WRITE
            );
            msgChar.addDescriptor(new BluetoothGattDescriptor(
                    BLEProtocol.CCCD_UUID,
                    BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE
            ));

            BluetoothGattCharacteristic ackChar = new BluetoothGattCharacteristic(
                    BLEProtocol.ACK_CHAR_UUID,
                    BluetoothGattCharacteristic.PROPERTY_READ
                            | BluetoothGattCharacteristic.PROPERTY_WRITE
                            | BluetoothGattCharacteristic.PROPERTY_NOTIFY,
                    BluetoothGattCharacteristic.PERMISSION_READ | BluetoothGattCharacteristic.PERMISSION_WRITE
            );
            ackChar.addDescriptor(new BluetoothGattDescriptor(
                    BLEProtocol.CCCD_UUID,
                    BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE
            ));

            service.addCharacteristic(msgChar);
            service.addCharacteristic(ackChar);
            gattServer.addService(service);
        } catch (SecurityException | RuntimeException ignored) {
            gattServer = null;
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    public void sendAcknowledgement(BluetoothDevice device, String ackJson) {
        if (gattServer == null || device == null || ackJson == null) return;
        try {
            BluetoothGattService service = gattServer.getService(BLEProtocol.SERVICE_UUID);
            if (service == null) return;
            BluetoothGattCharacteristic ackChar = service.getCharacteristic(BLEProtocol.ACK_CHAR_UUID);
            if (ackChar == null) return;
            byte[] payload = ackJson.getBytes(StandardCharsets.UTF_8);
            lastAckByDevice.put(device.getAddress(), payload);
            int maxBytes = Math.max(20, clientMtuMap.getOrDefault(device.getAddress(), BLEProtocol.DEFAULT_MTU) - 3);
            java.util.List<byte[]> frames = BLEProtocol.fragmentPacket(ackJson, maxBytes);
            for (byte[] frame : frames) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    gattServer.notifyCharacteristicChanged(device, ackChar, false, frame);
                } else {
                    ackChar.setValue(frame);
                    gattServer.notifyCharacteristicChanged(device, ackChar, false);
                }
            }
        } catch (SecurityException | RuntimeException ignored) {
            // Peer disconnected or permission revoked
        }
    }

    public Map<String, BluetoothDevice> getConnectedClients() {
        return connectedClients;
    }

    @SuppressLint("MissingPermission")
    public void stop() {
        reassembler.clearAll();
        connectedClients.clear();
        clientMtuMap.clear();
        lastAckByDevice.clear();
        if (gattServer != null) {
            try {
                gattServer.close();
            } catch (SecurityException | RuntimeException ignored) {
                // Ignore close failure
            }
            gattServer = null;
        }
    }
}
