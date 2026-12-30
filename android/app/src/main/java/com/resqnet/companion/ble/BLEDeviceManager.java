package com.resqnet.companion.ble;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class BLEDeviceManager {
    private final Map<String, BluetoothDevice> discoveredDevices = new ConcurrentHashMap<>();
    private final Map<String, Long> lastSeenMap = new ConcurrentHashMap<>();

    public void recordDevice(BluetoothDevice device) {
        if (device == null || device.getAddress() == null) return;
        discoveredDevices.put(device.getAddress(), device);
        lastSeenMap.put(device.getAddress(), System.currentTimeMillis());
    }

    public BluetoothDevice getDevice(String address) {
        return discoveredDevices.get(address);
    }

    public Map<String, BluetoothDevice> getAllDevices() {
        return discoveredDevices;
    }

    public boolean isBluetoothEnabled(Context context) {
        BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        return adapter != null && adapter.isEnabled();
    }
}
