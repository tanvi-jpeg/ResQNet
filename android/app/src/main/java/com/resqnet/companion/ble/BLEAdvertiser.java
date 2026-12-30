package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.content.Context;
import android.os.ParcelUuid;

public class BLEAdvertiser {
    private final Context context;
    private BluetoothLeAdvertiser advertiser;
    private boolean advertising = false;

    private final AdvertiseCallback callback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            advertising = true;
        }

        @Override
        public void onStartFailure(int errorCode) {
            advertising = false;
        }
    };

    public BLEAdvertiser(Context context) {
        this.context = context;
    }

    @SuppressLint("MissingPermission")
    public void start() {
        if (advertising) return;
        BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) return;
        advertiser = adapter.getBluetoothLeAdvertiser();
        if (advertiser == null) return;

        AdvertiseSettings settings = new AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
                .setConnectable(true)
                .setTimeout(0)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_HIGH)
                .build();

        AdvertiseData data = new AdvertiseData.Builder()
                .setIncludeDeviceName(true)
                .addServiceUuid(new ParcelUuid(BLEProtocol.SERVICE_UUID))
                .build();

        advertiser.startAdvertising(settings, data, callback);
    }

    @SuppressLint("MissingPermission")
    public void stop() {
        if (!advertising || advertiser == null) return;
        advertiser.stopAdvertising(callback);
        advertising = false;
    }
}
