package com.resqnet.companion.ble;

import com.resqnet.companion.db.AcknowledgementEntity;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.RelayQueueEntity;
import com.resqnet.companion.db.ResQNetDatabase;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Implements the ResQNet multi-hop store-and-forward algorithm:
 * integrity validation -> duplicate suppression -> Room persistence -> ACK -> hop increment -> relay queue.
 */
public class BLEMessageHandler {
    public interface RelayListener {
        void onMessageAccepted(MessageEntity entity);
        void onForwardRequired(String nextPacketJson);
        void onAckReady(String ackJson);
    }

    private final ResQNetDatabase db;
    private final RelayListener listener;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    public BLEMessageHandler(ResQNetDatabase db, RelayListener listener) {
        this.db = db;
        this.listener = listener;
    }

    public void handleIncomingJson(String rawJson, String localRole) {
        executor.execute(() -> {
            try {
                JSONObject pkt = BLEProtocol.decodePacket(rawJson);
                if (!BLEProtocol.verifyPacket(pkt)) {
                    return; // Reject tampered or corrupted packet
                }

                String messageId = pkt.getString("message_id");
                long expiry = pkt.optLong("expiry_timestamp", 0L);
                long now = System.currentTimeMillis();
                if (expiry > 0 && expiry < now) {
                    return; // Drop expired packet
                }

                // Duplicate suppression
                if (db.dao().findMessageById(messageId) != null) {
                    return;
                }

                int hopCount = pkt.optInt("hop_count", 0);
                int maxHops = pkt.optInt("maximum_hops", BLEProtocol.DEFAULT_MAX_HOPS);

                MessageEntity entity = new MessageEntity();
                entity.messageId = messageId;
                entity.emergencyId = pkt.getString("emergency_id");
                entity.senderId = pkt.getString("sender_id");
                entity.recipientRole = pkt.getString("recipient_role");
                entity.messageType = pkt.getString("message_type");
                entity.payload = pkt.getString("payload");
                entity.latitude = pkt.optDouble("latitude", 0.0);
                entity.longitude = pkt.optDouble("longitude", 0.0);
                entity.timestamp = pkt.getLong("timestamp");
                entity.expiryTimestamp = expiry;
                entity.hopCount = hopCount;
                entity.maximumHops = maxHops;
                entity.acknowledgementStatus = "received";
                entity.integrityHash = pkt.getString("integrity_hash");
                entity.synced = false;

                db.dao().insertMessage(entity);
                listener.onMessageAccepted(entity);

                // Prepare ACK for previous hop
                AcknowledgementEntity ack = new AcknowledgementEntity();
                ack.messageId = messageId;
                ack.emergencyId = entity.emergencyId;
                ack.status = "acknowledged";
                ack.acknowledgedAt = now;
                db.dao().insertAcknowledgement(ack);

                JSONObject ackJson = new JSONObject();
                ackJson.put("type", "ack");
                ackJson.put("message_id", messageId);
                ackJson.put("status", "acknowledged");
                listener.onAckReady(ackJson.toString());

                // Forward if not the final destination and hop limit not reached
                boolean isTarget = localRole != null && localRole.equalsIgnoreCase(entity.recipientRole);
                if (!isTarget && hopCount + 1 <= maxHops) {
                    pkt.put("hop_count", hopCount + 1);
                    pkt.put("acknowledgement_status", "relayed");
                    String nextJson = BLEProtocol.encodePacket(pkt);

                    RelayQueueEntity q = new RelayQueueEntity();
                    q.messageId = messageId;
                    q.emergencyId = entity.emergencyId;
                    q.packetJson = nextJson;
                    q.hopCount = hopCount + 1;
                    q.maximumHops = maxHops;
                    q.expiryTimestamp = expiry;
                    q.status = "queued";
                    q.attempts = 0;
                    db.dao().insertRelayItem(q);

                    listener.onForwardRequired(nextJson);
                }
            } catch (JSONException ignored) {
                // Ignore malformed packets
            }
        });
    }
}
