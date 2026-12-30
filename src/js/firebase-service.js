// ResQNet — Firestore CRUD, Live Listeners & Idempotent Offline Sync
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import {
  db,
  auth,
  handleFirestoreError,
  OperationType,
  isTransientOfflineError,
  fetchDocumentViaRest,
} from './firebase-config.js';
import { generateId } from './utils.js';

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Firestore read timed out.');
      err.code = 'unavailable';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function getUserProfile(uid) {
  const path = `users/${uid}`;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'users', uid)), 4000);
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    if (isTransientOfflineError(err)) {
      try {
        const restDoc = await fetchDocumentViaRest(path, 8000);
        return restDoc.exists ? { id: restDoc.id, ...restDoc.data } : null;
      } catch (restErr) {
        if (restErr?.code === 'permission-denied') {
          handleFirestoreError(restErr, OperationType.GET, path);
        }
        const offlineErr = new Error('Cloud Firestore is temporarily unreachable.');
        offlineErr.code = 'unavailable';
        throw offlineErr;
      }
    }
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function createUserProfileRecords(payload) {
  const {
    uid,
    fullName,
    email,
    phone,
    bloodGroup,
    emergencyContact,
    role,
    requestedRole,
    approvalStatus,
    availability,
    locationText,
  } = payload;
  const safeName = String(fullName || email?.split('@')[0] || 'ResQNet User').trim().slice(0, 120) || 'ResQNet User';
  const safeEmail = String(email || '').trim().slice(0, 180);
  const safeAvailability = ['available', 'busy', 'offline'].includes(availability) ? availability : 'available';

  let currentPath = `users/${uid}`;
  let currentOp = OperationType.CREATE;
  try {
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    let effectiveRole = role;
    let effectiveRequestedRole = requestedRole;
    let effectiveApprovalStatus = approvalStatus;

    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        fullName: safeName,
        email: safeEmail,
        phone: String(phone || '').slice(0, 32),
        bloodGroup: bloodGroup || '',
        emergencyContact: String(emergencyContact || '').slice(0, 64),
        role: effectiveRole,
        requestedRole: effectiveRequestedRole,
        approvalStatus: effectiveApprovalStatus,
        active: true,
        availability: safeAvailability,
        locationText: String(locationText || '').slice(0, 200),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = userSnap.data();
      effectiveRole = existing.role || role;
      effectiveRequestedRole = existing.requestedRole || requestedRole;
      effectiveApprovalStatus = existing.approvalStatus || approvalStatus;
    }

    currentPath = `users_public/${uid}`;
    const publicRef = doc(db, 'users_public', uid);
    const publicSnap = await getDoc(publicRef);
    if (!publicSnap.exists()) {
      await setDoc(publicRef, {
        uid,
        displayName: safeName,
        role: effectiveRole,
        approvalStatus: effectiveApprovalStatus,
        availability: safeAvailability,
        active: true,
        updatedAt: serverTimestamp(),
      });
    }

    if (effectiveRequestedRole === 'rescuer') {
      currentPath = `rescuers/${uid}`;
      const rescuerRef = doc(db, 'rescuers', uid);
      const rescuerSnap = await getDoc(rescuerRef);
      if (!rescuerSnap.exists()) {
        await setDoc(rescuerRef, {
          uid,
          displayName: safeName,
          unitName: 'Pending Verification',
          specialty: 'General Rescue',
          approvalStatus: effectiveRole === 'admin' ? 'approved' : 'pending',
          availability: 'offline',
          activeAssignmentId: '',
          updatedAt: serverTimestamp(),
        });
      }
    } else if (effectiveRole === 'volunteer') {
      currentPath = `volunteers/${uid}`;
      const volunteerRef = doc(db, 'volunteers', uid);
      const volunteerSnap = await getDoc(volunteerRef);
      if (!volunteerSnap.exists()) {
        await setDoc(volunteerRef, {
          uid,
          displayName: safeName,
          region: String(locationText || 'Local Sector').slice(0, 120),
          availability: 'available',
          relayEnabled: true,
          relayedCount: 0,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, currentOp, currentPath);
  }
}

export async function updateOwnUserProfile(uid, updates) {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      fullName: String(updates.fullName || '').slice(0, 120),
      phone: String(updates.phone || '').slice(0, 32),
      bloodGroup: updates.bloodGroup || '',
      emergencyContact: String(updates.emergencyContact || '').slice(0, 64),
      availability: updates.availability || 'available',
      locationText: String(updates.locationText || '').slice(0, 200),
      updatedAt: serverTimestamp(),
    });

    await updateDoc(doc(db, 'users_public', uid), {
      displayName: String(updates.fullName || '').slice(0, 120),
      availability: updates.availability || 'available',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateVolunteerState(uid, updates) {
  const path = `volunteers/${uid}`;
  try {
    await setDoc(
      doc(db, 'volunteers', uid),
      {
        uid,
        displayName: String(updates.displayName || 'Volunteer').slice(0, 120),
        region: String(updates.region || 'Local Sector').slice(0, 120),
        availability: updates.availability || 'available',
        relayEnabled: Boolean(updates.relayEnabled),
        relayedCount: Math.max(0, Number(updates.relayedCount || 0)),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateRescuerAvailability(uid, availability) {
  const path = `rescuers/${uid}`;
  try {
    await updateDoc(doc(db, 'rescuers', uid), {
      availability,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'users', uid), {
      availability,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'users_public', uid), {
      availability,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function createEmergencyDoc(emergency) {
  const path = `emergencies/${emergency.emergencyId}`;
  try {
    const ref = doc(db, 'emergencies', emergency.emergencyId);
    // Only skip creation if the caller is already authorized to read an existing duplicate
    try {
      const existing = await getDoc(ref);
      if (existing.exists()) {
        return { id: existing.id, ...existing.data(), duplicatePrevented: true };
      }
    } catch {
      // Non-existent docs deny allow get when rules inspect resource.data; proceed to create
    }
    const payload = {
      emergencyId: emergency.emergencyId,
      victimUid: emergency.victimUid,
      victimName: String(emergency.victimName || 'ResQNet User').slice(0, 120),
      emergencyType: emergency.emergencyType,
      severity: emergency.severity,
      peopleCount: Math.min(500, Math.max(1, Number(emergency.peopleCount || 1))),
      description: String(emergency.description || '').slice(0, 1000),
      latitude: emergency.locationStatus === 'unavailable' ? 0 : Number(emergency.latitude),
      longitude: emergency.locationStatus === 'unavailable' ? 0 : Number(emergency.longitude),
      locationStatus: ['available', 'unavailable', 'pending'].includes(emergency.locationStatus)
        ? emergency.locationStatus
        : 'available',
      address: String(emergency.address || '').slice(0, 240),
      status: 'sos_sent',
      assignedRescuerUid: '',
      assignedRescuerName: '',
      hopCount: Number(emergency.hopCount || 0),
      maximumHops: Number(emergency.maximumHops || 5),
      sourceMode: emergency.sourceMode || 'online',
      integrityHash: String(emergency.integrityHash || '').slice(0, 128),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function getEmergencyById(emergencyId) {
  const path = `emergencies/${emergencyId}`;
  try {
    const snap = await getDoc(doc(db, 'emergencies', emergencyId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

function sortByCreatedDesc(items) {
  return [...items].sort((a, b) => {
    const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : (a.createdAt?.seconds || 0) * 1000;
    const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : (b.createdAt?.seconds || 0) * 1000;
    return tb - ta;
  });
}

export async function listEmergenciesForUser(profile, maxCount = 50) {
  const path = 'emergencies';
  try {
    const col = collection(db, 'emergencies');
    const canSeeAll =
      profile.role === 'admin' ||
      profile.role === 'volunteer' ||
      (profile.role === 'rescuer' && profile.approvalStatus === 'approved');
    const q = canSeeAll
      ? query(col, orderBy('createdAt', 'desc'), limit(maxCount))
      : query(col, where('victimUid', '==', profile.uid), limit(maxCount));
    const snap = await getDocs(q);
    return sortByCreatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export function subscribeEmergencies(profile, onData, onError) {
  const path = 'emergencies';
  const col = collection(db, 'emergencies');
  const canSeeAll =
    profile.role === 'admin' ||
    profile.role === 'volunteer' ||
    (profile.role === 'rescuer' && profile.approvalStatus === 'approved');
  const q = canSeeAll
    ? query(col, orderBy('createdAt', 'desc'), limit(50))
    : query(col, where('victimUid', '==', profile.uid), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      onData(sortByCreatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function updateEmergencyStatus(emergencyId, updates) {
  const path = `emergencies/${emergencyId}`;
  try {
    await updateDoc(doc(db, 'emergencies', emergencyId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateEmergencyStatusWithLog(emergency, nextStatus, actorProfile, note = '') {
  const emPath = `emergencies/${emergency.emergencyId}`;
  try {
    const updatePayload = {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    };
    if (
      (nextStatus === 'rescuer_assigned' || nextStatus === 'acknowledged') &&
      !emergency.assignedRescuerUid &&
      actorProfile?.role === 'rescuer'
    ) {
      updatePayload.assignedRescuerUid = actorProfile.uid;
      updatePayload.assignedRescuerName = String(actorProfile.fullName || 'Rescuer').slice(0, 120);
    }

    await updateDoc(doc(db, 'emergencies', emergency.emergencyId), updatePayload);

    const statusTextMap = {
      sos_received: 'SOS Received',
      acknowledged: 'Acknowledged',
      rescuer_assigned: 'Rescue Team Assigned',
      help_on_the_way: 'Team En Route',
      reached_location: 'Reached Location',
      victim_assisted: 'Victim Assisted',
      resolved: 'Emergency Resolved',
      rejected: 'Rejected',
    };
    const label = statusTextMap[nextStatus] || nextStatus;
    const msgId = generateId('msg');
    const body = note
      ? `Status changed to ${label} by ${actorProfile.fullName || 'Rescuer'}: ${note}`
      : `Status changed to ${label} by ${actorProfile.fullName || 'Rescuer'}.`;

    await createEmergencyMessage({
      messageId: msgId,
      emergencyId: emergency.emergencyId,
      senderId: actorProfile.uid,
      senderName: actorProfile.fullName || 'Rescuer',
      senderRole: actorProfile.role || 'rescuer',
      recipientRole: 'all',
      messageType: 'status',
      payload: body,
      latitude: Number(emergency.latitude || 0),
      longitude: Number(emergency.longitude || 0),
      hopCount: 0,
      maximumHops: 5,
      acknowledgementStatus: 'delivered',
      integrityHash: '',
      expiryTimestamp: Date.now() + 86400000,
    });

    if (emergency.victimUid && emergency.victimUid !== actorProfile.uid) {
      try {
        await createNotificationDoc({
          recipientUid: emergency.victimUid,
          emergencyId: emergency.emergencyId,
          title: `SOS Update: ${label}`,
          body,
          severity: nextStatus === 'resolved' || nextStatus === 'victim_assisted' ? 'success' : 'info',
        });
      } catch {
        // Non-fatal: status update and log already saved
      }
    }
    return msgId;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, emPath);
  }
}

export async function assignVolunteerToEmergency(emergency, volunteer, rescuerProfile, instruction = '') {
  const volunteerUid = volunteer.uid || volunteer.id;
  const volName = volunteer.displayName || volunteer.fullName || 'Volunteer';
  const note =
    String(instruction || '').trim() ||
    `Assigned volunteer ${volName} to support ${emergency.emergencyType} SOS (${emergency.emergencyId}).`;

  await createEmergencyMessage({
    messageId: generateId('msg'),
    emergencyId: emergency.emergencyId,
    senderId: rescuerProfile.uid,
    senderName: rescuerProfile.fullName || 'Rescuer',
    senderRole: rescuerProfile.role || 'rescuer',
    recipientRole: 'volunteer',
    messageType: 'status',
    payload: `Volunteer coordination — ${volName}: ${note}`,
    latitude: Number(emergency.latitude || 0),
    longitude: Number(emergency.longitude || 0),
    hopCount: 0,
    maximumHops: 5,
    acknowledgementStatus: 'delivered',
    integrityHash: '',
    expiryTimestamp: Date.now() + 86400000,
  });

  await createNotificationDoc({
    recipientUid: volunteerUid,
    emergencyId: emergency.emergencyId,
    title: `Assigned: ${emergency.emergencyType} SOS`,
    body: `${rescuerProfile.fullName || 'Rescuer'} assigned you to ${emergency.emergencyId}. ${note}`,
    severity: 'warning',
  });
}

export async function acceptEmergencyAsRescuer(emergency, rescuerProfile, note = '') {
  const assignmentId = generateId('asgn');
  const emPath = `emergencies/${emergency.emergencyId}`;
  try {
    await updateDoc(doc(db, 'emergencies', emergency.emergencyId), {
      status: 'rescuer_assigned',
      assignedRescuerUid: rescuerProfile.uid,
      assignedRescuerName: String(rescuerProfile.fullName || 'Rescuer').slice(0, 120),
      updatedAt: serverTimestamp(),
    });

    await setDoc(doc(db, 'emergency_assignments', assignmentId), {
      assignmentId,
      emergencyId: emergency.emergencyId,
      rescuerUid: rescuerProfile.uid,
      victimUid: emergency.victimUid,
      status: 'accepted',
      note: String(note || 'Rescuer accepted emergency request.').slice(0, 400),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const notifId = generateId('ntf');
    await setDoc(doc(db, 'notifications', notifId), {
      notificationId: notifId,
      recipientUid: emergency.victimUid,
      emergencyId: emergency.emergencyId,
      title: 'Rescuer Assigned',
      body: `${rescuerProfile.fullName} has accepted your ${emergency.emergencyType} SOS request.`,
      severity: 'success',
      read: false,
      createdAt: serverTimestamp(),
    });
    return assignmentId;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, emPath);
  }
}

export async function createEmergencyMessage(msg) {
  const path = `emergencies/${msg.emergencyId}/messages/${msg.messageId}`;
  try {
    const ref = doc(db, 'emergencies', msg.emergencyId, 'messages', msg.messageId);
    try {
      const existing = await getDoc(ref);
      if (existing.exists()) {
        return { id: existing.id, ...existing.data(), duplicatePrevented: true };
      }
    } catch {
      // Proceed to create if read of non-existent document is blocked
    }
    const payload = {
      messageId: msg.messageId,
      emergencyId: msg.emergencyId,
      senderId: msg.senderId,
      senderName: String(msg.senderName || 'User').slice(0, 120),
      senderRole: msg.senderRole || 'victim',
      recipientRole: msg.recipientRole || 'all',
      messageType: msg.messageType || 'text',
      payload: String(msg.payload).slice(0, 1000),
      latitude: Number(msg.latitude || 0),
      longitude: Number(msg.longitude || 0),
      locationStatus: ['available', 'unavailable', 'pending'].includes(msg.locationStatus)
        ? msg.locationStatus
        : Number(msg.latitude || 0) === 0 && Number(msg.longitude || 0) === 0
          ? 'unavailable'
          : 'available',
      hopCount: Number(msg.hopCount || 0),
      maximumHops: Number(msg.maximumHops || 5),
      acknowledgementStatus: msg.acknowledgementStatus || 'delivered',
      integrityHash: String(msg.integrityHash || '').slice(0, 128),
      expiryTimestamp: Number(msg.expiryTimestamp || Date.now() + 86400000),
      createdAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeEmergencyMessages(emergencyId, onData, onError) {
  const path = `emergencies/${emergencyId}/messages`;
  const q = query(
    collection(db, 'emergencies', emergencyId, 'messages'),
    orderBy('createdAt', 'asc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function listEmergencyMessagesOnce(emergencyId, maxCount = 50) {
  const path = `emergencies/${emergencyId}/messages`;
  try {
    const q = query(
      collection(db, 'emergencies', emergencyId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(maxCount)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createNotificationDoc(notif) {
  const notificationId = notif.notificationId || generateId('ntf');
  const path = `notifications/${notificationId}`;
  try {
    await setDoc(doc(db, 'notifications', notificationId), {
      notificationId,
      recipientUid: notif.recipientUid,
      emergencyId: String(notif.emergencyId || '').slice(0, 128),
      title: String(notif.title || 'ResQNet Update').slice(0, 140),
      body: String(notif.body || '').slice(0, 500),
      severity: ['info', 'warning', 'critical', 'success'].includes(notif.severity)
        ? notif.severity
        : 'info',
      read: false,
      createdAt: serverTimestamp(),
    });
    return notificationId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function acknowledgeMessage(emergencyId, messageId) {
  const path = `emergencies/${emergencyId}/messages/${messageId}`;
  try {
    await updateDoc(doc(db, 'emergencies', emergencyId, 'messages', messageId), {
      acknowledgementStatus: 'acknowledged',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function registerCompanionDevice(device) {
  const path = `device_registrations/${device.deviceId}`;
  try {
    await setDoc(doc(db, 'device_registrations', device.deviceId), {
      deviceId: device.deviceId,
      ownerUid: device.ownerUid,
      deviceName: String(device.deviceName || 'ResQNet Web Client').slice(0, 100),
      platform: device.platform || 'web_client',
      role: device.role || 'victim',
      bleCapable: Boolean(device.bleCapable),
      relayEligible: Boolean(device.relayEligible),
      lastSeenAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listUserNotifications(uid) {
  const path = 'notifications';
  try {
    const q = query(
      collection(db, 'notifications'),
      where('recipientUid', '==', uid),
      limit(30)
    );
    const snap = await getDocs(q);
    return sortByCreatedDesc(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listAllUsersAdmin() {
  const path = 'users';
  try {
    const q = query(collection(db, 'users'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listAllRescuers() {
  const path = 'rescuers';
  try {
    const q = query(collection(db, 'rescuers'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listAllVolunteers() {
  const path = 'volunteers';
  try {
    const q = query(collection(db, 'volunteers'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function adminUpdateUserRoleAndApproval(targetUid, updates) {
  const path = `users/${targetUid}`;
  if (auth.currentUser?.uid && targetUid === auth.currentUser.uid) {
    if (updates.active === false) {
      throw new Error('Administrators cannot deactivate their own account.');
    }
    if (updates.role && updates.role !== 'admin') {
      throw new Error('Administrators cannot modify their own role.');
    }
  }
  try {
    const payload = {
      updatedAt: serverTimestamp(),
    };
    if (updates.role) payload.role = updates.role;
    if (updates.approvalStatus) payload.approvalStatus = updates.approvalStatus;
    if (typeof updates.active === 'boolean') payload.active = updates.active;

    await updateDoc(doc(db, 'users', targetUid), payload);
    await setDoc(
      doc(db, 'users_public', targetUid),
      {
        uid: targetUid,
        ...(updates.displayName ? { displayName: String(updates.displayName).slice(0, 120) } : {}),
        ...(updates.role ? { role: updates.role } : {}),
        ...(updates.approvalStatus ? { approvalStatus: updates.approvalStatus } : {}),
        ...(typeof updates.active === 'boolean' ? { active: updates.active } : {}),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    if (updates.role === 'admin') {
      await setDoc(
        doc(db, 'admins', targetUid),
        {
          uid: targetUid,
          grantedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else if (updates.role && updates.role !== 'admin') {
      try {
        await deleteDoc(doc(db, 'admins', targetUid));
      } catch {
        // Ignore if doc did not exist
      }
    }

    if (updates.role === 'rescuer' || updates.syncRescuerDoc) {
      await setDoc(
        doc(db, 'rescuers', targetUid),
        {
          uid: targetUid,
          displayName: String(updates.displayName || 'Rescuer').slice(0, 120),
          approvalStatus: updates.approvalStatus || 'pending',
          availability: updates.approvalStatus === 'approved' ? 'available' : 'offline',
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else if (updates.role === 'volunteer') {
      await setDoc(
        doc(db, 'volunteers', targetUid),
        {
          uid: targetUid,
          displayName: String(updates.displayName || 'Volunteer').slice(0, 120),
          region: 'Local Sector',
          availability: 'available',
          relayEnabled: true,
          relayedCount: 0,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
