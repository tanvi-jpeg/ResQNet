package com.resqnet.companion.ble;

import android.Manifest;
import android.bluetooth.BluetoothDevice;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.ResQNetDatabase;
import org.json.JSONObject;

public class BLEManager {
    private static final long RETRY_DELAY_MS = 2500L;

    public interface UiListener {
        void onLog(String message);
        void onPeerDiscovered(BluetoothDevice device, int rssi);
        void onPeerConnected(BluetoothDevice device);
        void onPeerDisconnected(BluetoothDevice device);
        void onMessageAccepted(MessageEntity entity);
        void onAckReceived(String messageId, String status);
    }

    private final Context appContext;
    private final BLEDeviceManager deviceManager = new BLEDeviceManager();
    private final BLEConnectionManager connectionManager = new BLEConnectionManager();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BLEScanner scanner;
    private final BLEAdvertiser advertiser;
    private final BLEGattServer gattServer;
    private final BLEGattClient gattClient;
    private final BLEMessageHandler messageHandler;
    private volatile UiListener uiListener;
    private String localRole = "victim";
    private boolean running = false;

    public BLEManager(Context context) {
        this.appContext = context.getApplicationContext();
        ResQNetDatabase db = ResQNetDatabase.getInstance(appContext);
        this.advertiser = new BLEAdvertiser(appContext);

        this.gattClient = new BLEGattClient(appContext, new BLEGattClient.Listener() {
            @Override
            public void onConnected(BluetoothDevice device) {
                connectionManager.markConnected(device);
                deviceManager.recordDevice(device);
                notifyUiLog("Connected to peer: " + device.getAddress());
                UiListener cb = uiListener;
                if (cb != null) mainHandler.post(() -> cb.onPeerConnected(device));
                // Automatically forward queued offline packets when a new relay/rescuer connects
                messageHandler.drainPendingRelayQueue(device.getAddress());
            }

            @Override
            public void onDisconnected(BluetoothDevice device) {
                notifyUiLog("Disconnected from peer: " + device.getAddress());
                UiListener cb = uiListener;
                if (cb != null) mainHandler.post(() -> cb.onPeerDisconnected(device));
                if (running && connectionManager.markDisconnectedAndShouldRetry(device)) {
                    mainHandler.postDelayed(() -> {
                        if (running && hasConnectPermission(appContext)) {
                            gattClient.connect(device);
                        }
                    }, RETRY_DELAY_MS);
                }
            }

            @Override
            public void onWriteComplete(BluetoothDevice device, String messageId, boolean success) {
                notifyUiLog(success
                        ? "Packet written to " + device.getAddress() + " (" + messageId + ")"
                        : "Write failed for " + device.getAddress() + " (" + messageId + ")");
                messageHandler.recordWriteResult(messageId, success);
            }

            @Override
            public void onAckReceived(BluetoothDevice device, String ackJson) {
                messageHandler.handleIncomingAck(ackJson);
            }
        });

        this.gattServer = new BLEGattServer(appContext, (device, jsonPayload) -> {
            if (device != null) {
                deviceManager.recordDevice(device);
            }
            String sourceAddr = device != null ? device.getAddress() : null;
            messageHandler.handleIncomingJson(jsonPayload, localRole, sourceAddr);
        });

        this.scanner = new BLEScanner(appContext, new BLEScanner.Listener() {
            @Override
            public void onNodeDiscovered(BluetoothDevice device, int rssi) {
                deviceManager.recordDevice(device);
                UiListener cb = uiListener;
                if (cb != null) mainHandler.post(() -> cb.onPeerDiscovered(device, rssi));
                if (running && !connectionManager.isConnected(device.getAddress()) && hasConnectPermission(appContext)) {
                    gattClient.connect(device);
                }
            }

            @Override
            public void onScanError(int errorCode) {
                notifyUiLog("BLE scan error code: " + errorCode);
            }
        });

        this.messageHandler = new BLEMessageHandler(db, new BLEMessageHandler.RelayListener() {
            @Override
            public void onMessageAccepted(MessageEntity entity) {
                notifyUiLog("Accepted packet " + entity.messageId + " (hops=" + entity.hopCount + ")");
                UiListener cb = uiListener;
                if (cb != null) mainHandler.post(() -> cb.onMessageAccepted(entity));
            }

            @Override
            public void onForwardRequired(String nextPacketJson, String excludeDeviceAddress) {
                String messageId = extractMessageId(nextPacketJson);
                int sent = gattClient.writePacketToAllExcept(nextPacketJson, messageId, excludeDeviceAddress);
                if (sent == 0 && messageId != null) {
                    messageHandler.onNoPeerAvailable(messageId);
                    notifyUiLog("Queued " + messageId + " — waiting for a nearby peer.");
                } else if (messageId != null) {
                    notifyUiLog("Sending " + messageId + " to " + sent + " peer(s).");
                }
            }

            @Override
            public void onSendToPeerRequired(String packetJson, String targetDeviceAddress) {
                String messageId = extractMessageId(packetJson);
                boolean queued = gattClient.writePacketToDevice(targetDeviceAddress, packetJson, messageId);
                if (!queued && messageId != null) {
                    messageHandler.onNoPeerAvailable(messageId);
                    notifyUiLog("Peer " + targetDeviceAddress + " unavailable; kept " + messageId + " queued.");
                }
            }

            @Override
            public void onAckReady(String ackJson, String targetDeviceAddress) {
                if (targetDeviceAddress != null) {
                    BluetoothDevice target = gattServer.getConnectedClients().get(targetDeviceAddress);
                    if (target == null) {
                        target = deviceManager.getDevice(targetDeviceAddress);
                    }
                    if (target != null) {
                        gattServer.sendAcknowledgement(target, ackJson);
                        return;
                    }
                }
                for (BluetoothDevice d : gattServer.getConnectedClients().values()) {
                    gattServer.sendAcknowledgement(d, ackJson);
                }
            }

            @Override
            public void onAckReceived(String messageId, String status) {
                notifyUiLog("ACK received for " + messageId + ": " + status);
                UiListener cb = uiListener;
                if (cb != null) mainHandler.post(() -> cb.onAckReceived(messageId, status));
            }
        });
    }

    public static boolean hasRequiredPermissions(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
                    && ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_ADVERTISE) == PackageManager.PERMISSION_GRANTED
                    && ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean hasConnectPermission(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    public boolean start(String role) {
        this.localRole = role != null ? role : "victim";
        if (!deviceManager.isBluetoothEnabled(appContext) || !hasRequiredPermissions(appContext)) {
            return false;
        }
        running = true;
        messageHandler.cleanupExpired();
        gattServer.start();
        advertiser.start();
        scanner.start();
        return true;
    }

    public void setUiListener(UiListener listener) {
        this.uiListener = listener;
    }

    private void notifyUiLog(String message) {
        UiListener cb = uiListener;
        if (cb != null) {
            mainHandler.post(() -> cb.onLog(message));
        }
    }

    public boolean startAdvertisingOnly() {
        if (!deviceManager.isBluetoothEnabled(appContext) || !hasRequiredPermissions(appContext)) {
            return false;
        }
        gattServer.start();
        advertiser.start();
        notifyUiLog("BLE advertising started.");
        return true;
    }

    public void stopAdvertisingOnly() {
        advertiser.stop();
        notifyUiLog("BLE advertising stopped.");
    }

    public boolean startScanningOnly() {
        if (!deviceManager.isBluetoothEnabled(appContext) || !hasRequiredPermissions(appContext)) {
            return false;
        }
        scanner.start();
        notifyUiLog("BLE scanning started.");
        return true;
    }

    public void stopScanningOnly() {
        scanner.stop();
        notifyUiLog("BLE scanning stopped.");
    }

    public boolean connectToDevice(String address) {
        if (!hasConnectPermission(appContext)) return false;
        BluetoothDevice device = deviceManager.getDevice(address);
        if (device == null) return false;
        gattClient.connect(device);
        notifyUiLog("Connecting to " + address + "...");
        return true;
    }

    public java.util.Map<String, BluetoothDevice> getDiscoveredDevices() {
        return deviceManager.getAllDevices();
    }

    public java.util.List<String> getConnectedAddresses() {
        return gattClient.getConnectedDeviceAddresses();
    }

    public boolean isAdvertising() {
        return advertiser.isAdvertising();
    }

    public boolean isScanning() {
        return scanner.isScanning();
    }

    public void drainPendingQueueNow() {
        messageHandler.drainPendingRelayQueue(null);
    }

    public void sendEmergencyPacket(JSONObject packet) {
        if (packet != null) {
            messageHandler.enqueueLocalPacket(packet);
        }
    }

    public void stop() {
        running = false;
        mainHandler.removeCallbacksAndMessages(null);
        scanner.stop();
        advertiser.stop();
        gattClient.close();
        gattServer.stop();
        messageHandler.shutdown();
    }

    private static String extractMessageId(String json) {
        try {
            return BLEProtocol.decodePacket(json).optString("message_id", null);
        } catch (Exception e) {
            return null;
        }
    }
}
