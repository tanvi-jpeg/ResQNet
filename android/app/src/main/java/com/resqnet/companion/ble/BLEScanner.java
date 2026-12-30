package com.resqnet.companion.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.ParcelUuid;
import java.util.Collections;
import java.util.List;

public class BLEScanner {
    public interface Listener {
        void onNodeDiscovered(BluetoothDevice device, int rssi);
        void onScanError(int errorCode);
    }

    private final Context context;
    private final Listener listener;
    private BluetoothLeScanner scanner;
    private boolean scanning = false;

    private final ScanCallback callback = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            if (result != null && result.getDevice() != null) {
                listener.onNodeDiscovered(result.getDevice(), result.getRssi());
            }
        }

        @Override
        public void onScanFailed(int errorCode) {
            scanning = false;
            listener.onScanError(errorCode);
        }
    };

    public BLEScanner(Context context, Listener listener) {
        this.context = context;
        this.listener = listener;
    }

    @SuppressLint("MissingPermission")
    public void start() {
        if (scanning) return;
        BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null || !adapter.isEnabled()) return;
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) return;

        List<ScanFilter> filters = Collections.singletonList(
                new ScanFilter.Builder()
                        .setServiceUuid(new ParcelUuid(BLEProtocol.SERVICE_UUID))
                        .build()
        );
        ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
        try {
            scanner.startScan(filters, settings, callback);
            scanning = true;
        } catch (SecurityException | RuntimeException ignored) {
            scanning = false;
        }
    }

    @SuppressLint("MissingPermission")
    public void stop() {
        if (!scanning || scanner == null) return;
        try {
            scanner.stopScan(callback);
        } catch (SecurityException | RuntimeException ignored) {
            // Adapter turned off or permission revoked
        } finally {
            scanning = false;
        }
    }

    public boolean isScanning() {
        return scanning;
    }
}
