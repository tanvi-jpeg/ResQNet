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
  maxChunkBytes: 180,
});

const incomingListeners = new Set();

export function registerBleIncomingHandler(cb) {
  incomingListeners.add(cb);
  return () => incomingListeners.delete(cb);
}

// Processes a real BLE packet pushed from the Android companion bridge (window.ResQNetAndroidBLE).
// Enforces SHA-256 verification, expiry, duplicate suppression, and local store-and-forward caching.
export async function ingestIncomingBlePacket(rawPacket) {
  const packet = typeof rawPacket === 'string' ? JSON.parse(rawPacket) : rawPacket;
  if (!packet || !packet.message_id || !packet.emergency_id) {
    return { accepted: false, reason: 'invalid_packet' };
  }
  if (packet.expiry_timestamp && packet.expiry_timestamp < Date.now()) {
    return { accepted: false, reason: 'expired' };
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

  // Also queue for forwarding if hop budget remains
  if (Number(packet.hop_count || 0) < Number(packet.maximum_hops || 5)) {
    await enqueueRelayPacket(packet);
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
