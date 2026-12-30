package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import java.nio.charset.StandardCharsets;

public class BLEGattClient {
    public interface Listener {
        void onConnected(BluetoothDevice device);
        void onDisconnected(BluetoothDevice device);
        void onWriteComplete(BluetoothDevice device, boolean success);
    }

    private final Context context;
    private final Listener listener;
    private BluetoothGatt gatt;

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                g.discoverServices();
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                listener.onDisconnected(g.getDevice());
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) {
                listener.onConnected(g.getDevice());
            }
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic ch, int status) {
            listener.onWriteComplete(g.getDevice(), status == BluetoothGatt.GATT_SUCCESS);
        }
    };

    public BLEGattClient(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    @SuppressLint("MissingPermission")
    public void connect(BluetoothDevice device) {
        if (device == null) return;
        gatt = device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE);
    }

    @SuppressLint("MissingPermission")
    public boolean writePacket(String jsonPayload) {
        if (gatt == null) return false;
        BluetoothGattService service = gatt.getService(BLEProtocol.SERVICE_UUID);
        if (service == null) return false;
        BluetoothGattCharacteristic ch = service.getCharacteristic(BLEProtocol.MESSAGE_CHAR_UUID);
        if (ch == null) return false;
        ch.setValue(jsonPayload.getBytes(StandardCharsets.UTF_8));
        return gatt.writeCharacteristic(ch);
    }

    @SuppressLint("MissingPermission")
    public void close() {
        if (gatt != null) {
            gatt.disconnect();
            gatt.close();
            gatt = null;
        }
    }
}
