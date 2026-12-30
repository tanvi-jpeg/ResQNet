package com.resqnet.companion.ble;

import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.UUID;

/**
 * Versioned ResQNet BLE GATT protocol definition (v1.0.0).
 * Matches web client UUIDs in src/js/ble-service.js.
 */
public final class BLEProtocol {
    public static final String VERSION = "1.0.0";
    public static final UUID SERVICE_UUID = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID MESSAGE_CHAR_UUID = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID ACK_CHAR_UUID = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e");
    public static final int DEFAULT_MAX_HOPS = 5;
    public static final int CHUNK_SIZE_BYTES = 180;
    public static final long DEFAULT_TTL_MS = 24L * 60L * 60L * 1000L;

    private BLEProtocol() {}

    static String formatCoordForHash(double value) {
        if (Double.isFinite(value) && value == Math.rint(value)
                && value >= Long.MIN_VALUE && value <= Long.MAX_VALUE) {
            return Long.toString((long) value);
        }
        return Double.toString(value);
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
}
