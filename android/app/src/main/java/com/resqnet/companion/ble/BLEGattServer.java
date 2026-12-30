package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import java.nio.charset.StandardCharsets;

public class BLEGattServer {
    public interface MessageCallback {
        void onPacketReceived(BluetoothDevice device, String jsonPayload);
    }

    private final Context context;
    private final MessageCallback callback;
    private BluetoothGattServer gattServer;

    private final BluetoothGattServerCallback serverCallback = new BluetoothGattServerCallback() {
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
            if (BLEProtocol.MESSAGE_CHAR_UUID.equals(characteristic.getUuid()) && value != null) {
                String json = new String(value, StandardCharsets.UTF_8);
                callback.onPacketReceived(device, json);
            }
            if (responseNeeded && gattServer != null) {
                gattServer.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, value);
            }
        }
    };

    public BLEGattServer(Context context, MessageCallback callback) {
        this.context = context;
        this.callback = callback;
    }

    @SuppressLint("MissingPermission")
    public void start() {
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
                BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_NOTIFY,
                BluetoothGattCharacteristic.PERMISSION_WRITE
        );
        BluetoothGattCharacteristic ackChar = new BluetoothGattCharacteristic(
                BLEProtocol.ACK_CHAR_UUID,
                BluetoothGattCharacteristic.PROPERTY_READ | BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_NOTIFY,
                BluetoothGattCharacteristic.PERMISSION_READ | BluetoothGattCharacteristic.PERMISSION_WRITE
        );
        service.addCharacteristic(msgChar);
        service.addCharacteristic(ackChar);
        gattServer.addService(service);
    }

    @SuppressLint("MissingPermission")
    public void sendAcknowledgement(BluetoothDevice device, String ackJson) {
        if (gattServer == null || device == null) return;
        BluetoothGattService service = gattServer.getService(BLEProtocol.SERVICE_UUID);
        if (service == null) return;
        BluetoothGattCharacteristic ackChar = service.getCharacteristic(BLEProtocol.ACK_CHAR_UUID);
        if (ackChar == null) return;
        ackChar.setValue(ackJson.getBytes(StandardCharsets.UTF_8));
        gattServer.notifyCharacteristicChanged(device, ackChar, false);
    }

    @SuppressLint("MissingPermission")
    public void stop() {
        if (gattServer != null) {
            gattServer.close();
            gattServer = null;
        }
    }
}
