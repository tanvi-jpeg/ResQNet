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

    private final Context appContext;
    private final BLEDeviceManager deviceManager = new BLEDeviceManager();
    private final BLEConnectionManager connectionManager = new BLEConnectionManager();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BLEScanner scanner;
    private final BLEAdvertiser advertiser;
    private final BLEGattServer gattServer;
    private final BLEGattClient gattClient;
    private final BLEMessageHandler messageHandler;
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
                // Automatically forward queued offline packets when a new relay/rescuer connects
                messageHandler.drainPendingRelayQueue(device.getAddress());
            }

            @Override
            public void onDisconnected(BluetoothDevice device) {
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
                if (!connectionManager.isConnected(device.getAddress()) && hasConnectPermission(appContext)) {
                    gattClient.connect(device);
                }
            }

            @Override
            public void onScanError(int errorCode) {
                // Handled gracefully without crashing
            }
        });

        this.messageHandler = new BLEMessageHandler(db, new BLEMessageHandler.RelayListener() {
            @Override
            public void onMessageAccepted(MessageEntity entity) {
                // UI / notification bridge hook
            }

            @Override
            public void onForwardRequired(String nextPacketJson, String excludeDeviceAddress) {
                String messageId = extractMessageId(nextPacketJson);
                int sent = gattClient.writePacketToAllExcept(nextPacketJson, messageId, excludeDeviceAddress);
                if (sent == 0 && messageId != null) {
                    messageHandler.recordWriteResult(messageId, false);
                }
            }

            @Override
            public void onSendToPeerRequired(String packetJson, String targetDeviceAddress) {
                String messageId = extractMessageId(packetJson);
                boolean queued = gattClient.writePacketToDevice(targetDeviceAddress, packetJson, messageId);
                if (!queued && messageId != null) {
                    messageHandler.recordWriteResult(messageId, false);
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
                // Relay queue and message status already updated in Room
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
