// ResQNet — BLE Store-and-Forward Multi-Hop Message Queue
// Implements duplicate suppression, expiry check, hop-limit enforcement, and SHA-256 integrity hash.
import {
  putRecord,
  getAllRecords,
  deleteRecord,
  hasSeenMessageId,
  markMessageIdSeen,
} from './offline-storage.js';
import { generateId, sha256Hex } from './utils.js';

export const DEFAULT_MAX_HOPS = 5;
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

export async function createBlePacket({
  messageId = generateId('msg'),
  emergencyId,
  senderId,
  senderName = 'ResQNet User',
  senderRole = 'victim',
  recipientRole = 'rescuer',
  messageType = 'text',
  payload,
  latitude = 0,
  longitude = 0,
  hopCount = 0,
  maximumHops = DEFAULT_MAX_HOPS,
  ttlMs = DEFAULT_TTL_MS,
  timestamp = Date.now(),
}) {
  const safePayload = String(payload || '').slice(0, 1000);
  const safeLat = Number(latitude || 0);
  const safeLng = Number(longitude || 0);
  const safeTimestamp = Number(timestamp);
  const expiryTimestamp = safeTimestamp + ttlMs;
  const hashInput = [
    messageId,
    emergencyId,
    senderId,
    recipientRole,
    messageType,
    safePayload,
    safeLat,
    safeLng,
    safeTimestamp,
  ].join('|');
  const integrityHash = await sha256Hex(hashInput);

  return {
    id: messageId,
    message_id: messageId,
    emergency_id: emergencyId,
    sender_id: senderId,
    sender_name: senderName,
    sender_role: senderRole,
    recipient_role: recipientRole,
    message_type: messageType,
    payload: safePayload,
    latitude: safeLat,
    longitude: safeLng,
    timestamp: safeTimestamp,
    expiry_timestamp: expiryTimestamp,
    hop_count: Number(hopCount),
    maximum_hops: Math.min(20, Math.max(1, Number(maximumHops))),
    acknowledgement_status: 'queued',
    integrity_hash: integrityHash,
    retry_count: 0,
  };
}

export async function verifyPacketIntegrity(packet) {
  if (!packet || !packet.message_id || !packet.integrity_hash) return false;
  const hashInput = [
    packet.message_id,
    packet.emergency_id,
    packet.sender_id,
    packet.recipient_role,
    packet.message_type,
    String(packet.payload ?? ''),
    Number(packet.latitude ?? 0),
    Number(packet.longitude ?? 0),
    Number(packet.timestamp),
  ].join('|');
  const expected = await sha256Hex(hashInput);
  return expected === packet.integrity_hash;
}

export async function enqueueRelayPacket(packet, { skipSeenCheck = false } = {}) {
  const now = Date.now();
  if (!packet || !packet.message_id) {
    return { queued: false, reason: 'invalid_packet' };
  }
  if (packet.expiry_timestamp && packet.expiry_timestamp < now) {
    return { queued: false, reason: 'expired' };
  }
  if (Number(packet.hop_count) >= Number(packet.maximum_hops)) {
    return { queued: false, reason: 'max_hops_reached' };
  }
  if (!skipSeenCheck) {
    const seen = await hasSeenMessageId(packet.message_id);
    if (seen) {
      return { queued: false, reason: 'duplicate' };
    }
  }
  await markMessageIdSeen(packet.message_id, {
    emergencyId: packet.emergency_id,
    hopCount: packet.hop_count,
  });
  await putRecord('relay_queue', { ...packet, id: packet.message_id });
  return { queued: true, packet };
}

export async function getRelayQueue() {
  const items = await getAllRecords('relay_queue');
  const now = Date.now();
  const active = [];
  for (const item of items) {
    if (item.expiry_timestamp && item.expiry_timestamp < now) {
      await deleteRecord('relay_queue', item.id);
    } else {
      active.push(item);
    }
  }
  return active.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

export async function removeFromRelayQueue(messageId) {
  await deleteRecord('relay_queue', messageId);
}

export async function markPacketForwarded(packet, nextHopNodeName = 'Volunteer Relay') {
  const nextHopCount = Number(packet.hop_count) + 1;
  if (nextHopCount > Number(packet.maximum_hops)) {
    return { forwarded: false, reason: 'max_hops_reached' };
  }
  const updated = {
    ...packet,
    hop_count: nextHopCount,
    acknowledgement_status: nextHopCount >= packet.maximum_hops ? 'queued' : 'relayed',
    last_relay_node: nextHopNodeName,
    retry_count: Number(packet.retry_count || 0) + 1,
    forwarded_at: Date.now(),
  };
  await putRecord('relay_queue', updated);
  return { forwarded: true, packet: updated };
}
