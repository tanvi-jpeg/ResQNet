package com.resqnet.companion;

import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import com.resqnet.companion.ble.BLEProtocol;
import com.resqnet.companion.db.AcknowledgementEntity;
import com.resqnet.companion.db.EmergencyEntity;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.RelayQueueEntity;
import com.resqnet.companion.db.ResQNetDao;
import com.resqnet.companion.db.ResQNetDatabase;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class SosStatusActivity extends AppCompatActivity {
    public static final String EXTRA_EMERGENCY_ID = "extra_emergency_id";

    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor();
    private TextView tvContent;
    private String focusEmergencyId;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_sos_status);

        tvContent = findViewById(R.id.tv_sos_status_content);
        focusEmergencyId = getIntent().getStringExtra(EXTRA_EMERGENCY_ID);

        Button btnRefresh = findViewById(R.id.btn_refresh_status);
        btnRefresh.setOnClickListener(v -> loadStatus());

        loadStatus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        loadStatus();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        dbExecutor.shutdownNow();
    }

    private void loadStatus() {
        dbExecutor.execute(() -> {
            ResQNetDao dao = ResQNetDatabase.getInstance(this).dao();
            List<EmergencyEntity> emergencies = dao.getAllEmergencies();
            StringBuilder sb = new StringBuilder();

            if (emergencies.isEmpty()) {
                sb.append("No SOS records stored locally yet.");
            } else {
                for (EmergencyEntity em : emergencies) {
                    if (focusEmergencyId != null && !focusEmergencyId.isEmpty()
                            && !focusEmergencyId.equals(em.emergencyId)) {
                        continue;
                    }
                    appendEmergencyDetails(dao, sb, em);
                }
                if (sb.length() == 0) {
                    for (EmergencyEntity em : emergencies) {
                        appendEmergencyDetails(dao, sb, em);
                    }
                }
            }

            String output = sb.toString().trim();
            runOnUiThread(() -> tvContent.setText(output));
        });
    }

    private void appendEmergencyDetails(ResQNetDao dao, StringBuilder sb, EmergencyEntity em) {
        boolean hasValidCoords = !"unavailable".equals(em.locationStatus)
                && BLEProtocol.isValidCoordinates(em.latitude, em.longitude);
        String locDisplay = hasValidCoords
                ? String.format("%.6f, %.6f", em.latitude, em.longitude)
                : "Location unavailable";

        sb.append("SOS ID: ").append(em.emergencyId).append("\n");
        sb.append("Type: ").append(em.emergencyType).append(" (").append(em.severity).append(")\n");
        sb.append("People: ").append(em.peopleCount).append("\n");
        sb.append("Location Status: ").append(em.locationStatus != null ? em.locationStatus : (hasValidCoords ? "available" : "unavailable")).append("\n");
        sb.append("Coordinates: ").append(locDisplay).append("\n");
        if (em.description != null && !em.description.isEmpty()) {
            sb.append("Message: ").append(em.description).append("\n");
        }

        List<MessageEntity> msgs = dao.getMessagesForEmergency(em.emergencyId);
        if (msgs.isEmpty()) {
            sb.append("Transmission: pending\n");
        } else {
            for (MessageEntity msg : msgs) {
                RelayQueueEntity relay = dao.findRelayItemByMessageId(msg.messageId);
                AcknowledgementEntity ack = dao.getLatestAcknowledgementForMessage(msg.messageId);
                String txStatus = relay != null ? relay.status : msg.acknowledgementStatus;
                int hopCount = relay != null ? relay.hopCount : msg.hopCount;
                String ackStatus = ack != null ? ack.status : msg.acknowledgementStatus;
                sb.append("  Msg: ").append(msg.messageId).append("\n");
                sb.append("  Transmission Status: ").append(txStatus).append("\n");
                sb.append("  Hop Count: ").append(hopCount).append("/").append(msg.maximumHops).append("\n");
                sb.append("  ACK Status: ").append(ackStatus).append("\n");
            }
        }
        sb.append("Cloud Sync: ").append(em.synced ? "synced" : "local only (web app handles Firestore)").append("\n");
        sb.append("------------------------------\n\n");
    }
}
