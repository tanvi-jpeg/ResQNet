package com.resqnet.companion.ble;

import android.bluetooth.BluetoothDevice;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public class BLEConnectionManager {
    private static final int MAX_RETRIES = 3;
    private final Map<String, Integer> retryCounts = new ConcurrentHashMap<>();
    private final Map<String, Boolean> connectedState = new ConcurrentHashMap<>();

    public void markConnected(BluetoothDevice device) {
        if (device == null) return;
        connectedState.put(device.getAddress(), true);
        retryCounts.put(device.getAddress(), 0);
    }

    public boolean markDisconnectedAndShouldRetry(BluetoothDevice device) {
        if (device == null) return false;
        String addr = device.getAddress();
        connectedState.put(addr, false);
        int tries = retryCounts.getOrDefault(addr, 0) + 1;
        retryCounts.put(addr, tries);
        return tries <= MAX_RETRIES;
    }

    public boolean isConnected(String address) {
        return Boolean.TRUE.equals(connectedState.get(address));
    }
}
