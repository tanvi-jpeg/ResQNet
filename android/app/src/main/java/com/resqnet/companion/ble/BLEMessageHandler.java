package com.resqnet.companion.ble;

import com.resqnet.companion.db.AcknowledgementEntity;
import com.resqnet.companion.db.MessageEntity;
import com.resqnet.companion.db.RelayQueueEntity;
import com.resqnet.companion.db.ResQNetDatabase;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Implements the ResQNet multi-hop store-and-forward algorithm:
 * integrity validation -> expiry & hop check -> duplicate suppression -> Room persistence
 * -> ACK -> hop increment -> relay queue -> forward excluding source hop.
 */
public class BLEMessageHandler {
    private static final int MAX_RELAY_ATTEMPTS = 5;

    public interface RelayListener {
        void onMessageAccepted(MessageEntity entity);
        void onForwardRequired(String nextPacketJson, String excludeDeviceAddress);
        void onSendToPeerRequired(String packetJson, String targetDeviceAddress);
        void onAckReady(String ackJson, String targetDeviceAddress);
        void onAckReceived(String messageId, String status);
    }

    private final ResQNetDatabase db;
    private final RelayListener listener;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    public BLEMessageHandler(ResQNetDatabase db, RelayListener listener) {
        this.db = db;
        this.listener = listener;
    }

    public void handleIncomingJson(String rawJson, String localRole) {
        handleIncomingJson(rawJson, localRole, null);
    }

    public void handleIncomingJson(String rawJson, String localRole, String sourceDeviceAddress) {
        executor.execute(() -> {
            try {
                if (rawJson == null || rawJson.trim().isEmpty()) {
                    return;
                }
                JSONObject pkt = BLEProtocol.decodePacket(rawJson);
                if ("ack".equalsIgnoreCase(pkt.optString("type", ""))) {
                    processAckObject(pkt);
                    return;
                }

                long now = System.currentTimeMillis();
                if (!BLEProtocol.isPacketValid(pkt, now)) {
                    return; // Reject tampered, malformed, expired, or over-hop packets
                }

                String messageId = pkt.getString("message_id");
                long expiry = pkt.optLong("expiry_timestamp", 0L);

                // Duplicate suppression
                if (db.dao().findMessageById(messageId) != null) {
                    // Re-send ACK to previous hop in case prior ACK was lost
                    String dupAck = buildAckJson(messageId, "acknowledged");
                    listener.onAckReady(dupAck, sourceDeviceAddress);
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

                // Persist and emit ACK for previous hop
                AcknowledgementEntity ack = new AcknowledgementEntity();
                ack.messageId = messageId;
                ack.emergencyId = entity.emergencyId;
                ack.status = "acknowledged";
                ack.acknowledgedAt = now;
                db.dao().insertAcknowledgement(ack);
                listener.onAckReady(buildAckJson(messageId, "acknowledged"), sourceDeviceAddress);

                // Forward if not the intended destination role (or if broadcast 'all') and hop budget remains
                boolean isTarget = localRole != null
                        && !"all".equalsIgnoreCase(entity.recipientRole)
                        && localRole.equalsIgnoreCase(entity.recipientRole);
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
                    q.sourceDeviceAddress = sourceDeviceAddress;
                    db.dao().insertRelayItem(q);

                    listener.onForwardRequired(nextJson, sourceDeviceAddress);
                }
            } catch (JSONException ignored) {
                // Ignore malformed packets safely
            }
        });
    }

    public void enqueueLocalPacket(JSONObject pkt) {
        executor.execute(() -> {
            try {
                long now = System.currentTimeMillis();
                if (!BLEProtocol.isPacketValid(pkt, now)) {
                    return;
                }
                String messageId = pkt.getString("message_id");
                if (db.dao().findMessageById(messageId) == null) {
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
                    entity.expiryTimestamp = pkt.optLong("expiry_timestamp", 0L);
                    entity.hopCount = pkt.optInt("hop_count", 0);
                    entity.maximumHops = pkt.optInt("maximum_hops", BLEProtocol.DEFAULT_MAX_HOPS);
                    entity.acknowledgementStatus = "queued";
                    entity.integrityHash = pkt.getString("integrity_hash");
                    entity.synced = false;
                    db.dao().insertMessage(entity);
                }

                String packetJson = BLEProtocol.encodePacket(pkt);
                RelayQueueEntity q = new RelayQueueEntity();
                q.messageId = messageId;
                q.emergencyId = pkt.getString("emergency_id");
                q.packetJson = packetJson;
                q.hopCount = pkt.optInt("hop_count", 0);
                q.maximumHops = pkt.optInt("maximum_hops", BLEProtocol.DEFAULT_MAX_HOPS);
                q.expiryTimestamp = pkt.optLong("expiry_timestamp", 0L);
                q.status = "queued";
                q.attempts = 0;
                q.sourceDeviceAddress = null;
                db.dao().insertRelayItem(q);

                listener.onForwardRequired(packetJson, null);
            } catch (JSONException ignored) {
                // Ignore invalid local packet
            }
        });
    }

    public void handleIncomingAck(String ackJson) {
        executor.execute(() -> {
            try {
                if (ackJson == null || ackJson.trim().isEmpty()) {
                    return;
                }
                JSONObject pkt = BLEProtocol.decodePacket(ackJson);
                processAckObject(pkt);
            } catch (JSONException ignored) {
                // Ignore malformed ACK
            }
        });
    }

    private void processAckObject(JSONObject pkt) {
        String messageId = pkt.optString("message_id", "");
        String status = pkt.optString("status", "acknowledged");
        if (messageId.isEmpty()) {
            return;
        }
        long now = System.currentTimeMillis();
        MessageEntity existing = db.dao().findMessageById(messageId);
        if (existing != null) {
            db.dao().updateMessageAcknowledgement(messageId, status);
            AcknowledgementEntity ack = new AcknowledgementEntity();
            ack.messageId = messageId;
            ack.emergencyId = existing.emergencyId;
            ack.status = status;
            ack.acknowledgedAt = now;
            db.dao().insertAcknowledgement(ack);
        }
        RelayQueueEntity item = db.dao().findRelayItemByMessageId(messageId);
        if (item != null) {
            db.dao().updateRelayStatus(messageId, "acknowledged", item.attempts);
        }
        listener.onAckReceived(messageId, status);
    }

    public void drainPendingRelayQueue(String targetDeviceAddress) {
        executor.execute(() -> {
            long now = System.currentTimeMillis();
            db.dao().deleteExpiredRelayItems(now);
            List<RelayQueueEntity> queued = db.dao().getActiveRelayQueue(now);
            for (RelayQueueEntity item : queued) {
                if (item.attempts >= MAX_RELAY_ATTEMPTS) {
                    db.dao().updateRelayStatus(item.messageId, "failed", item.attempts);
                    continue;
                }
                if (targetDeviceAddress != null && !targetDeviceAddress.isEmpty()
                        && item.sourceDeviceAddress != null
                        && item.sourceDeviceAddress.equalsIgnoreCase(targetDeviceAddress)) {
                    // Prevent looping packet directly back to the hop that sent it
                    continue;
                }
                db.dao().updateRelayStatus(item.messageId, "sending", item.attempts);
                if (targetDeviceAddress != null && !targetDeviceAddress.isEmpty()) {
                    listener.onSendToPeerRequired(item.packetJson, targetDeviceAddress);
                } else {
                    listener.onForwardRequired(item.packetJson, item.sourceDeviceAddress);
                }
            }
        });
    }

    public void onNoPeerAvailable(String messageId) {
        if (messageId == null || messageId.isEmpty()) {
            return;
        }
        executor.execute(() -> {
            RelayQueueEntity item = db.dao().findRelayItemByMessageId(messageId);
            if (item == null || "acknowledged".equals(item.status) || "delivered".equals(item.status)) {
                return;
            }
            // Keep queued without incrementing attempts because no peer was in range
            db.dao().updateRelayStatus(messageId, "queued", item.attempts);
        });
    }

    public void recordWriteResult(String messageId, boolean success) {
        if (messageId == null || messageId.isEmpty()) {
            return;
        }
        executor.execute(() -> {
            RelayQueueEntity item = db.dao().findRelayItemByMessageId(messageId);
            if (item == null || "acknowledged".equals(item.status) || "delivered".equals(item.status)) {
                return;
            }
            if (success) {
                db.dao().updateRelayStatus(messageId, "sent", item.attempts);
                db.dao().updateMessageAcknowledgement(messageId, "sent");
            } else {
                int nextAttempts = item.attempts + 1;
                String nextStatus = nextAttempts >= MAX_RELAY_ATTEMPTS ? "failed" : "queued";
                db.dao().updateRelayStatus(messageId, nextStatus, nextAttempts);
                if ("failed".equals(nextStatus)) {
                    db.dao().updateMessageAcknowledgement(messageId, "failed");
                }
            }
        });
    }

    public void cleanupExpired() {
        executor.execute(() -> db.dao().deleteExpiredRelayItems(System.currentTimeMillis()));
    }

    public void shutdown() {
        executor.shutdownNow();
    }

    private static String buildAckJson(String messageId, String status) throws JSONException {
        JSONObject ackJson = new JSONObject();
        ackJson.put("type", "ack");
        ackJson.put("message_id", messageId);
        ackJson.put("status", status);
        ackJson.put("timestamp", System.currentTimeMillis());
        return ackJson.toString();
    }
}
