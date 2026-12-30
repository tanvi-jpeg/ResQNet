package com.resqnet.companion.ble;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Binder;
import android.os.Build;
import android.os.IBinder;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Foreground BLE relay service coordinating scanning, advertising, GATT server/client,
 * and store-and-forward relaying with Android 8.0–14+ lifecycle support.
 */
public class BLEMessageService extends Service {
    public static final String EXTRA_ROLE = "extra_role";
    private static final String CHANNEL_ID = "resqnet_ble_relay";
    private static final int NOTIFICATION_ID = 3201;

    public class LocalBinder extends Binder {
        public BLEMessageService getService() {
            return BLEMessageService.this;
        }
    }

    private final IBinder binder = new LocalBinder();
    private BLEManager bleManager;
    private boolean started = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        bleManager = new BLEManager(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String role = intent != null && intent.hasExtra(EXTRA_ROLE)
                ? intent.getStringExtra(EXTRA_ROLE)
                : "volunteer";
        if (!BLEManager.hasRequiredPermissions(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            startForegroundSafely(buildNotification("ResQNet relay active — listening for nearby emergency devices."));
        } catch (SecurityException | RuntimeException ignored) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!started && bleManager != null) {
            started = bleManager.start(role);
            if (!started) {
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return START_NOT_STICKY;
            }
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (bleManager != null) {
            bleManager.stop();
        }
        started = false;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    public BLEManager getBleManager() {
        return bleManager;
    }

    private void startForegroundSafely(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private Notification buildNotification(String text) {
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("ResQNet Emergency Relay")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "ResQNet Emergency Relay",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Keeps emergency Bluetooth message relay active in the background.");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }
}
