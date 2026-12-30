package com.resqnet.companion;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.IBinder;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.Spinner;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.resqnet.companion.ble.BLEManager;
import com.resqnet.companion.ble.BLEMessageService;
import com.resqnet.companion.ble.BLEProtocol;
import com.resqnet.companion.db.EmergencyEntity;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.RelayQueueEntity;
import com.resqnet.companion.db.ResQNetDatabase;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class SosActivity extends AppCompatActivity {
    private static final int REQ_LOCATION = 4101;
    private static final String[] EMERGENCY_TYPES = {
            "Medical", "Flood", "Earthquake", "Landslide", "Fire", "Trapped", "Other"
    };
    private static final String[] SEVERITIES = {"critical", "high", "medium", "low"};

    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor();
    private Spinner spType;
    private Spinner spSeverity;
    private EditText etPeople;
    private EditText etMessage;
    private TextView tvNetwork;
    private TextView tvGpsStatus;
    private TextView tvFeedback;
    private CheckBox cbAllowNoGps;

    private Double capturedLat = null;
    private Double capturedLng = null;
    private String locationStatus = "pending";
    private BLEMessageService boundService = null;
    private boolean isBound = false;

    private final ServiceConnection serviceConnection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {
            BLEMessageService.LocalBinder binder = (BLEMessageService.LocalBinder) service;
            boundService = binder.getService();
            isBound = true;
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            boundService = null;
            isBound = false;
        }
    };

    private final LocationListener locationListener = new LocationListener() {
        @Override
        public void onLocationChanged(@NonNull Location location) {
            applyCapturedLocation(location);
            LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                lm.removeUpdates(this);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_sos);

        spType = findViewById(R.id.sp_emergency_type);
        spSeverity = findViewById(R.id.sp_severity);
        etPeople = findViewById(R.id.et_people_count);
        etMessage = findViewById(R.id.et_sos_message);
        tvNetwork = findViewById(R.id.tv_sos_network);
        tvGpsStatus = findViewById(R.id.tv_gps_status);
        tvFeedback = findViewById(R.id.tv_sos_feedback);
        cbAllowNoGps = findViewById(R.id.cb_allow_no_gps);

        spType.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, EMERGENCY_TYPES));
        spSeverity.setAdapter(new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, SEVERITIES));

        Button btnCaptureGps = findViewById(R.id.btn_capture_gps);
        Button btnSendSos = findViewById(R.id.btn_send_sos);
        btnCaptureGps.setOnClickListener(v -> captureGps());
        btnSendSos.setOnClickListener(v -> submitSos());

        updateNetworkBanner();
    }

    @Override
    protected void onStart() {
        super.onStart();
        Intent intent = new Intent(this, BLEMessageService.class);
        bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE);
    }

    @Override
    protected void onStop() {
        super.onStop();
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm != null) {
            lm.removeUpdates(locationListener);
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

    private void updateNetworkBanner() {
        boolean online = MainActivity.isInternetAvailable(this);
        tvNetwork.setText(online
                ? "Internet detected — SOS will be stored locally and queued for BLE relay (no direct Android Firestore sync)."
                : "Offline mode — SOS will be saved to Room DB and queued for BLE relay.");
    }

    private void captureGps() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                    new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION},
                    REQ_LOCATION);
            return;
        }
        requestLocationFix();
    }

    @SuppressLint("MissingPermission")
    private void requestLocationFix() {
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) {
            markLocationUnavailable("Location service unavailable.");
            return;
        }
        Location lastKnown = null;
        if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            lastKnown = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
        }
        if (lastKnown == null && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            lastKnown = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
        }
        if (lastKnown != null && BLEProtocol.isValidCoordinates(lastKnown.getLatitude(), lastKnown.getLongitude())) {
            applyCapturedLocation(lastKnown);
            return;
        }

        locationStatus = "pending";
        tvGpsStatus.setText("Location pending — requesting GPS fix...");
        try {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestSingleUpdate(LocationManager.GPS_PROVIDER, locationListener, getMainLooper());
            } else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestSingleUpdate(LocationManager.NETWORK_PROVIDER, locationListener, getMainLooper());
            } else {
                markLocationUnavailable("GPS and network location providers are disabled.");
            }
        } catch (SecurityException | RuntimeException e) {
            markLocationUnavailable("Unable to read device GPS: " + e.getMessage());
        }
    }

    private void applyCapturedLocation(Location location) {
        double lat = location.getLatitude();
        double lng = location.getLongitude();
        if (!BLEProtocol.isValidCoordinates(lat, lng)) {
            markLocationUnavailable("Invalid GPS fix (0, 0 or out of range) rejected.");
            return;
        }
        capturedLat = lat;
        capturedLng = lng;
        locationStatus = "available";
        cbAllowNoGps.setChecked(false);
        tvGpsStatus.setText(String.format("Location available: %.6f, %.6f (±%.0fm)", lat, lng, location.getAccuracy()));
    }

    private void markLocationUnavailable(String reason) {
        capturedLat = null;
        capturedLng = null;
        locationStatus = "unavailable";
        tvGpsStatus.setText("Location unavailable — " + reason);
    }

    private void submitSos() {
        String type = String.valueOf(spType.getSelectedItem());
        String severity = String.valueOf(spSeverity.getSelectedItem());
        String messageBody = etMessage.getText().toString().trim();
        int people = 1;
        try {
            people = Integer.parseInt(etPeople.getText().toString().trim());
        } catch (NumberFormatException ignored) {
            tvFeedback.setText("Enter a valid number of people (1–500).");
            return;
        }
        if (people < 1 || people > 500) {
            tvFeedback.setText("People in need must be between 1 and 500.");
            return;
        }

        boolean hasValidCoords = capturedLat != null && capturedLng != null
                && BLEProtocol.isValidCoordinates(capturedLat, capturedLng);
        if (!hasValidCoords && !cbAllowNoGps.isChecked()) {
            tvFeedback.setText("GPS location is missing or invalid (0,0 rejected). Capture GPS or check 'Send SOS without GPS'.");
            return;
        }

        final int finalPeople = people;
        final double storedLat = hasValidCoords ? capturedLat : 0.0;
        final double storedLng = hasValidCoords ? capturedLng : 0.0;
        final String finalLocStatus = hasValidCoords ? "available" : "unavailable";
        final String emergencyId = "sos_" + UUID.randomUUID().toString().replace("-", "").substring(0, 14);
        final String messageId = BLEProtocol.generateMessageId();
        final String payloadText = type + " SOS (" + finalPeople + " people): "
                + (messageBody.isEmpty() ? "Immediate assistance requested." : messageBody);
        final long now = System.currentTimeMillis();

        final JSONObject packet;
        try {
            packet = BLEProtocol.createPacket(
                    messageId,
                    emergencyId,
                    "android_local_victim",
                    "Android Victim",
                    "victim",
                    "rescuer",
                    "sos",
                    payloadText,
                    storedLat,
                    storedLng,
                    finalLocStatus,
                    BLEProtocol.DEFAULT_MAX_HOPS,
                    BLEProtocol.DEFAULT_TTL_MS
            );
        } catch (JSONException e) {
            tvFeedback.setText("Failed to encode SOS packet: " + e.getMessage());
            return;
        }

        dbExecutor.execute(() -> {
            ResQNetDatabase db = ResQNetDatabase.getInstance(this);
            EmergencyEntity em = new EmergencyEntity();
            em.emergencyId = emergencyId;
            em.victimUid = "android_local_victim";
            em.victimName = "Android Victim";
            em.emergencyType = type;
            em.severity = severity;
            em.peopleCount = finalPeople;
            em.description = messageBody;
            em.latitude = storedLat;
            em.longitude = storedLng;
            em.locationStatus = finalLocStatus;
            em.address = hasValidCoords ? "" : "Location unavailable";
            em.status = "sos_sent";
            em.hopCount = 0;
            em.maximumHops = BLEProtocol.DEFAULT_MAX_HOPS;
            em.integrityHash = packet.optString("integrity_hash", "");
            em.createdAt = now;
            em.synced = false;
            db.dao().insertEmergency(em);

            BLEManager manager = (isBound && boundService != null) ? boundService.getBleManager() : null;
            if (manager != null) {
                manager.sendEmergencyPacket(packet);
            } else {
                MessageEntity msg = new MessageEntity();
                msg.messageId = messageId;
                msg.emergencyId = emergencyId;
                msg.senderId = "android_local_victim";
                msg.recipientRole = "rescuer";
                msg.messageType = "sos";
                msg.payload = payloadText;
                msg.latitude = storedLat;
                msg.longitude = storedLng;
                msg.timestamp = now;
                msg.expiryTimestamp = packet.optLong("expiry_timestamp", 0L);
                msg.hopCount = 0;
                msg.maximumHops = BLEProtocol.DEFAULT_MAX_HOPS;
                msg.acknowledgementStatus = "queued";
                msg.integrityHash = packet.optString("integrity_hash", "");
                msg.synced = false;
                db.dao().insertMessage(msg);

                RelayQueueEntity q = new RelayQueueEntity();
                q.messageId = messageId;
                q.emergencyId = emergencyId;
                q.packetJson = BLEProtocol.encodePacket(packet);
                q.hopCount = 0;
                q.maximumHops = BLEProtocol.DEFAULT_MAX_HOPS;
                q.expiryTimestamp = packet.optLong("expiry_timestamp", 0L);
                q.status = "queued";
                q.attempts = 0;
                q.sourceDeviceAddress = null;
                db.dao().insertRelayItem(q);
            }

            runOnUiThread(() -> {
                Intent statusIntent = new Intent(SosActivity.this, SosStatusActivity.class);
                statusIntent.putExtra(SosStatusActivity.EXTRA_EMERGENCY_ID, emergencyId);
                startActivity(statusIntent);
            });
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_LOCATION) {
            boolean granted = false;
            for (int r : grantResults) {
                if (r == PackageManager.PERMISSION_GRANTED) {
                    granted = true;
                    break;
                }
            }
            if (granted) {
                requestLocationFix();
            } else {
                markLocationUnavailable("Location permission denied.");
            }
        }
    }
}
