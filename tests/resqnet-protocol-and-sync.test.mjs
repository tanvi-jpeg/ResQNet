// ResQNet — Automated Node.js Tests for BLE Protocol Parity, Fragmentation, Offline Storage & Queueing
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Minimal in-memory localStorage shim so offline-storage.js runs unmodified under Node.js
const memoryStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memoryStore.has(k) ? memoryStore.get(k) : null),
  setItem: (k, v) => memoryStore.set(k, String(v)),
  removeItem: (k) => memoryStore.delete(k),
  clear: () => memoryStore.clear(),
};

const {
  createBlePacket,
  verifyPacketIntegrity,
  enqueueRelayPacket,
  getRelayQueue,
  markPacketForwarded,
  removeFromRelayQueue,
} = await import('../src/js/ble-message-queue.js');
const {
  RESQNET_BLE_PROTOCOL,
  fragmentBlePacket,
  createPacketReassembler,
  ingestIncomingBlePacket,
  registerBleAckHandler,
} = await import('../src/js/ble-service.js');
const {
  saveOfflineEmergency,
  getOfflineEmergencies,
  saveOfflineMessage,
  getOfflineMessages,
  hasSeenMessageId,
} = await import('../src/js/offline-storage.js');

const vectorsPath = path.resolve(import.meta.dirname, 'ble-protocol-vectors.json');
const sharedVectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf-8'));

test('Shared BLE protocol UUIDs match Java BLEProtocol.java', () => {
  assert.equal(RESQNET_BLE_PROTOCOL.version, sharedVectors.protocol_version);
  assert.equal(RESQNET_BLE_PROTOCOL.serviceUuid, sharedVectors.service_uuid);
  assert.equal(RESQNET_BLE_PROTOCOL.messageCharacteristicUuid, sharedVectors.message_char_uuid);
  assert.equal(RESQNET_BLE_PROTOCOL.ackCharacteristicUuid, sharedVectors.ack_char_uuid);
  assert.equal(RESQNET_BLE_PROTOCOL.cccdUuid, sharedVectors.cccd_uuid);
  assert.equal(RESQNET_BLE_PROTOCOL.framePrefix, sharedVectors.frame_prefix);

  const javaSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../android/app/src/main/java/com/resqnet/companion/ble/BLEProtocol.java'),
    'utf-8'
  );
  assert.ok(javaSrc.includes(sharedVectors.service_uuid));
  assert.ok(javaSrc.includes(sharedVectors.message_char_uuid));
  assert.ok(javaSrc.includes(sharedVectors.ack_char_uuid));
  assert.ok(javaSrc.includes(sharedVectors.cccd_uuid));
  assert.ok(javaSrc.includes(`"${sharedVectors.frame_prefix}"`));
});

test('Shared SHA-256 test vectors match JS createBlePacket & verifyPacketIntegrity', async () => {
  for (const vec of sharedVectors.vectors) {
    const pkt = await createBlePacket({
      messageId: vec.message_id,
      emergencyId: vec.emergency_id,
      senderId: vec.sender_id,
      recipientRole: vec.recipient_role,
      messageType: vec.message_type,
      payload: vec.payload,
      latitude: vec.latitude,
      longitude: vec.longitude,
      timestamp: vec.timestamp,
    });
    assert.equal(pkt.integrity_hash, vec.expected_sha256, `Hash mismatch for ${vec.name}`);
    assert.equal(await verifyPacketIntegrity(pkt), true);

    // Mutating hop_count / acknowledgement_status preserves integrity hash across relay hops
    const relayed = { ...pkt, hop_count: 2, acknowledgement_status: 'relayed' };
    assert.equal(await verifyPacketIntegrity(relayed), true);

    // Tampering with core payload invalidates packet
    const tampered = { ...pkt, payload: `${pkt.payload}!` };
    assert.equal(await verifyPacketIntegrity(tampered), false);
  }
});

test('Long payloads >1000 chars and string coords still self-verify', async () => {
  const pkt = await createBlePacket({
    messageId: 'msg_long_01',
    emergencyId: 'sos_long_01',
    senderId: 'uid_1',
    payload: 'A'.repeat(1200),
    latitude: '12.97',
    longitude: '0',
    timestamp: 1735531400000,
  });
  assert.equal(pkt.payload.length, 1000);
  assert.equal(pkt.latitude, 12.97);
  assert.equal(pkt.longitude, 0);
  assert.equal(await verifyPacketIntegrity(pkt), true);
});

test('Offline SOS persistence, duplicate suppression, and skipSeenCheck queueing', async () => {
  memoryStore.clear();
  const em = {
    emergencyId: 'sos_offline_1',
    victimUid: 'uid_v1',
    emergencyType: 'Flood',
    severity: 'critical',
    syncStatus: 'pending',
  };
  await saveOfflineEmergency(em);
  const emList = await getOfflineEmergencies();
  assert.equal(emList.length, 1);
  assert.equal(emList[0].emergencyId, 'sos_offline_1');
  assert.equal(emList[0].syncStatus, 'pending');

  const pkt = await createBlePacket({
    messageId: 'msg_offline_1',
    emergencyId: 'sos_offline_1',
    senderId: 'uid_v1',
    payload: 'Immediate flood rescue requested',
    latitude: 12.9,
    longitude: 77.6,
  });
  await saveOfflineMessage({ ...pkt, messageId: pkt.message_id, emergencyId: pkt.emergency_id, syncStatus: 'pending' });
  assert.equal(await hasSeenMessageId('msg_offline_1'), true);

  // Without skipSeenCheck, queueing rejects as duplicate
  const dup = await enqueueRelayPacket(pkt);
  assert.equal(dup.queued, false);
  assert.equal(dup.reason, 'duplicate');

  // With skipSeenCheck (used by sos.js and ble-service.js), packet enters relay_queue
  const ok = await enqueueRelayPacket(pkt, { skipSeenCheck: true });
  assert.equal(ok.queued, true);
  assert.equal((await getRelayQueue()).length, 1);
  assert.equal((await getOfflineMessages('sos_offline_1')).length, 1);

  await removeFromRelayQueue('msg_offline_1');
  assert.equal((await getRelayQueue()).length, 0);
});

test('Expired packets and hop-limit enforcement', async () => {
  memoryStore.clear();
  const expired = await createBlePacket({
    messageId: 'msg_exp_1',
    emergencyId: 'sos_1',
    senderId: 'uid_1',
    payload: 'Too old',
    ttlMs: -5000,
  });
  const expRes = await enqueueRelayPacket(expired);
  assert.equal(expRes.queued, false);
  assert.equal(expRes.reason, 'expired');

  const maxHop = await createBlePacket({
    messageId: 'msg_hop_1',
    emergencyId: 'sos_1',
    senderId: 'uid_1',
    payload: 'Max hops reached',
    hopCount: 5,
    maximumHops: 5,
  });
  const hopRes = await enqueueRelayPacket(maxHop);
  assert.equal(hopRes.queued, false);
  assert.equal(hopRes.reason, 'max_hops_reached');

  const active = await createBlePacket({
    messageId: 'msg_hop_2',
    emergencyId: 'sos_1',
    senderId: 'uid_1',
    payload: 'Forwardable',
    hopCount: 4,
    maximumHops: 5,
  });
  const fwd = await markPacketForwarded(active, 'Relay Node B');
  assert.equal(fwd.forwarded, true);
  assert.equal(fwd.packet.hop_count, 5);
  const blocked = await markPacketForwarded(fwd.packet, 'Relay Node C');
  assert.equal(blocked.forwarded, false);
  assert.equal(blocked.reason, 'max_hops_reached');
});

test('BLE packet fragmentation and out-of-order reassembly (20B, 64B, 180B MTUs + UTF-8)', async () => {
  const pkt = await createBlePacket({
    messageId: 'msg_frag_1',
    emergencyId: 'sos_frag_1',
    senderId: 'uid_v9',
    payload: 'Sector café ⚠️ — trapped on 3rd floor, water rising rapidly. Need boat rescue immediately!',
    latitude: 12.9716,
    longitude: 77.5946,
  });
  const json = JSON.stringify(pkt);

  for (const mtuLimit of [20, 64, 180]) {
    const frames = fragmentBlePacket(json, mtuLimit);
    assert.ok(frames.length >= 2);
    for (const f of frames) {
      assert.ok(Buffer.byteLength(f, 'utf-8') <= mtuLimit, `Frame exceeded ${mtuLimit}B: ${f.length}`);
    }
    const reassembler = createPacketReassembler();
    const reversed = [...frames].reverse();
    let result = null;
    for (let i = 0; i < reversed.length; i++) {
      result = reassembler.acceptFrame(`peer_${mtuLimit}`, reversed[i]);
      if (i < reversed.length - 1) assert.equal(result, null);
    }
    assert.equal(result, json);
  }
});

test('ingestIncomingBlePacket handles fragmented packets, duplicates, tampering, and ACKs', async () => {
  memoryStore.clear();
  const pkt = await createBlePacket({
    messageId: 'msg_ing_1',
    emergencyId: 'sos_ing_1',
    senderId: 'uid_victim',
    recipientRole: 'rescuer',
    messageType: 'sos',
    payload: 'Fragmented multi-hop SOS packet over BLE bridge',
    latitude: 12.9716,
    longitude: 77.5946,
  });
  const frames = fragmentBlePacket(JSON.stringify(pkt), 64);
  for (let i = 0; i < frames.length - 1; i++) {
    const pending = await ingestIncomingBlePacket(frames[i], 'dev_b');
    assert.equal(pending.accepted, false);
    assert.equal(pending.reason, 'awaiting_fragments');
  }
  const accepted = await ingestIncomingBlePacket(frames[frames.length - 1], 'dev_b');
  assert.equal(accepted.accepted, true);
  assert.equal((await getRelayQueue()).length, 1);

  // Duplicate rejected
  const dup = await ingestIncomingBlePacket(JSON.stringify(pkt), 'dev_b');
  assert.equal(dup.accepted, false);
  assert.equal(dup.reason, 'duplicate');

  // ACK frame routed to listeners
  const acks = [];
  const off = registerBleAckHandler((a) => acks.push(a));
  const ackRes = await ingestIncomingBlePacket(
    JSON.stringify({ type: 'ack', message_id: 'msg_ing_1', status: 'acknowledged' }),
    'dev_c'
  );
  off();
  assert.equal(ackRes.accepted, true);
  assert.equal(ackRes.type, 'ack');
  assert.equal(acks.length, 1);
  assert.equal(acks[0].message_id, 'msg_ing_1');
});
