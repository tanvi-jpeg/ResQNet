package com.resqnet.companion;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import com.resqnet.companion.ble.BLEMessageService;
import com.resqnet.companion.ble.BLEProtocol;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {
    private static final int REQ_PERMISSIONS = 4001;
    private TextView statusText;
    private boolean serviceRunning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        statusText = findViewById(R.id.tv_ble_status);
        Button btnToggle = findViewById(R.id.btn_toggle_ble);
        TextView uuidText = findViewById(R.id.tv_service_uuid);
        uuidText.setText("Service UUID: " + BLEProtocol.SERVICE_UUID.toString());

        btnToggle.setOnClickListener(v -> {
            if (!hasPermissions()) {
                requestBlePermissions();
                return;
            }
            Intent svc = new Intent(this, BLEMessageService.class);
            if (!serviceRunning) {
                startService(svc);
                serviceRunning = true;
                btnToggle.setText("Stop BLE Relay");
                statusText.setText("BLE Relay Active — Scanning & Advertising");
            } else {
                stopService(svc);
                serviceRunning = false;
                btnToggle.setText("Start BLE Relay");
                statusText.setText("BLE Relay Stopped");
            }
        });
    }

    private boolean hasPermissions() {
        List<String> required = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            required.add(Manifest.permission.BLUETOOTH_SCAN);
            required.add(Manifest.permission.BLUETOOTH_ADVERTISE);
            required.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        required.add(Manifest.permission.ACCESS_FINE_LOCATION);
        for (String perm : required) {
            if (ActivityCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        return true;
    }

    private void requestBlePermissions() {
        List<String> perms = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            perms.add(Manifest.permission.BLUETOOTH_SCAN);
            perms.add(Manifest.permission.BLUETOOTH_ADVERTISE);
            perms.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        perms.add(Manifest.permission.ACCESS_FINE_LOCATION);
        ActivityCompat.requestPermissions(this, perms.toArray(new String[0]), REQ_PERMISSIONS);
    }
}
