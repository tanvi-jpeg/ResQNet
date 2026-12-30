// ResQNet — BLE Service Bridge (Protocol v1.0)
// NOTE: True BLE GATT advertising, background scanning, and multi-hop physical forwarding
// execute on the native Android Java companion app (/android/).
// In the browser, this module detects Web Bluetooth / Android WebView bridge availability
// and manages the local ResQNet relay protocol queue.

import {
  verifyPacketIntegrity,
  enqueueRelayPacket,
  validatePacketForForward,
  updateRelayPacketStatus,
  markPacketForwarded,
  RELAY_STATUS,
} from './ble-message-queue.js';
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
let activeWebPeer = null; // { device, server, messageChar, ackChar }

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

export function getConnectedBlePeer() {
  if (typeof window !== 'undefined' && window.ResQNetAndroidBLE) {
    try {
      const count = typeof window.ResQNetAndroidBLE.getConnectedPeerCount === 'function'
        ? Number(window.ResQNetAndroidBLE.getConnectedPeerCount() || 0)
        : null;
      return {
        connected: count === null ? true : count > 0,
        source: 'android_bridge',
        peerCount: count,
      };
    } catch {
      return { connected: false, source: 'android_bridge', peerCount: 0 };
    }
  }
  if (activeWebPeer?.device?.gatt?.connected && activeWebPeer?.messageChar) {
    return {
      connected: true,
      source: 'web_bluetooth',
      peerId: activeWebPeer.device.id || 'web_peer',
      peerName: activeWebPeer.device.name || 'Nearby ResQNet Device',
      peerCount: 1,
    };
  }
  return { connected: false, source: null, peerCount: 0 };
}

export function disconnectWebBluetoothPeer() {
  if (activeWebPeer?.device?.gatt?.connected) {
    try {
      activeWebPeer.device.gatt.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
  activeWebPeer = null;
}

/**
 * Forwards an emergency packet over a REAL BLE transport:
 * 1) Android WebView native BLE bridge (window.ResQNetAndroidBLE.forwardPacket / sendPacket)
 * 2) Connected Web Bluetooth GATT message characteristic using RQ| fragmentation
 * Never simulates success or increments hop_count unless transmission handoff succeeds.
 */
export async function forwardBlePacket(
  packet,
  { relayNodeName = 'Volunteer Relay', nodeId = '', peerOverride = null } = {}
) {
  const integrityOk = await verifyPacketIntegrity(packet);
  if (!integrityOk) {
    await updateRelayPacketStatus(packet.message_id, RELAY_STATUS.FAILED, {
      status_reason: 'integrity_mismatch',
    });
    return {
      status: RELAY_STATUS.FAILED,
      forwarded: false,
      reason: 'integrity_mismatch',
      message: 'Packet integrity verification failed — forwarding blocked.',
    };
  }

  const check = validatePacketForForward(packet, { nodeId });
  if (!check.allowed) {
    return {
      status: check.reason === 'already_acknowledged' ? RELAY_STATUS.ACKNOWLEDGED : RELAY_STATUS.FAILED,
      forwarded: false,
      reason: check.reason,
      message:
        check.reason === 'max_hops_reached'
          ? 'This message has reached its maximum hop limit and cannot be forwarded further.'
          : check.reason === 'expired'
            ? 'This message has expired and cannot be forwarded.'
            : check.reason === 'duplicate_forward'
              ? 'This device has already forwarded this message.'
              : check.reason === 'already_acknowledged'
                ? 'This message has already been acknowledged by a receiving device.'
                : 'This packet cannot be forwarded.',
    };
  }

  // Prepare next-hop payload preserving message_id, sender, emergency details, coords, timestamp & integrity hash.
  const nextHopCount = Number(packet.hop_count || 0) + 1;
  const outboundPacket = {
    ...packet,
    hop_count: nextHopCount,
    acknowledgement_status: 'relayed',
    last_relay_node: relayNodeName,
  };
  const jsonPayload = JSON.stringify(outboundPacket);

  // Path 1: Native Android BLE companion bridge
  const bridge = typeof window !== 'undefined' ? window.ResQNetAndroidBLE : null;
  if (bridge && (typeof bridge.forwardPacket === 'function' || typeof bridge.sendPacket === 'function')) {
    await updateRelayPacketStatus(packet.message_id, RELAY_STATUS.SENDING);
    try {
      const rawResult =
        typeof bridge.forwardPacket === 'function'
          ? await bridge.forwardPacket(jsonPayload)
          : await bridge.sendPacket(jsonPayload);
      let parsed = rawResult;
      if (typeof rawResult === 'string') {
        try {
          parsed = JSON.parse(rawResult);
        } catch {
          parsed = { ok: rawResult === 'true' || rawResult === 'sent' || rawResult === 'ok' };
        }
      }
      const handoffConfirmed =
        parsed === true ||
        (parsed && typeof parsed === 'object' && (parsed.sent === true || parsed.ok === true || parsed.handoffConfirmed === true));
      if (!handoffConfirmed) {
        const queued = await markPacketForwarded(packet, relayNodeName, {
          transmissionConfirmed: false,
          nodeId,
        });
        return {
          status: RELAY_STATUS.QUEUED,
          forwarded: false,
          queued: true,
          requiresPeer: true,
          reason: parsed?.reason || 'no_peer',
          message: 'Forwarding queued — waiting for a nearby device',
          packet: queued.packet,
        };
      }
      const forwarded = await markPacketForwarded(packet, relayNodeName, {
        transmissionConfirmed: true,
        nodeId,
        peerId: parsed?.peerId || 'android_ble_peer',
      });
      return {
        status: RELAY_STATUS.SENT,
        forwarded: true,
        transport: 'android_bridge',
        message: 'Packet handed off to nearby BLE device — awaiting acknowledgement.',
        packet: forwarded.packet,
      };
    } catch (err) {
      await updateRelayPacketStatus(packet.message_id, RELAY_STATUS.FAILED, {
        status_reason: 'bridge_write_error',
      });
      return {
        status: RELAY_STATUS.FAILED,
        forwarded: false,
        reason: 'bridge_write_error',
        message: 'Transmission to the nearby device failed. The packet remains in your queue.',
      };
    }
  }

  // Path 2: Connected Web Bluetooth GATT peer (only if user connected a compatible ResQNet peripheral)
  const peer = peerOverride || activeWebPeer;
  if (peer?.device?.gatt?.connected && peer?.messageChar) {
    await updateRelayPacketStatus(packet.message_id, RELAY_STATUS.SENDING);
    try {
      const frames = fragmentBlePacket(jsonPayload, RESQNET_BLE_PROTOCOL.maxChunkBytes);
      const encoder = new TextEncoder();
      for (const frame of frames) {
        const bytes = encoder.encode(frame);
        if (typeof peer.messageChar.writeValueWithResponse === 'function') {
          await peer.messageChar.writeValueWithResponse(bytes);
        } else if (typeof peer.messageChar.writeValue === 'function') {
          await peer.messageChar.writeValue(bytes);
        } else {
          throw new Error('GATT characteristic write unsupported');
        }
      }
      const forwarded = await markPacketForwarded(packet, relayNodeName, {
        transmissionConfirmed: true,
        nodeId,
        peerId: peer.device.id || 'web_bluetooth_peer',
      });
      return {
        status: RELAY_STATUS.SENT,
        forwarded: true,
        transport: 'web_bluetooth',
        frameCount: frames.length,
        message: 'Packet sent to connected BLE device — awaiting acknowledgement.',
        packet: forwarded.packet,
      };
    } catch (err) {
      await updateRelayPacketStatus(packet.message_id, RELAY_STATUS.FAILED, {
        status_reason: 'gatt_write_failed',
      });
      return {
        status: RELAY_STATUS.FAILED,
        forwarded: false,
        reason: 'gatt_write_failed',
        message: 'Could not transmit to the connected BLE device. Please retry when closer.',
      };
    }
  }

  // Path 3: Honest fallback — NO nearby peer connected (or browser lacks native BLE relay)
  const caps = getBleCapabilities();
  const queued = await markPacketForwarded(packet, relayNodeName, {
    transmissionConfirmed: false,
    nodeId,
  });
  return {
    status: RELAY_STATUS.QUEUED,
    forwarded: false,
    queued: true,
    requiresCompanion: !caps.hasNativeBridge && !caps.hasWebBluetooth,
    noPeerConnected: true,
    reason: !caps.hasNativeBridge && !caps.hasWebBluetooth ? 'requires_android_companion' : 'no_peer',
    message:
      !caps.hasNativeBridge && !caps.hasWebBluetooth
        ? 'Forwarding queued — waiting for a nearby device. Native BLE forwarding requires the Android BLE companion app.'
        : 'Forwarding queued — waiting for a nearby device',
    packet: queued.packet,
  };
}

// Processes a real BLE packet or ACK pushed from the Android companion bridge (window.ResQNetAndroidBLE)
// or a connected Web Bluetooth ACK characteristic notification.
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
    const ackMsgId = decoded.message_id;
    if (ackMsgId) {
      await updateRelayPacketStatus(ackMsgId, RELAY_STATUS.ACKNOWLEDGED, {
        acknowledged_at: Date.now(),
        status_reason: 'ack_received',
      });
    }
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
    acknowledgementStatus: RELAY_STATUS.QUEUED,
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
      ? 'Android BLE companion bridge detected — direct device forwarding available'
      : hasWebBluetooth
      ? 'Browser Web Bluetooth can connect to a nearby ResQNet GATT device; full background relay & advertising require the Android BLE companion app'
      : 'This browser cannot access native BLE forwarding. Packets stay queued offline — use the Android BLE companion app for device-to-device relay',
  };
}

export async function scanWebBluetoothDevice() {
  if (typeof window !== 'undefined' && window.ResQNetAndroidBLE?.startScan) {
    window.ResQNetAndroidBLE.startScan();
    return { ok: true, source: 'android_bridge' };
  }
  if (typeof navigator === 'undefined' || !navigator.bluetooth) {
    return {
      ok: false,
      requiresCompanion: true,
      reason:
        'Native BLE forwarding requires the Android BLE companion application. This browser cannot scan or advertise BLE emergency relays.',
    };
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [RESQNET_BLE_PROTOCOL.serviceUuid] }],
      optionalServices: [RESQNET_BLE_PROTOCOL.serviceUuid],
    });
    let connected = false;
    let messageChar = null;
    let ackChar = null;
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(RESQNET_BLE_PROTOCOL.serviceUuid);
      messageChar = await service.getCharacteristic(RESQNET_BLE_PROTOCOL.messageCharacteristicUuid);
      try {
        ackChar = await service.getCharacteristic(RESQNET_BLE_PROTOCOL.ackCharacteristicUuid);
        await ackChar.startNotifications();
        ackChar.addEventListener('characteristicvaluechanged', (ev) => {
          const val = ev.target?.value;
          if (!val) return;
          const bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
          const text = new TextDecoder().decode(bytes);
          ingestIncomingBlePacket(text, device.id || 'web_bluetooth');
        });
      } catch {
        // ACK notifications optional if peripheral omits CCCD
      }
      device.addEventListener('gattserverdisconnected', () => {
        if (activeWebPeer?.device?.id === device.id) {
          activeWebPeer = null;
        }
      });
      activeWebPeer = { device, server, messageChar, ackChar };
      connected = true;
    } catch {
      activeWebPeer = null;
    }
    return {
      ok: true,
      connected,
      source: 'web_bluetooth',
      device: { id: device.id, name: device.name || 'Nearby ResQNet Device' },
    };
  } catch {
    return {
      ok: false,
      reason: 'No nearby ResQNet device was selected. Forwarding will stay queued until a peer connects.',
    };
  }
}

export function getCompanionRelayNote() {
  return getBleCapabilities().mode;
}
