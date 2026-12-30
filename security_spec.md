# ResQNet Security Specification & Payload-First TDD

## 1. Data Invariants

1. **PII Isolation**: Private user documents (`/users/{uid}`) contain email, phone number, blood group, and emergency contacts. Only the owning user (`request.auth.uid == userId`) or a verified administrator may read them. Non-PII operational identity lives in `/users_public/{uid}`.
2. **No Self-Assigned Privilege**: Users creating their own `/users/{uid}` profile cannot set `role == 'admin'`, cannot set `role == 'rescuer'` as approved (`approvalStatus == 'approved'`), and cannot set `active == false` bypasses. Rescuer accounts enter as `role: 'victim'`, `requestedRole: 'rescuer'`, `approvalStatus: 'pending'` until an administrator promotes and approves them.
3. **Rescuer Operation Gate**: Accepting an emergency or updating rescue status requires the caller to be either an approved rescuer (`/users/{uid}.role == 'rescuer'` and `approvalStatus == 'approved'`) or an administrator.
4. **Immutable Ownership & Temporal Integrity**: `uid`, `victimUid`, `senderId`, and `createdAt` cannot be modified after creation. Client-created timestamps (`createdAt`, `updatedAt`, `lastSeenAt`) must equal `request.time`.
5. **Terminal State Locking**: Once an emergency reaches `resolved`, only an administrator can reopen or alter it.
6. **Volunteer Data Boundary**: Volunteers may inspect emergency coordinates/type/status for relay and coordination, and may append relay/text messages, but cannot read victim PII (`/users/{uid}`), approve rescuers, or modify emergency assignments.
7. **Strict Validation & ID Hardening**: All document IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), every string enforces `.size()`, and every write runs inside a standalone `isValid[Entity]` helper with strict `hasAll`/`hasOnly` keys on create and `affectedKeys().hasOnly(...)` on update.

## 2. The "Dirty Dozen" Attack Payloads (Expected: `PERMISSION_DENIED`)

1. **Self-Admin Escalation**: `POST /users/{attackerUid}` with `{ role: "admin", approvalStatus: "approved" }`.
2. **Self-Approved Rescuer**: `POST /users/{attackerUid}` with `{ role: "rescuer", requestedRole: "rescuer", approvalStatus: "approved" }`.
3. **Shadow Role Mutation**: `PATCH /users/{attackerUid}` attempting to update `role` or `approvalStatus` alongside `fullName`.
4. **Cross-User PII Read**: `GET /users/{victimUid}` executed by an unprivileged volunteer or unrelated victim.
5. **Unverified Admin Spoof**: Write to `/rescuers/{uid}` with `token.email == adminEmail` and `token.email_verified == false`.
6. **Emergency Identity Spoofing**: `POST /emergencies/{id}` with `victimUid != request.auth.uid`.
7. **Terminal State Reopen**: `PATCH /emergencies/{resolvedId}` by a victim or rescuer trying to change `status` from `"resolved"` to `"sos_sent"`.
8. **Shadow Ghost Field**: `POST /emergencies/{id}` including an extra undeclared field `{ isVerifiedByAdmin: true }`.
9. **ID Poisoning**: `POST /emergencies/{1500_char_invalid_id}` failing `isValidId()`.
10. **Value Poisoning**: `PATCH /emergencies/{id}` changing `description` to a 5,000-character string or changing `peopleCount` to a string.
11. **Fake Sender Message**: `POST /emergencies/{id}/messages/{msgId}` with `senderId != request.auth.uid`.
12. **Client Timestamp Forgery**: `POST /emergencies/{id}` with a forged past/future `createdAt` not equal to `request.time`.

## 3. Verification Note

Automated Firestore Emulator tests are provided in `firestore.rules.test.ts` and can be run locally with `npx firebase emulators:exec --only firestore "npx vitest run"`. In this container without the Java Firestore Emulator, rules are verified statically and with ESLint before deployment via `DeployRules`.
