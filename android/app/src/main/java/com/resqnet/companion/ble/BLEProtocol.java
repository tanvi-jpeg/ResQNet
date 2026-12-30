package com.resqnet.companion.ble;

import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Versioned ResQNet BLE GATT protocol definition (v1.0.0).
 * Matches web client UUIDs and SHA-256 hash format in src/js/ble-service.js.
 * Includes MTU-aware packet fragmentation and reassembly for multi-hop relays.
 */
public final class BLEProtocol {
    public static final String VERSION = "1.0.0";
    public static final UUID SERVICE_UUID = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID MESSAGE_CHAR_UUID = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID ACK_CHAR_UUID = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID CCCD_UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    public static final int DEFAULT_MAX_HOPS = 5;
    public static final int DEFAULT_MTU = 23;
    public static final int REQUESTED_MTU = 247;
    public static final int CHUNK_SIZE_BYTES = 180;
    public static final long DEFAULT_TTL_MS = 24L * 60L * 60L * 1000L;
    public static final long REASSEMBLY_TIMEOUT_MS = 30_000L;
    public static final String FRAME_PREFIX = "RQ|";
    public static final int MAX_FRAGMENTS = 256;

    private static final AtomicInteger TRANSFER_SEQ = new AtomicInteger(1);

    private BLEProtocol() {}

    static String formatCoordForHash(double value) {
        if (Double.isFinite(value) && value == Math.rint(value)
                && value >= Long.MIN_VALUE && value <= Long.MAX_VALUE) {
            return Long.toString((long) value);
        }
        return Double.toString(value);
    }

    public static boolean isValidCoordinates(double latitude, double longitude) {
        if (!Double.isFinite(latitude) || !Double.isFinite(longitude)) {
            return false;
        }
        if (latitude < -90.0 || latitude > 90.0 || longitude < -180.0 || longitude > 180.0) {
            return false;
        }
        return !(latitude == 0.0 && longitude == 0.0);
    }

    public static String generateMessageId() {
        return "msg_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
    }

    public static String computeIntegrityHash(
            String messageId,
            String emergencyId,
            String senderId,
            String recipientRole,
            String messageType,
            String payload,
            double latitude,
            double longitude,
            long timestamp
    ) {
        String raw = messageId + "|" + emergencyId + "|" + senderId + "|" + recipientRole + "|"
                + messageType + "|" + payload + "|" + formatCoordForHash(latitude) + "|"
                + formatCoordForHash(longitude) + "|" + timestamp;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(raw.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) {
                hex.append(String.format("%02x", b));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /**
     * Builds a signed ResQNet BLE packet whose immutable core fields are covered by SHA-256.
     * hop_count and acknowledgement_status remain mutable across relay hops without breaking verification.
     */
    public static JSONObject createPacket(
            String messageId,
            String emergencyId,
            String senderId,
            String senderName,
            String senderRole,
            String recipientRole,
            String messageType,
            String payload,
            double latitude,
            double longitude,
            int maxHops,
            long ttlMs
    ) throws JSONException {
        return createPacket(
                messageId, emergencyId, senderId, senderName, senderRole,
                recipientRole, messageType, payload, latitude, longitude,
                isValidCoordinates(latitude, longitude) ? "available" : "unavailable",
                maxHops, ttlMs
        );
    }

    public static JSONObject createPacket(
            String messageId,
            String emergencyId,
            String senderId,
            String senderName,
            String senderRole,
            String recipientRole,
            String messageType,
            String payload,
            double latitude,
            double longitude,
            String locationStatus,
            int maxHops,
            long ttlMs
    ) throws JSONException {
        String id = (messageId != null && !messageId.isEmpty()) ? messageId : generateMessageId();
        long now = System.currentTimeMillis();
        long effectiveTtl = ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;
        int effectiveMaxHops = maxHops > 0 ? maxHops : DEFAULT_MAX_HOPS;
        String safeLocStatus = ("available".equals(locationStatus) || "unavailable".equals(locationStatus) || "pending".equals(locationStatus))
                ? locationStatus
                : (isValidCoordinates(latitude, longitude) ? "available" : "unavailable");
        String hash = computeIntegrityHash(
                id, emergencyId, senderId, recipientRole, messageType, payload, latitude, longitude, now
        );

        JSONObject pkt = new JSONObject();
        pkt.put("protocol_version", VERSION);
        pkt.put("message_id", id);
        pkt.put("emergency_id", emergencyId);
        pkt.put("sender_id", senderId);
        pkt.put("sender_name", senderName != null ? senderName : "");
        pkt.put("sender_role", senderRole != null ? senderRole : "victim");
        pkt.put("recipient_role", recipientRole);
        pkt.put("message_type", messageType);
        pkt.put("payload", payload);
        pkt.put("latitude", latitude);
        pkt.put("longitude", longitude);
        pkt.put("location_status", safeLocStatus);
        pkt.put("timestamp", now);
        pkt.put("expiry_timestamp", now + effectiveTtl);
        pkt.put("hop_count", 0);
        pkt.put("maximum_hops", effectiveMaxHops);
        pkt.put("acknowledgement_status", "queued");
        pkt.put("integrity_hash", hash);
        return pkt;
    }

    public static String encodePacket(JSONObject packet) {
        return packet.toString();
    }

    public static JSONObject decodePacket(String raw) throws JSONException {
        return new JSONObject(raw);
    }

    public static boolean verifyPacket(JSONObject pkt) {
        try {
            String expected = computeIntegrityHash(
                    pkt.getString("message_id"),
                    pkt.getString("emergency_id"),
                    pkt.getString("sender_id"),
                    pkt.getString("recipient_role"),
                    pkt.getString("message_type"),
                    pkt.getString("payload"),
                    pkt.optDouble("latitude", 0.0),
                    pkt.optDouble("longitude", 0.0),
                    pkt.getLong("timestamp")
            );
            return expected.equals(pkt.optString("integrity_hash", ""));
        } catch (JSONException e) {
            return false;
        }
    }

    public static boolean isPacketValid(JSONObject pkt, long nowMs) {
        if (!verifyPacket(pkt)) {
            return false;
        }
        String messageId = pkt.optString("message_id", "");
        String emergencyId = pkt.optString("emergency_id", "");
        String senderId = pkt.optString("sender_id", "");
        String recipientRole = pkt.optString("recipient_role", "");
        String payload = pkt.optString("payload", "");
        if (messageId.isEmpty() || emergencyId.isEmpty() || senderId.isEmpty()
                || recipientRole.isEmpty() || payload.isEmpty()) {
            return false;
        }
        long expiry = pkt.optLong("expiry_timestamp", 0L);
        if (expiry > 0 && expiry < nowMs) {
            return false;
        }
        int hopCount = pkt.optInt("hop_count", 0);
        int maxHops = pkt.optInt("maximum_hops", DEFAULT_MAX_HOPS);
        return hopCount >= 0 && maxHops >= 1 && hopCount <= maxHops;
    }

    /**
     * Fragments a JSON packet into MTU-safe ASCII frames formatted as:
     * RQ|<hexTransferId>|<index>/<total>|<base64Chunk>
     * Uses unfragmented raw JSON when it fits inside maxWriteBytes for backwards compatibility.
     */
    public static List<byte[]> fragmentPacket(String json, int maxWriteBytes) {
        List<byte[]> frames = new ArrayList<>();
        if (json == null || json.isEmpty()) {
            return frames;
        }
        int safeLimit = Math.max(20, Math.min(maxWriteBytes, CHUNK_SIZE_BYTES));
        byte[] rawBytes = json.getBytes(StandardCharsets.UTF_8);
        if (rawBytes.length <= safeLimit) {
            frames.add(rawBytes);
            return frames;
        }

        String encoded = Base64.getEncoder().encodeToString(rawBytes);
        String transferId = Integer.toHexString(TRANSFER_SEQ.getAndIncrement() & 0xFFFF);
        // Reserve room for "RQ|ffff|999/999|" (max 16 chars)
        int maxChunkChars = Math.max(4, safeLimit - 16);
        int total = (encoded.length() + maxChunkChars - 1) / maxChunkChars;
        if (total > MAX_FRAGMENTS) {
            throw new IllegalArgumentException("Packet exceeds maximum BLE fragment count: " + total);
        }

        for (int i = 0; i < total; i++) {
            int start = i * maxChunkChars;
            int end = Math.min(encoded.length(), start + maxChunkChars);
            String chunk = encoded.substring(start, end);
            String frame = FRAME_PREFIX + transferId + "|" + i + "/" + total + "|" + chunk;
            frames.add(frame.getBytes(StandardCharsets.UTF_8));
        }
        return frames;
    }

    /**
     * Thread-safe fragment reassembler supporting concurrent senders and expiring stale buffers.
     */
    public static final class PacketReassembler {
        private static final class Buffer {
            final int total;
            final String[] chunks;
            int receivedCount = 0;
            final long createdAt;

            Buffer(int total, long now) {
                this.total = total;
                this.chunks = new String[total];
                this.createdAt = now;
            }
        }

        private final Map<String, Buffer> pending = new ConcurrentHashMap<>();

        public String acceptFrame(String sourceKey, byte[] rawBytes) {
            if (rawBytes == null || rawBytes.length == 0) {
                return null;
            }
            long now = System.currentTimeMillis();
            pruneExpired(now);

            String text = new String(rawBytes, StandardCharsets.UTF_8);
            if (!text.startsWith(FRAME_PREFIX)) {
                return text;
            }

            String[] parts = text.split("\\|", 4);
            if (parts.length != 4) {
                return null;
            }
            String transferId = parts[1];
            String[] idxParts = parts[2].split("/", 2);
            if (idxParts.length != 2) {
                return null;
            }
            final int index;
            final int total;
            try {
                index = Integer.parseInt(idxParts[0]);
                total = Integer.parseInt(idxParts[1]);
            } catch (NumberFormatException e) {
                return null;
            }
            if (total <= 0 || total > MAX_FRAGMENTS || index < 0 || index >= total) {
                return null;
            }

            String key = (sourceKey != null ? sourceKey : "peer") + ":" + transferId;
            Buffer buf = pending.computeIfAbsent(key, k -> new Buffer(total, now));
            if (buf.total != total) {
                pending.remove(key);
                return null;
            }

            synchronized (buf) {
                if (buf.chunks[index] == null) {
                    buf.chunks[index] = parts[3];
                    buf.receivedCount++;
                }
                if (buf.receivedCount < buf.total) {
                    return null;
                }
                pending.remove(key);
                StringBuilder joined = new StringBuilder();
                for (String c : buf.chunks) {
                    joined.append(c);
                }
                try {
                    byte[] decoded = Base64.getDecoder().decode(joined.toString());
                    return new String(decoded, StandardCharsets.UTF_8);
                } catch (IllegalArgumentException e) {
                    return null;
                }
            }
        }

        public void clearPeer(String sourceKey) {
            if (sourceKey == null) return;
            String prefix = sourceKey + ":";
            pending.keySet().removeIf(k -> k.startsWith(prefix));
        }

        public void pruneExpired(long now) {
            Iterator<Map.Entry<String, Buffer>> it = pending.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, Buffer> entry = it.next();
                if (now - entry.getValue().createdAt > REASSEMBLY_TIMEOUT_MS) {
                    it.remove();
                }
            }
        }

        public void clearAll() {
            pending.clear();
        }
    }
}
