package com.resqnet.companion.ble;

import android.bluetooth.BluetoothDevice;
import android.content.Context;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.ResQNetDatabase;

public class BLEManager {
    private final BLEDeviceManager deviceManager = new BLEDeviceManager();
    private final BLEConnectionManager connectionManager = new BLEConnectionManager();
    private final BLEScanner scanner;
    private final BLEAdvertiser advertiser;
    private final BLEGattServer gattServer;
    private final BLEGattClient gattClient;
    private final BLEMessageHandler messageHandler;
    private String localRole = "victim";

    public BLEManager(Context context) {
        ResQNetDatabase db = ResQNetDatabase.getInstance(context);
        this.advertiser = new BLEAdvertiser(context);

        this.gattClient = new BLEGattClient(context, new BLEGattClient.Listener() {
            @Override
            public void onConnected(BluetoothDevice device) {
                connectionManager.markConnected(device);
            }

            @Override
            public void onDisconnected(BluetoothDevice device) {
                if (connectionManager.markDisconnectedAndShouldRetry(device)) {
                    gattClient.connect(device);
                }
            }

            @Override
            public void onWriteComplete(BluetoothDevice device, boolean success) {
                // Track relay completion status
            }
        });

        this.gattServer = new BLEGattServer(context, (device, jsonPayload) -> {
            deviceManager.recordDevice(device);
            handleIncoming(jsonPayload);
        });

        this.scanner = new BLEScanner(context, new BLEScanner.Listener() {
            @Override
            public void onNodeDiscovered(BluetoothDevice device, int rssi) {
                deviceManager.recordDevice(device);
                if (!connectionManager.isConnected(device.getAddress())) {
                    gattClient.connect(device);
                }
            }

            @Override
            public void onScanError(int errorCode) {
                // Log scan error safely without crashing
            }
        });

        this.messageHandler = new BLEMessageHandler(db, new BLEMessageHandler.RelayListener() {
            @Override
            public void onMessageAccepted(MessageEntity entity) {
                // UI / notification bridge hook
            }

            @Override
            public void onForwardRequired(String nextPacketJson) {
                gattClient.writePacket(nextPacketJson);
            }

            @Override
            public void onAckReady(String ackJson) {
                for (BluetoothDevice d : deviceManager.getAllDevices().values()) {
                    gattServer.sendAcknowledgement(d, ackJson);
                }
            }
        });
    }

    private void handleIncoming(String jsonPayload) {
        messageHandler.handleIncomingJson(jsonPayload, localRole);
    }

    public void start(String role) {
        this.localRole = role;
        gattServer.start();
        advertiser.start();
        scanner.start();
    }

    public void stop() {
        scanner.stop();
        advertiser.stop();
        gattClient.close();
        gattServer.stop();
    }
}
