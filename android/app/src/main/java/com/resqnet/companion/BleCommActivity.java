package com.resqnet.companion;

import android.bluetooth.BluetoothDevice;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.IBinder;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import com.resqnet.companion.ble.BLEManager;
import com.resqnet.companion.ble.BLEMessageService;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.RelayQueueEntity;
import com.resqnet.companion.db.ResQNetDatabase;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class BleCommActivity extends AppCompatActivity {
    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor();
    private final List<String> logs = new ArrayList<>();

    private TextView tvStatus;
    private TextView tvRelayQueue;
    private TextView tvLog;
    private LinearLayout llDevices;

    private BLEMessageService boundService;
    private boolean isBound = false;

    private final BLEManager.UiListener uiListener = new BLEManager.UiListener() {
        @Override
        public void onLog(String message) {
            appendLog(message);
        }

        @Override
        public void onPeerDiscovered(BluetoothDevice device, int rssi) {
            appendLog("Discovered " + device.getAddress() + " (RSSI " + rssi + ")");
            refreshPeersAndStatus();
        }

        @Override
        public void onPeerConnected(BluetoothDevice device) {
            refreshPeersAndStatus();
            refreshRelayQueue();
        }

        @Override
        public void onPeerDisconnected(BluetoothDevice device) {
            refreshPeersAndStatus();
        }

        @Override
        public void onMessageAccepted(MessageEntity entity) {
            refreshRelayQueue();
        }

        @Override
        public void onAckReceived(String messageId, String status) {
            refreshRelayQueue();
        }
    };

    private final ServiceConnection serviceConnection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            BLEMessageService.LocalBinder binder = (BLEMessageService.LocalBinder) service;
            boundService = binder.getService();
            isBound = true;
            if (boundService.getBleManager() != null) {
                boundService.getBleManager().setUiListener(uiListener);
            }
            refreshPeersAndStatus();
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            if (boundService != null && boundService.getBleManager() != null) {
                boundService.getBleManager().setUiListener(null);
            }
            boundService = null;
            isBound = false;
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_ble_comm);

        tvStatus = findViewById(R.id.tv_ble_comm_status);
        tvRelayQueue = findViewById(R.id.tv_relay_queue);
        tvLog = findViewById(R.id.tv_ble_log);
        llDevices = findViewById(R.id.ll_discovered_devices);

        Button btnStartAdv = findViewById(R.id.btn_start_adv);
        Button btnStopAdv = findViewById(R.id.btn_stop_adv);
        Button btnStartScan = findViewById(R.id.btn_start_scan);
        Button btnStopScan = findViewById(R.id.btn_stop_scan);
        Button btnSendQueued = findViewById(R.id.btn_send_queued);

        btnStartAdv.setOnClickListener(v -> {
            BLEManager mgr = getManager();
            if (mgr == null || !mgr.startAdvertisingOnly()) {
                appendLog("Cannot advertise: check Bluetooth state, permissions, and active BLE service.");
            }
            refreshPeersAndStatus();
        });
        btnStopAdv.setOnClickListener(v -> {
            BLEManager mgr = getManager();
            if (mgr != null) mgr.stopAdvertisingOnly();
            refreshPeersAndStatus();
        });
        btnStartScan.setOnClickListener(v -> {
            BLEManager mgr = getManager();
            if (mgr == null || !mgr.startScanningOnly()) {
                appendLog("Cannot scan: check Bluetooth state, permissions, and active BLE service.");
            }
            refreshPeersAndStatus();
        });
        btnStopScan.setOnClickListener(v -> {
            BLEManager mgr = getManager();
            if (mgr != null) mgr.stopScanningOnly();
            refreshPeersAndStatus();
        });
        btnSendQueued.setOnClickListener(v -> {
            BLEManager mgr = getManager();
            if (mgr == null) {
                appendLog("Start BLE Relay service first.");
                return;
            }
            if (mgr.getConnectedAddresses().isEmpty()) {
                appendLog("No nearby BLE peer connected. Packets remain queued.");
                refreshRelayQueue();
                return;
            }
            mgr.drainPendingQueueNow();
            appendLog("Triggered relay queue transmission to connected peer(s).");
            refreshRelayQueue();
        });

        refreshRelayQueue();
    }

    @Override
    protected void onStart() {
        super.onStart();
        Intent svc = new Intent(this, BLEMessageService.class);
        bindService(svc, serviceConnection, Context.BIND_AUTO_CREATE);
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (isBound && boundService != null && boundService.getBleManager() != null) {
            boundService.getBleManager().setUiListener(null);
        }
        if (isBound) {
            unbindService(serviceConnection);
            isBound = false;
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        dbExecutor.shutdownNow();
    }

    private BLEManager getManager() {
        return (isBound && boundService != null) ? boundService.getBleManager() : null;
    }

    private void appendLog(String msg) {
        logs.add(0, msg);
        while (logs.size() > 16) {
            logs.remove(logs.size() - 1);
        }
        StringBuilder sb = new StringBuilder();
        for (String line : logs) {
            sb.append(line).append("\n");
        }
        tvLog.setText(sb.toString().trim());
    }

    private void refreshPeersAndStatus() {
        BLEManager mgr = getManager();
        if (mgr == null) {
            tvStatus.setText("BLE service not bound.");
            return;
        }
        List<String> connected = mgr.getConnectedAddresses();
        tvStatus.setText("Advertising: " + (mgr.isAdvertising() ? "on" : "off")
                + " · Scanning: " + (mgr.isScanning() ? "on" : "off")
                + " · Connected: " + connected.size());

        llDevices.removeAllViews();
        Map<String, BluetoothDevice> discovered = mgr.getDiscoveredDevices();
        if (discovered.isEmpty()) {
            TextView empty = new TextView(this);
            empty.setText("No ResQNet BLE peers discovered yet.");
            empty.setTextColor(0xFF4A5D75);
            llDevices.addView(empty);
            return;
        }
        for (Map.Entry<String, BluetoothDevice> entry : discovered.entrySet()) {
            String addr = entry.getKey();
            boolean isConn = connected.contains(addr);
            Button peerBtn = new Button(this);
            peerBtn.setText(addr + (isConn ? " (Connected)" : " — Tap to Connect"));
            peerBtn.setEnabled(!isConn);
            peerBtn.setOnClickListener(v -> mgr.connectToDevice(addr));
            llDevices.addView(peerBtn);
        }
    }

    private void refreshRelayQueue() {
        dbExecutor.execute(() -> {
            List<RelayQueueEntity> items = ResQNetDatabase.getInstance(this).dao().getAllRelayQueue();
            StringBuilder sb = new StringBuilder();
            if (items.isEmpty()) {
                sb.append("No packets queued in Room DB.");
            } else {
                for (RelayQueueEntity item : items) {
                    sb.append(item.messageId)
                            .append(" | status=").append(item.status)
                            .append(" | hops=").append(item.hopCount).append("/").append(item.maximumHops)
                            .append(" | attempts=").append(item.attempts)
                            .append("\n");
                }
            }
            String text = sb.toString().trim();
            runOnUiThread(() -> tvRelayQueue.setText(text));
        });
    }
}
