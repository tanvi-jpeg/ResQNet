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
  // Without confirmed transmission, hop_count must NOT increment
  const unconfirmed = await markPacketForwarded(active, 'Relay Node B');
  assert.equal(unconfirmed.forwarded, false);
  assert.equal(unconfirmed.queued, true);
  assert.equal(unconfirmed.packet.hop_count, 4);

  const fwd = await markPacketForwarded(active, 'Relay Node B', { transmissionConfirmed: true, nodeId: 'node_b' });
  assert.equal(fwd.forwarded, true);
  assert.equal(fwd.packet.hop_count, 5);
  const blocked = await markPacketForwarded(fwd.packet, 'Relay Node C', { transmissionConfirmed: true, nodeId: 'node_c' });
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

test('GPS coordinate validation rejects (0,0), out-of-range, and NaN unless explicitly unavailable', async () => {
  const { validateCoordinates, validateSosInput } = await import('../src/js/validation.js');
  const { hasValidCoordinates, formatCoords } = await import('../src/js/utils.js');

  assert.equal(validateCoordinates(0, 0).valid, false);
  assert.equal(validateCoordinates('0', '0').valid, false);
  assert.equal(validateCoordinates('', '').valid, false);
  assert.equal(validateCoordinates(NaN, 77.5).valid, false);
  assert.equal(validateCoordinates(91, 77.5).valid, false);
  assert.equal(validateCoordinates(12.97, -181).valid, false);
  assert.equal(validateCoordinates(12.9716, 77.5946).valid, true);

  assert.equal(
    validateSosInput({
      emergencyType: 'Flood',
      severity: 'critical',
      peopleCount: 2,
      latitude: 0,
      longitude: 0,
    }).valid,
    false
  );
  assert.equal(
    validateSosInput({
      emergencyType: 'Flood',
      severity: 'critical',
      peopleCount: 2,
      latitude: null,
      longitude: null,
      locationStatus: 'unavailable',
      allowUnavailableLocation: true,
    }).valid,
    true
  );

  assert.equal(hasValidCoordinates(0, 0, 'unavailable'), false);
  assert.equal(hasValidCoordinates(0, 0), false);
  assert.equal(hasValidCoordinates(12.9716, 77.5946, 'available'), true);
  assert.equal(formatCoords(0, 0, 'unavailable'), 'Location unavailable');
  assert.equal(formatCoords(null, null, 'pending'), 'Location pending');
  assert.equal(formatCoords(12.9716, 77.5946, 'available'), '12.97160, 77.59460');
});

test('forwardBlePacket keeps packet queued when no peer exists and increments hops only on confirmed transmission', async () => {
  memoryStore.clear();
  const { forwardBlePacket } = await import('../src/js/ble-service.js');
  const pkt = await createBlePacket({
    messageId: 'msg_fwd_honest_1',
    emergencyId: 'sos_fwd_1',
    senderId: 'uid_victim',
    recipientRole: 'rescuer',
    messageType: 'sos',
    payload: 'Needs evacuation',
    latitude: 12.9716,
    longitude: 77.5946,
  });

  // Enqueue first so relay queue tracking & ACK status update can be verified
  await enqueueRelayPacket(pkt, { skipSeenCheck: true });

  // Path 3: no native bridge or connected Web Bluetooth peer -> stays queued, hop_count unchanged
  delete globalThis.window;
  const noPeer = await forwardBlePacket(pkt, { relayNodeName: 'Volunteer B', nodeId: 'vol_b' });
  assert.equal(noPeer.forwarded, false);
  assert.equal(noPeer.status, 'queued');
  assert.equal(noPeer.requiresCompanion, true);
  assert.equal(noPeer.packet.hop_count, 0);
  assert.match(noPeer.message, /waiting for a nearby device/i);

  // Path 1 (Android bridge reports no peer): stays queued, hop_count unchanged
  globalThis.window = {
    ResQNetAndroidBLE: {
      forwardPacket: () => JSON.stringify({ sent: false, reason: 'no_peer' }),
    },
  };
  const bridgeNoPeer = await forwardBlePacket(pkt, { relayNodeName: 'Volunteer B', nodeId: 'vol_b' });
  assert.equal(bridgeNoPeer.forwarded, false);
  assert.equal(bridgeNoPeer.status, 'queued');
  assert.equal(bridgeNoPeer.packet.hop_count, 0);

  // Path 1 (Android bridge throws write error): marked failed
  globalThis.window = {
    ResQNetAndroidBLE: {
      forwardPacket: () => {
        throw new Error('GATT write failed');
      },
    },
  };
  const failedTx = await forwardBlePacket(pkt, { relayNodeName: 'Volunteer B', nodeId: 'vol_b' });
  assert.equal(failedTx.forwarded, false);
  assert.equal(failedTx.status, 'failed');
  assert.equal(failedTx.reason, 'bridge_write_error');

  // Path 1 (Android bridge success): marked sent, hop_count incremented once
  globalThis.window = {
    ResQNetAndroidBLE: {
      forwardPacket: () => JSON.stringify({ sent: true, peerId: 'peer_c' }),
    },
  };
  const okTx = await forwardBlePacket(pkt, { relayNodeName: 'Volunteer B', nodeId: 'vol_b' });
  assert.equal(okTx.forwarded, true);
  assert.equal(okTx.status, 'sent');
  assert.equal(okTx.packet.hop_count, 1);

  // Duplicate loop guard: same nodeId cannot re-forward
  const loopBlocked = await forwardBlePacket(okTx.packet, { relayNodeName: 'Volunteer B', nodeId: 'vol_b' });
  assert.equal(loopBlocked.forwarded, false);
  assert.equal(loopBlocked.reason, 'duplicate_forward');

  // ACK updates relay queue entry to acknowledged
  await ingestIncomingBlePacket(
    JSON.stringify({ type: 'ack', message_id: 'msg_fwd_honest_1', status: 'acknowledged' }),
    'dev_c'
  );
  const queueAfterAck = await getRelayQueue();
  const entry = queueAfterAck.find((q) => q.message_id === 'msg_fwd_honest_1');
  assert.equal(entry?.acknowledgement_status, 'acknowledged');

  delete globalThis.window;
});

test('Rescuer approval and route authorization deny pending, rejected, and inactive accounts', async () => {
  const { isApprovedRescuer, canAccessRoute } = await import('../src/js/role-management.js');

  const pendingApplicant = { uid: 'u1', role: 'victim', requestedRole: 'rescuer', approvalStatus: 'pending', active: true };
  const pendingRescuerRole = { uid: 'u2', role: 'rescuer', approvalStatus: 'pending', active: true };
  const rejectedRescuer = { uid: 'u3', role: 'rescuer', approvalStatus: 'rejected', active: true };
  const inactiveApprovedRescuer = { uid: 'u4', role: 'rescuer', approvalStatus: 'approved', active: false };
  const approvedRescuer = { uid: 'u5', role: 'rescuer', approvalStatus: 'approved', active: true };
  const admin = { uid: 'u6', role: 'admin', approvalStatus: 'approved', active: true };

  assert.equal(isApprovedRescuer(pendingApplicant), false);
  assert.equal(isApprovedRescuer(pendingRescuerRole), false);
  assert.equal(isApprovedRescuer(rejectedRescuer), false);
  assert.equal(isApprovedRescuer(inactiveApprovedRescuer), false);
  assert.equal(isApprovedRescuer(approvedRescuer), true);
  assert.equal(isApprovedRescuer(admin), true);

  // Pending applicant may visit /rescuer-dashboard to see pending approval screen, not /volunteer-dashboard
  assert.equal(canAccessRoute('/rescuer-dashboard', pendingApplicant), true);
  assert.equal(canAccessRoute('/volunteer-dashboard', pendingApplicant), false);
  assert.equal(canAccessRoute('/volunteer-dashboard', pendingRescuerRole), false);
  assert.equal(canAccessRoute('/volunteer-dashboard', approvedRescuer), true);
  assert.equal(canAccessRoute('/admin-dashboard', approvedRescuer), false);
  assert.equal(canAccessRoute('/admin-dashboard', admin), true);
  assert.equal(canAccessRoute('/rescuer-dashboard', inactiveApprovedRescuer), false);
});

