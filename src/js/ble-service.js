// ResQNet — BLE Service Bridge (Protocol v1.0)
// NOTE: True BLE GATT advertising, background scanning, and multi-hop physical forwarding
// execute on the native Android Java companion app (/android/).
// In the browser, this module detects Web Bluetooth / Android WebView bridge availability
// and manages the local ResQNet relay protocol queue.

import { verifyPacketIntegrity, enqueueRelayPacket } from './ble-message-queue.js';
import { saveOfflineMessage, hasSeenMessageId, markMessageIdSeen } from './offline-storage.js';

export const RESQNET_BLE_PROTOCOL = Object.freeze({
  version: '1.0.0',
  serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
  messageCharacteristicUuid: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
  ackCharacteristicUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
  cccdUuid: '00002902-0000-1000-8000-00805f9b34fb',
  framePrefix: 'RQ|',
  maxChunkBytes: 180,
  maxFragments: 256,
  reassemblyTimeoutMs: 30000,
});

const incomingListeners = new Set();
const ackListeners = new Set();
let transferSeq = 1;

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function fragmentBlePacket(json, maxWriteBytes = RESQNET_BLE_PROTOCOL.maxChunkBytes) {
  if (!json) return [];
  const safeLimit = Math.max(20, Math.min(Number(maxWriteBytes) || 180, RESQNET_BLE_PROTOCOL.maxChunkBytes));
  const rawBytes = new TextEncoder().encode(json);
  if (rawBytes.length <= safeLimit) {
    return [json];
  }
  const encoded = utf8ToBase64(json);
  const transferId = (transferSeq++ & 0xffff).toString(16);
  const maxChunkChars = Math.max(4, safeLimit - 16);
  const total = Math.ceil(encoded.length / maxChunkChars);
  if (total > RESQNET_BLE_PROTOCOL.maxFragments) {
    throw new Error(`Packet exceeds maximum BLE fragment count: ${total}`);
  }
  const frames = [];
  for (let i = 0; i < total; i++) {
    const start = i * maxChunkChars;
    const chunk = encoded.slice(start, start + maxChunkChars);
    frames.push(`${RESQNET_BLE_PROTOCOL.framePrefix}${transferId}|${i}/${total}|${chunk}`);
  }
  return frames;
}

export function createPacketReassembler() {
  const pending = new Map();
  return {
    acceptFrame(sourceKey, rawFrame) {
      if (!rawFrame || typeof rawFrame !== 'string') return null;
      const now = Date.now();
      for (const [k, buf] of pending.entries()) {
        if (now - buf.createdAt > RESQNET_BLE_PROTOCOL.reassemblyTimeoutMs) {
          pending.delete(k);
        }
      }
      if (!rawFrame.startsWith(RESQNET_BLE_PROTOCOL.framePrefix)) {
        return rawFrame;
      }
      const firstSep = rawFrame.indexOf('|');
      const secondSep = rawFrame.indexOf('|', firstSep + 1);
      const thirdSep = rawFrame.indexOf('|', secondSep + 1);
      if (firstSep < 0 || secondSep < 0 || thirdSep < 0) return null;
      const transferId = rawFrame.slice(firstSep + 1, secondSep);
      const idxTotal = rawFrame.slice(secondSep + 1, thirdSep).split('/');
      if (idxTotal.length !== 2) return null;
      const index = Number(idxTotal[0]);
      const total = Number(idxTotal[1]);
      const chunk = rawFrame.slice(thirdSep + 1);
      if (
        !Number.isInteger(index) ||
        !Number.isInteger(total) ||
        total <= 0 ||
        total > RESQNET_BLE_PROTOCOL.maxFragments ||
        index < 0 ||
        index >= total
      ) {
        return null;
      }
      const key = `${sourceKey || 'peer'}:${transferId}`;
      let buf = pending.get(key);
      if (!buf) {
        buf = { total, chunks: new Array(total).fill(null), receivedCount: 0, createdAt: now };
        pending.set(key, buf);
      }
      if (buf.total !== total) {
        pending.delete(key);
        return null;
      }
      if (buf.chunks[index] === null) {
        buf.chunks[index] = chunk;
        buf.receivedCount += 1;
      }
      if (buf.receivedCount < buf.total) return null;
      pending.delete(key);
      try {
        return base64ToUtf8(buf.chunks.join(''));
      } catch {
        return null;
      }
    },
    clearAll() {
      pending.clear();
    },
  };
}

const bridgeReassembler = createPacketReassembler();

export function registerBleIncomingHandler(cb) {
  incomingListeners.add(cb);
  return () => incomingListeners.delete(cb);
}

export function registerBleAckHandler(cb) {
  ackListeners.add(cb);
  return () => ackListeners.delete(cb);
}

// Processes a real BLE packet or ACK pushed from the Android companion bridge (window.ResQNetAndroidBLE).
// Supports both unfragmented JSON and RQ| chunked frames matching Android BLEProtocol.java.
export async function ingestIncomingBlePacket(rawPacket, sourceKey = 'android_bridge') {
  let decoded = rawPacket;
  if (typeof rawPacket === 'string') {
    const complete = bridgeReassembler.acceptFrame(sourceKey, rawPacket);
    if (complete === null) {
      return { accepted: false, reason: 'awaiting_fragments' };
    }
    try {
      decoded = JSON.parse(complete);
    } catch {
      return { accepted: false, reason: 'invalid_json' };
    }
  }

  if (decoded && String(decoded.type || '').toLowerCase() === 'ack') {
    for (const cb of ackListeners) {
      try {
        cb(decoded);
      } catch (err) {
        console.error('BLE ACK listener error:', err);
      }
    }
    return { accepted: true, type: 'ack', ack: decoded };
  }

  const packet = decoded;
  if (!packet || !packet.message_id || !packet.emergency_id) {
    return { accepted: false, reason: 'invalid_packet' };
  }
  if (packet.expiry_timestamp && packet.expiry_timestamp < Date.now()) {
    return { accepted: false, reason: 'expired' };
  }
  if (Number(packet.hop_count || 0) > Number(packet.maximum_hops || 5)) {
    return { accepted: false, reason: 'max_hops_reached' };
  }
  const alreadySeen = await hasSeenMessageId(packet.message_id);
  if (alreadySeen) {
    return { accepted: false, reason: 'duplicate' };
  }
  const validHash = await verifyPacketIntegrity(packet);
  if (!validHash) {
    return { accepted: false, reason: 'integrity_mismatch' };
  }

  await markMessageIdSeen(packet.message_id, {
    emergencyId: packet.emergency_id,
    hopCount: packet.hop_count || 0,
    transport: 'ble_relay',
  });

  const stored = await saveOfflineMessage({
    ...packet,
    messageId: packet.message_id,
    emergencyId: packet.emergency_id,
    senderId: packet.sender_id,
    senderName: packet.sender_name || 'BLE Node',
    senderRole: packet.sender_role || 'victim',
    recipientRole: packet.recipient_role || 'rescuer',
    messageType: packet.message_type || 'text',
    hopCount: Number(packet.hop_count || 0),
    maximumHops: Number(packet.maximum_hops || 5),
    acknowledgementStatus: 'relayed',
    integrityHash: packet.integrity_hash,
    expiryTimestamp: packet.expiry_timestamp,
    transport: 'ble_relay',
    syncStatus: 'pending',
  });

  // Queue for forwarding if hop budget remains (skipSeenCheck since we just recorded it above)
  if (Number(packet.hop_count || 0) < Number(packet.maximum_hops || 5)) {
    await enqueueRelayPacket(packet, { skipSeenCheck: true });
  }

  for (const cb of incomingListeners) {
    try {
      cb(stored);
    } catch (err) {
      console.error('BLE listener error:', err);
    }
  }
  return { accepted: true, message: stored };
}

// Expose global hook for the native Android Java WebView bridge (no simulated packets created here).
if (typeof window !== 'undefined') {
  window.onResQNetBlePacket = (rawPacket) => ingestIncomingBlePacket(rawPacket);
}

export function getBleCapabilities() {
  const hasNativeBridge = typeof window !== 'undefined' && Boolean(window.ResQNetAndroidBLE);
  const hasWebBluetooth = typeof navigator !== 'undefined' && Boolean(navigator.bluetooth);
  return {
    hasNativeBridge,
    hasWebBluetooth,
    supportsAdvertising: hasNativeBridge,
    supportsGattServer: hasNativeBridge,
    supportsBackgroundScan: hasNativeBridge,
    mode: hasNativeBridge
      ? 'Ready to connect with nearby ResQNet devices'
      : hasWebBluetooth
      ? 'Basic nearby device detection available'
      : 'Messages are saved offline and sent automatically when you reconnect',
  };
}

export async function scanWebBluetoothDevice() {
  if (typeof window !== 'undefined' && window.ResQNetAndroidBLE?.startScan) {
    window.ResQNetAndroidBLE.startScan();
    return { ok: true, source: 'nearby_device' };
  }
  if (typeof navigator === 'undefined' || !navigator.bluetooth) {
    return {
      ok: false,
      reason: 'Searching for nearby devices is not available in this browser. Your messages will still be saved and sent automatically when you reconnect.',
    };
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [RESQNET_BLE_PROTOCOL.serviceUuid] }],
      optionalServices: [RESQNET_BLE_PROTOCOL.serviceUuid],
    });
    return {
      ok: true,
      source: 'nearby_device',
      device: { id: device.id, name: device.name || 'Nearby ResQNet Device' },
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'No nearby ResQNet device was selected. Please try again when closer to another device.',
    };
  }
}

export function getCompanionRelayNote() {
  return getBleCapabilities().mode;
}
