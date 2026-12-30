package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.os.Build;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * Multi-peer BLE GATT client supporting concurrent connections, MTU negotiation,
 * ACK notification subscription, and sequential fragmented packet writes.
 */
public class BLEGattClient {
    public interface Listener {
        void onConnected(BluetoothDevice device);
        void onDisconnected(BluetoothDevice device);
        void onWriteComplete(BluetoothDevice device, String messageId, boolean success);
        void onAckReceived(BluetoothDevice device, String ackJson);
    }

    private static final class PendingFrame {
        final String messageId;
        final byte[] data;
        final boolean isFinalFrame;

        PendingFrame(String messageId, byte[] data, boolean isFinalFrame) {
            this.messageId = messageId;
            this.data = data;
            this.isFinalFrame = isFinalFrame;
        }
    }

    private static final class PeerState {
        BluetoothGatt gatt;
        int negotiatedMtu = BLEProtocol.DEFAULT_MTU;
        boolean writing = false;
        PendingFrame activeFrame = null;
        final Queue<PendingFrame> writeQueue = new ConcurrentLinkedQueue<>();
    }

    private final Context context;
    private final Listener listener;
    private final Map<String, PeerState> peers = new ConcurrentHashMap<>();
    private final BLEProtocol.PacketReassembler ackReassembler = new BLEProtocol.PacketReassembler();

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            BluetoothDevice device = g.getDevice();
            String addr = device != null ? device.getAddress() : null;
            if (addr == null) return;
            try {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    if (!g.requestMtu(BLEProtocol.REQUESTED_MTU)) {
                        g.discoverServices();
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    PeerState state = peers.remove(addr);
                    ackReassembler.clearPeer(addr);
                    if (state != null) {
                        state.writing = false;
                        state.activeFrame = null;
                        state.writeQueue.clear();
                    }
                    try {
                        g.close();
                    } catch (SecurityException | RuntimeException ignored) {
                        // Already closed
                    }
                    listener.onDisconnected(device);
                }
            } catch (SecurityException | RuntimeException ignored) {
                // Permission revoked mid-callback
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            String addr = g.getDevice() != null ? g.getDevice().getAddress() : null;
            PeerState state = addr != null ? peers.get(addr) : null;
            if (state != null && status == BluetoothGatt.GATT_SUCCESS && mtu >= BLEProtocol.DEFAULT_MTU) {
                state.negotiatedMtu = mtu;
            }
            try {
                g.discoverServices();
            } catch (SecurityException | RuntimeException ignored) {
                // Disconnect race
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        @SuppressWarnings("deprecation")
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (status != BluetoothGatt.GATT_SUCCESS) return;
            BluetoothGattService service = g.getService(BLEProtocol.SERVICE_UUID);
            if (service == null) return;

            BluetoothGattCharacteristic ackChar = service.getCharacteristic(BLEProtocol.ACK_CHAR_UUID);
            if (ackChar != null) {
                try {
                    g.setCharacteristicNotification(ackChar, true);
                    BluetoothGattDescriptor cccd = ackChar.getDescriptor(BLEProtocol.CCCD_UUID);
                    if (cccd != null) {
                        byte[] enable = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            g.writeDescriptor(cccd, enable);
                        } else {
                            cccd.setValue(enable);
                            g.writeDescriptor(cccd);
                        }
                    }
                } catch (SecurityException | RuntimeException ignored) {
                    // Continue even if notification descriptor write is unsupported
                }
            }
            listener.onConnected(g.getDevice());
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic ch, int status) {
            String addr = g.getDevice() != null ? g.getDevice().getAddress() : null;
            PeerState state = addr != null ? peers.get(addr) : null;
            if (state == null) return;
            boolean ok = status == BluetoothGatt.GATT_SUCCESS;
            PendingFrame finished = state.activeFrame;
            state.activeFrame = null;
            state.writing = false;
            if (finished != null && (!ok || finished.isFinalFrame)) {
                listener.onWriteComplete(g.getDevice(), finished.messageId, ok);
            }
            if (!ok && finished != null) {
                // Drop remaining fragments of the failed message to avoid corrupt reassembly
                state.writeQueue.removeIf(f -> f.messageId != null && f.messageId.equals(finished.messageId));
            }
            drainPeerQueue(addr, state);
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic ch, byte[] value) {
            handleAckBytes(g.getDevice(), ch, value);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic ch) {
            handleAckBytes(g.getDevice(), ch, ch != null ? ch.getValue() : null);
        }
    };

    private void handleAckBytes(BluetoothDevice device, BluetoothGattCharacteristic ch, byte[] value) {
        if (ch == null || !BLEProtocol.ACK_CHAR_UUID.equals(ch.getUuid()) || value == null) return;
        String addr = device != null ? device.getAddress() : "peer";
        String ackJson = ackReassembler.acceptFrame(addr, value);
        if (ackJson != null) {
            listener.onAckReceived(device, ackJson);
        }
    }

    public BLEGattClient(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    @SuppressLint("MissingPermission")
    public void connect(BluetoothDevice device) {
        if (device == null || device.getAddress() == null) return;
        String addr = device.getAddress();
        if (peers.containsKey(addr)) return;
        try {
            PeerState state = new PeerState();
            peers.put(addr, state);
            BluetoothGatt gatt = device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
            if (gatt == null) {
                peers.remove(addr);
                return;
            }
            state.gatt = gatt;
        } catch (SecurityException | RuntimeException ignored) {
            peers.remove(addr);
        }
    }

    public int writePacketToAllExcept(String jsonPayload, String messageId, String excludeAddress) {
        int queuedPeers = 0;
        for (Map.Entry<String, PeerState> entry : peers.entrySet()) {
            String addr = entry.getKey();
            if (excludeAddress != null && excludeAddress.equalsIgnoreCase(addr)) {
                continue;
            }
            if (writePacketToDevice(addr, jsonPayload, messageId)) {
                queuedPeers++;
            }
        }
        return queuedPeers;
    }

    public boolean writePacketToDevice(String address, String jsonPayload, String messageId) {
        PeerState state = address != null ? peers.get(address) : null;
        if (state == null || state.gatt == null || jsonPayload == null || jsonPayload.isEmpty()) {
            return false;
        }
        int maxWriteBytes = Math.max(20, state.negotiatedMtu - 3);
        List<byte[]> frames;
        try {
            frames = BLEProtocol.fragmentPacket(jsonPayload, maxWriteBytes);
        } catch (IllegalArgumentException e) {
            return false;
        }
        if (frames.isEmpty()) return false;

        for (int i = 0; i < frames.size(); i++) {
            state.writeQueue.offer(new PendingFrame(messageId, frames.get(i), i == frames.size() - 1));
        }
        drainPeerQueue(address, state);
        return true;
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    private synchronized void drainPeerQueue(String address, PeerState state) {
        if (state == null || state.writing || state.gatt == null) return;
        PendingFrame next = state.writeQueue.poll();
        if (next == null) return;
        try {
            BluetoothGattService service = state.gatt.getService(BLEProtocol.SERVICE_UUID);
            if (service == null) {
                state.writeQueue.clear();
                return;
            }
            BluetoothGattCharacteristic ch = service.getCharacteristic(BLEProtocol.MESSAGE_CHAR_UUID);
            if (ch == null) {
                state.writeQueue.clear();
                return;
            }
            state.writing = true;
            state.activeFrame = next;
            boolean started;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                started = state.gatt.writeCharacteristic(
                        ch, next.data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                ) == BluetoothGatt.GATT_SUCCESS;
            } else {
                ch.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                ch.setValue(next.data);
                started = state.gatt.writeCharacteristic(ch);
            }
            if (!started) {
                state.writing = false;
                state.activeFrame = null;
                listener.onWriteComplete(state.gatt.getDevice(), next.messageId, false);
            }
        } catch (SecurityException | RuntimeException ignored) {
            state.writing = false;
            state.activeFrame = null;
        }
    }

    @SuppressLint("MissingPermission")
    public void close() {
        ackReassembler.clearAll();
        for (PeerState state : peers.values()) {
            state.writeQueue.clear();
            state.writing = false;
            if (state.gatt != null) {
                try {
                    state.gatt.disconnect();
                    state.gatt.close();
                } catch (SecurityException | RuntimeException ignored) {
                    // Ignore close failure
                }
            }
        }
        peers.clear();
    }

    public java.util.List<String> getConnectedDeviceAddresses() {
        return new java.util.ArrayList<>(peers.keySet());
    }
}
