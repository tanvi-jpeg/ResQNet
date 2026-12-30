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

export const RELAY_STATUS = Object.freeze({
  PENDING: 'pending',
  QUEUED: 'queued',
  SENDING: 'sending',
  SENT: 'sent',
  ACKNOWLEDGED: 'acknowledged',
  FAILED: 'failed',
});

function hasValidCoordPair(lat, lng) {
  if (lat === null || lat === undefined || lng === null || lng === undefined || lat === '' || lng === '') {
    return false;
  }
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (nLat === 0 && nLng === 0) return false;
  return true;
}

export async function createBlePacket({
  messageId = generateId('msg'),
  emergencyId,
  senderId,
  senderName = 'ResQNet User',
  senderRole = 'victim',
  recipientRole = 'rescuer',
  messageType = 'text',
  payload,
  latitude = null,
  longitude = null,
  locationStatus = null,
  hopCount = 0,
  maximumHops = DEFAULT_MAX_HOPS,
  ttlMs = DEFAULT_TTL_MS,
  timestamp = Date.now(),
}) {
  const safePayload = String(payload || '').slice(0, 1000);
  const hasExplicitNumeric = latitude !== null && latitude !== undefined && latitude !== '' &&
    longitude !== null && longitude !== undefined && longitude !== '';
  const safeLat = hasExplicitNumeric && Number.isFinite(Number(latitude)) ? Number(latitude) : 0;
  const safeLng = hasExplicitNumeric && Number.isFinite(Number(longitude)) ? Number(longitude) : 0;
  const derivedLocationStatus =
    locationStatus === 'available' || locationStatus === 'unavailable' || locationStatus === 'pending'
      ? locationStatus
      : hasValidCoordPair(latitude, longitude)
        ? 'available'
        : 'unavailable';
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
    location_status: derivedLocationStatus,
    timestamp: safeTimestamp,
    expiry_timestamp: expiryTimestamp,
    hop_count: Number(hopCount),
    maximum_hops: Math.min(20, Math.max(1, Number(maximumHops))),
    acknowledgement_status: RELAY_STATUS.QUEUED,
    integrity_hash: integrityHash,
    retry_count: 0,
    forwarded_by: [],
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

export function validatePacketForForward(packet, { now = Date.now(), nodeId = '' } = {}) {
  if (!packet || !packet.message_id || !packet.emergency_id || !packet.sender_id) {
    return { allowed: false, reason: 'invalid_packet' };
  }
  if (packet.expiry_timestamp && Number(packet.expiry_timestamp) < now) {
    return { allowed: false, reason: 'expired' };
  }
  const hopCount = Number(packet.hop_count || 0);
  const maxHops = Number(packet.maximum_hops || DEFAULT_MAX_HOPS);
  if (!Number.isFinite(hopCount) || !Number.isFinite(maxHops) || hopCount < 0 || maxHops < 1) {
    return { allowed: false, reason: 'invalid_hop_bounds' };
  }
  if (hopCount + 1 > maxHops) {
    return { allowed: false, reason: 'max_hops_reached' };
  }
  if (packet.acknowledgement_status === RELAY_STATUS.ACKNOWLEDGED) {
    return { allowed: false, reason: 'already_acknowledged' };
  }
  const forwardedBy = Array.isArray(packet.forwarded_by) ? packet.forwarded_by : [];
  if (nodeId && (forwardedBy.includes(nodeId) || packet.last_relay_node_id === nodeId)) {
    return { allowed: false, reason: 'duplicate_forward' };
  }
  return { allowed: true };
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
  await putRecord('relay_queue', {
    ...packet,
    id: packet.message_id,
    acknowledgement_status: packet.acknowledgement_status || RELAY_STATUS.QUEUED,
  });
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

export async function updateRelayPacketStatus(messageId, status, extra = {}) {
  const items = await getAllRecords('relay_queue');
  const existing = items.find((r) => r.id === messageId || r.message_id === messageId);
  if (!existing) return null;
  const updated = {
    ...existing,
    ...extra,
    id: existing.message_id || existing.id,
    acknowledgement_status: status,
    status_updated_at: Date.now(),
  };
  await putRecord('relay_queue', updated);
  return updated;
}

/**
 * Records a packet as transmitted ONLY AFTER a real BLE write or native bridge handoff succeeded.
 * Never call this when no peer is connected or when transmission was merely simulated.
 */
export async function markPacketForwarded(
  packet,
  nextHopNodeName = 'Volunteer Relay',
  { transmissionConfirmed = false, nodeId = '', peerId = '' } = {}
) {
  if (!transmissionConfirmed) {
    const queued = {
      ...packet,
      id: packet.message_id || packet.id,
      acknowledgement_status: RELAY_STATUS.QUEUED,
      status_reason: 'waiting_for_peer',
      status_updated_at: Date.now(),
    };
    await putRecord('relay_queue', queued);
    return {
      forwarded: false,
      queued: true,
      reason: 'no_transmission',
      packet: queued,
    };
  }

  const check = validatePacketForForward(packet, { nodeId });
  if (!check.allowed) {
    return { forwarded: false, reason: check.reason };
  }

  const nextHopCount = Number(packet.hop_count || 0) + 1;
  const forwardedBy = Array.isArray(packet.forwarded_by) ? [...packet.forwarded_by] : [];
  if (nodeId && !forwardedBy.includes(nodeId)) {
    forwardedBy.push(nodeId);
  }
  const updated = {
    ...packet,
    id: packet.message_id || packet.id,
    hop_count: nextHopCount,
    acknowledgement_status: RELAY_STATUS.SENT,
    last_relay_node: nextHopNodeName,
    last_relay_node_id: nodeId || packet.last_relay_node_id || '',
    forwarded_to_peer: peerId || '',
    forwarded_by: forwardedBy,
    retry_count: Number(packet.retry_count || 0) + 1,
    forwarded_at: Date.now(),
    status_reason: 'transmitted_to_peer',
    status_updated_at: Date.now(),
  };
  await putRecord('relay_queue', updated);
  return { forwarded: true, packet: updated };
}
