// ResQNet — SOS Creation & Online/Offline Synchronization Engine
import { createEmergencyDoc, createEmergencyMessage } from './firebase-service.js';
import {
  saveOfflineEmergency,
  saveOfflineMessage,
  getOfflineEmergencies,
  putRecord,
  getAllRecords,
  deleteRecord,
} from './offline-storage.js';
import { createBlePacket, enqueueRelayPacket } from './ble-message-queue.js';
import { isOnline } from './network-status.js';
import { validateSosInput, validateCoordinates } from './validation.js';
import { generateId, sha256Hex } from './utils.js';

export async function submitSosRequest(profile, formData) {
  const check = validateSosInput(formData);
  if (!check.valid) {
    throw new Error(check.errors.join(' '));
  }

  const coordCheck = validateCoordinates(formData.latitude, formData.longitude);
  const locationStatus = coordCheck.valid ? 'available' : 'unavailable';
  const storedLat = coordCheck.valid ? coordCheck.latitude : 0;
  const storedLng = coordCheck.valid ? coordCheck.longitude : 0;

  const emergencyId = generateId('sos');
  const timestamp = Date.now();
  const integrityHash = await sha256Hex(
    `${emergencyId}|${profile.uid}|${formData.emergencyType}|${storedLat}|${storedLng}|${timestamp}`
  );

  const emergency = {
    emergencyId,
    victimUid: profile.uid,
    victimName: profile.fullName || 'ResQNet User',
    emergencyType: formData.emergencyType,
    severity: formData.severity,
    peopleCount: Number(formData.peopleCount || 1),
    description: String(formData.description || '').trim(),
    latitude: storedLat,
    longitude: storedLng,
    locationStatus,
    address: String(formData.address || '').trim() || (locationStatus === 'unavailable' ? 'Location unavailable' : ''),
    status: 'sos_sent',
    assignedRescuerUid: '',
    assignedRescuerName: '',
    hopCount: 0,
    maximumHops: 5,
    sourceMode: isOnline() ? 'online' : 'offline_sync',
    integrityHash,
    clientCreatedAt: timestamp,
    syncStatus: 'pending',
  };

  // Persist locally first so SOS is never lost if connection drops mid-send
  await saveOfflineEmergency(emergency);

  // Queue initial BLE packet for store-and-forward readiness
  const packet = await createBlePacket({
    messageId: generateId('msg'),
    emergencyId,
    senderId: profile.uid,
    senderName: emergency.victimName,
    senderRole: profile.role || 'victim',
    recipientRole: 'rescuer',
    messageType: 'sos',
    payload: `${emergency.emergencyType} SOS (${emergency.peopleCount} people): ${emergency.description || 'Immediate assistance requested.'}`,
    latitude: emergency.latitude,
    longitude: emergency.longitude,
    locationStatus: emergency.locationStatus,
  });

  const initialMessageRecord = {
    messageId: packet.message_id,
    emergencyId,
    senderId: profile.uid,
    senderName: emergency.victimName,
    senderRole: profile.role || 'victim',
    recipientRole: 'rescuer',
    messageType: 'sos',
    payload: packet.payload,
    latitude: emergency.latitude,
    longitude: emergency.longitude,
    locationStatus: emergency.locationStatus,
    hopCount: 0,
    maximumHops: 5,
    acknowledgementStatus: 'queued',
    integrityHash: packet.integrity_hash,
    expiryTimestamp: packet.expiry_timestamp,
    syncStatus: 'pending',
  };

  if (isOnline()) {
    try {
      await createEmergencyDoc(emergency);
      await createEmergencyMessage({
        ...initialMessageRecord,
        acknowledgementStatus: 'delivered',
      });
      emergency.syncStatus = 'synced';
      await saveOfflineEmergency(emergency);
      await saveOfflineMessage({
        ...initialMessageRecord,
        acknowledgementStatus: 'delivered',
        syncStatus: 'synced',
      });
      return { emergency, synced: true };
    } catch (err) {
      console.error('Online SOS dispatch failed, kept in offline queue:', err);
      await saveOfflineMessage(initialMessageRecord);
      await enqueueRelayPacket(packet, { skipSeenCheck: true });
      return { emergency, synced: false, error: err.message };
    }
  } else {
    await saveOfflineMessage(initialMessageRecord);
    await enqueueRelayPacket(packet, { skipSeenCheck: true });
    return { emergency, synced: false };
  }
}

export async function syncPendingOfflineRecords(profile) {
  if (!isOnline() || !profile?.uid) {
    return { syncedEmergencies: 0, syncedMessages: 0, skipped: true };
  }

  let syncedEmergencies = 0;
  let syncedMessages = 0;

  const pendingEmergencies = (await getOfflineEmergencies()).filter(
    (e) => e.syncStatus === 'pending' && e.victimUid === profile.uid
  );

  for (const em of pendingEmergencies) {
    try {
      await createEmergencyDoc({ ...em, sourceMode: 'offline_sync' });
      await putRecord('emergencies', { ...em, syncStatus: 'synced' });
      syncedEmergencies++;
    } catch (err) {
      console.warn('Could not sync emergency yet:', em.emergencyId, err.message);
    }
  }

  const pendingMsgs = (await getAllRecords('messages')).filter(
    (m) => m.syncStatus === 'pending' && (m.senderId || m.sender_id) === profile.uid
  );

  for (const msg of pendingMsgs) {
    try {
      await createEmergencyMessage({
        messageId: msg.messageId || msg.message_id,
        emergencyId: msg.emergencyId || msg.emergency_id,
        senderId: msg.senderId || msg.sender_id,
        senderName: msg.senderName || msg.sender_name || profile.fullName,
        senderRole: msg.senderRole || msg.sender_role || profile.role,
        recipientRole: msg.recipientRole || msg.recipient_role || 'all',
        messageType: msg.messageType || msg.message_type || 'text',
        payload: msg.payload,
        latitude: Number(msg.latitude || 0),
        longitude: Number(msg.longitude || 0),
        locationStatus:
          msg.locationStatus ||
          msg.location_status ||
          (Number(msg.latitude || 0) === 0 && Number(msg.longitude || 0) === 0 ? 'unavailable' : 'available'),
        hopCount: Number(msg.hopCount || msg.hop_count || 0),
        maximumHops: Number(msg.maximumHops || msg.maximum_hops || 5),
        acknowledgementStatus: 'delivered',
        integrityHash: msg.integrityHash || msg.integrity_hash || '',
        expiryTimestamp: Number(msg.expiryTimestamp || msg.expiry_timestamp || Date.now() + 86400000),
      });
      await putRecord('messages', { ...msg, syncStatus: 'synced', acknowledgementStatus: 'delivered' });
      await deleteRecord('relay_queue', msg.messageId || msg.message_id);
      syncedMessages++;
    } catch (err) {
      console.warn('Could not sync message yet:', msg.id, err.message);
    }
  }

  return { syncedEmergencies, syncedMessages, skipped: false };
}
