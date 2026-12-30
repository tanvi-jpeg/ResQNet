/**
 * ResQNet — Firestore Security Rules Automated Test Suite (Dirty Dozen)
 *
 * Run locally with the Firebase Emulator Suite:
 *   npx firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
 *
 * Requires: @firebase/rules-unit-testing and vitest in devDependencies when running locally.
 */
import fs from 'fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';

const PROJECT_ID = 'resqnet-rules-test';
const ADMIN_EMAIL = 'tanvimm033@gmail.com';
let testEnv: Awaited<ReturnType<typeof initializeTestEnvironment>>;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync('firestore.rules', 'utf8'),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

function baseEmergency(victimUid: string, id = 'sos_1001') {
  return {
    emergencyId: id,
    victimUid,
    victimName: 'Alice Victim',
    emergencyType: 'Flood',
    severity: 'critical',
    peopleCount: 2,
    description: 'Water rising on ground floor.',
    latitude: 12.9716,
    longitude: 77.5946,
    address: 'Old Bridge Sector 4',
    status: 'sos_sent',
    assignedRescuerUid: '',
    assignedRescuerName: '',
    hopCount: 0,
    maximumHops: 5,
    sourceMode: 'online',
    integrityHash: 'abc123hash',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function baseUser(uid: string, overrides: Record<string, unknown> = {}) {
  return {
    uid,
    fullName: 'Test User',
    email: `${uid}@example.com`,
    phone: '',
    bloodGroup: '',
    emergencyContact: '',
    role: 'victim',
    requestedRole: 'victim',
    approvalStatus: 'approved',
    active: true,
    availability: 'available',
    locationText: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

describe('ResQNet Firestore Security Rules — Dirty Dozen', () => {
  it('1. blocks self-admin escalation on user creation', async () => {
    const db = testEnv.authenticatedContext('u1', { email: 'u1@example.com', email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'users', 'u1'), baseUser('u1', { role: 'admin', requestedRole: 'admin' })));
  });

  it('2. blocks self-approved rescuer registration', async () => {
    const db = testEnv.authenticatedContext('u2', { email: 'u2@example.com', email_verified: true }).firestore();
    await assertFails(
      setDoc(doc(db, 'users', 'u2'), baseUser('u2', { role: 'rescuer', requestedRole: 'rescuer', approvalStatus: 'approved' }))
    );
  });

  it('3. blocks shadow role mutation during profile update', async () => {
    const ctx = testEnv.authenticatedContext('u3', { email: 'u3@example.com', email_verified: true });
    await assertSucceeds(setDoc(doc(ctx.firestore(), 'users', 'u3'), baseUser('u3')));
    await assertFails(
      updateDoc(doc(ctx.firestore(), 'users', 'u3'), {
        fullName: 'Renamed',
        role: 'admin',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('4. blocks cross-user private PII read', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      await setDoc(doc(adminCtx.firestore(), 'users', 'victim_a'), baseUser('victim_a'));
    });
    const volDb = testEnv.authenticatedContext('vol_b', { email: 'vol@example.com', email_verified: true }).firestore();
    await assertFails(getDoc(doc(volDb, 'users', 'victim_a')));
  });

  it('5. blocks unverified admin email spoofing', async () => {
    const spoofDb = testEnv.authenticatedContext('spoof', { email: ADMIN_EMAIL, email_verified: false }).firestore();
    await assertFails(
      setDoc(doc(spoofDb, 'rescuers', 'spoof'), {
        uid: 'spoof',
        displayName: 'Spoofer',
        approvalStatus: 'approved',
        availability: 'available',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('6. blocks emergency victimUid spoofing', async () => {
    const db = testEnv.authenticatedContext('attacker', { email: 'a@example.com', email_verified: true }).firestore();
    await assertFails(setDoc(doc(db, 'emergencies', 'sos_1001'), baseEmergency('someone_else', 'sos_1001')));
  });

  it('7. blocks reopening a resolved emergency by non-admin', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      await setDoc(doc(adminCtx.firestore(), 'emergencies', 'sos_done'), {
        ...baseEmergency('victim_a', 'sos_done'),
        status: 'resolved',
      });
    });
    const vDb = testEnv.authenticatedContext('victim_a', { email: 'v@example.com', email_verified: true }).firestore();
    await assertFails(
      updateDoc(doc(vDb, 'emergencies', 'sos_done'), {
        status: 'sos_sent',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('8. blocks shadow ghost field on emergency creation', async () => {
    const db = testEnv.authenticatedContext('v1', { email: 'v1@example.com', email_verified: true }).firestore();
    await assertFails(
      setDoc(doc(db, 'emergencies', 'sos_ghost'), {
        ...baseEmergency('v1', 'sos_ghost'),
        isVerifiedByAdmin: true,
      })
    );
  });

  it('9. blocks poisoned emergency document IDs', async () => {
    const db = testEnv.authenticatedContext('v1', { email: 'v1@example.com', email_verified: true }).firestore();
    const badId = 'bad!id$'.repeat(4);
    await assertFails(setDoc(doc(db, 'emergencies', badId), baseEmergency('v1', badId)));
  });

  it('10. blocks oversized description value poisoning', async () => {
    const ctx = testEnv.authenticatedContext('v1', { email: 'v1@example.com', email_verified: true });
    await assertSucceeds(setDoc(doc(ctx.firestore(), 'emergencies', 'sos_val'), baseEmergency('v1', 'sos_val')));
    await assertFails(
      updateDoc(doc(ctx.firestore(), 'emergencies', 'sos_val'), {
        description: 'x'.repeat(2500),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('11. blocks fake senderId on emergency messages', async () => {
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      await setDoc(doc(adminCtx.firestore(), 'emergencies', 'sos_m'), baseEmergency('victim_a', 'sos_m'));
    });
    const db = testEnv.authenticatedContext('victim_a', { email: 'v@example.com', email_verified: true }).firestore();
    await assertFails(
      setDoc(doc(db, 'emergencies', 'sos_m', 'messages', 'msg_1'), {
        messageId: 'msg_1',
        emergencyId: 'sos_m',
        senderId: 'impersonated_uid',
        senderName: 'Fake',
        senderRole: 'rescuer',
        recipientRole: 'victim',
        messageType: 'text',
        payload: 'Hello',
        latitude: 0,
        longitude: 0,
        hopCount: 0,
        maximumHops: 5,
        acknowledgementStatus: 'delivered',
        integrityHash: 'h',
        expiryTimestamp: Date.now() + 60000,
        createdAt: serverTimestamp(),
      })
    );
  });

  it('12. blocks forged client timestamps on emergency creation', async () => {
    const db = testEnv.authenticatedContext('v1', { email: 'v1@example.com', email_verified: true }).firestore();
    await assertFails(
      setDoc(doc(db, 'emergencies', 'sos_time'), {
        ...baseEmergency('v1', 'sos_time'),
        createdAt: new Date('2020-01-01T00:00:00Z'),
      })
    );
  });
});
