package com.resqnet.companion.ble;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import androidx.annotation.Nullable;

/**
 * Foreground-ready BLE relay service shell coordinating scanning, advertising, and GATT server.
 */
public class BLEMessageService extends Service {
    private BLEManager bleManager;

    @Override
    public void onCreate() {
        super.onCreate();
        bleManager = new BLEManager(this);
        bleManager.start("volunteer");
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (bleManager != null) {
            bleManager.stop();
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
