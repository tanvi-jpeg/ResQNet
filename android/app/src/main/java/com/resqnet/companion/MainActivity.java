package com.resqnet.companion;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.resqnet.companion.ble.BLEMessageService;
import com.resqnet.companion.ble.BLEProtocol;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {
    private static final int REQ_PERMISSIONS = 4001;
    private static final int REQ_ENABLE_BT = 4002;
    private TextView statusText;
    private TextView connectivityText;
    private Button btnToggle;
    private boolean serviceRunning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        connectivityText = findViewById(R.id.tv_connectivity_status);
        statusText = findViewById(R.id.tv_ble_status);
        btnToggle = findViewById(R.id.btn_toggle_ble);
        TextView uuidText = findViewById(R.id.tv_service_uuid);
        uuidText.setText("ResQNet Nearby Relay Protocol v" + BLEProtocol.VERSION + " · Service " + BLEProtocol.SERVICE_UUID);

        btnToggle.setOnClickListener(v -> {
            if (!serviceRunning) {
                attemptStartRelay();
            } else {
                stopRelay();
            }
        });

        Button btnOpenSos = findViewById(R.id.btn_open_sos);
        Button btnOpenBleComm = findViewById(R.id.btn_open_ble_comm);
        Button btnOpenStatus = findViewById(R.id.btn_open_sos_status);

        btnOpenSos.setOnClickListener(v -> startActivity(new Intent(this, SosActivity.class)));
        btnOpenBleComm.setOnClickListener(v -> startActivity(new Intent(this, BleCommActivity.class)));
        btnOpenStatus.setOnClickListener(v -> startActivity(new Intent(this, SosStatusActivity.class)));

        updateConnectivityBadge();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateConnectivityBadge();
    }

    private void updateConnectivityBadge() {
        boolean online = isInternetAvailable(this);
        connectivityText.setText(online
                ? "Network: Internet detected (local Room + BLE relay active)"
                : "Network: Offline — operating in BLE store-and-forward mode");
    }

    public static boolean isInternetAvailable(Context context) {
        ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        Network active = cm.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private void attemptStartRelay() {
        if (!hasPermissions()) {
            requestBlePermissions();
            return;
        }
        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
        if (adapter == null) {
            statusText.setText("Bluetooth is not available on this device.");
            return;
        }
        if (!adapter.isEnabled()) {
            statusText.setText("Turn on Bluetooth to start emergency relay.");
            try {
                Intent enableBtIntent = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE);
                startActivityForResult(enableBtIntent, REQ_ENABLE_BT);
            } catch (SecurityException ignored) {
                requestBlePermissions();
            }
            return;
        }

        Intent svc = new Intent(this, BLEMessageService.class);
        svc.putExtra(BLEMessageService.EXTRA_ROLE, "volunteer");
        ContextCompat.startForegroundService(this, svc);
        serviceRunning = true;
        btnToggle.setText("Stop BLE Relay");
        statusText.setText("Emergency relay active — listening for nearby devices.");
    }

    private void stopRelay() {
        stopService(new Intent(this, BLEMessageService.class));
        serviceRunning = false;
        btnToggle.setText("Start BLE Relay");
        statusText.setText("Emergency relay stopped.");
    }

    private boolean hasPermissions() {
        List<String> required = buildRequiredPermissions();
        for (String perm : required) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
        }
        return true;
    }

    private List<String> buildRequiredPermissions() {
        List<String> perms = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            perms.add(Manifest.permission.BLUETOOTH_SCAN);
            perms.add(Manifest.permission.BLUETOOTH_ADVERTISE);
            perms.add(Manifest.permission.BLUETOOTH_CONNECT);
        } else {
            perms.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        return perms;
    }

    private void requestBlePermissions() {
        List<String> perms = buildRequiredPermissions();
        ActivityCompat.requestPermissions(this, perms.toArray(new String[0]), REQ_PERMISSIONS);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERMISSIONS) {
            if (hasPermissions()) {
                attemptStartRelay();
            } else {
                statusText.setText("Bluetooth and notification permissions are required to run relay.");
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_ENABLE_BT) {
            if (resultCode == RESULT_OK) {
                attemptStartRelay();
            } else {
                statusText.setText("Bluetooth must be turned on to relay emergency messages.");
            }
        }
    }
}
