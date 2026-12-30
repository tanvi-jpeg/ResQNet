# ResQNet External Deployment Guide (`resqnet-32ae0`)

This guide connects the existing ResQNet frontend, Flask backend, Firestore security rules, and indexes to your existing **`resqnet-32ae0`** Firebase project **without** modifying AI Studio's managed `firebase-applet-config.json` or rebuilding the UI.

## 1. Current Project IDs in This Repo
- **AI Studio Preview Frontend (default fallback):** `neural-component-1vg3r` (`ai-studio-ee74a815-957b-479b-8d3f-81330f6b5364`) via `firebase-applet-config.json`
- **External Production Frontend (when `VITE_FIREBASE_*` env vars are set):** `resqnet-32ae0` (`(default)`)
- **Flask Backend (`backend/config.py`):** `resqnet-32ae0` (`(default)`), overridable via `FIREBASE_PROJECT_ID` and `FIRESTORE_DATABASE_ID`
- **Firebase CLI (`.firebaserc`):** `resqnet-32ae0`
- **Android Companion (`android/`):** No Firebase config file bundled (`google-services.json` not present); uses BLE protocol only unless configured separately.

## 2. Configure the Frontend for `resqnet-32ae0`
In your exported/cloned repository (do not commit `.env.production` — it is already ignored by `.gitignore`):

1. Open **Firebase Console → `resqnet-32ae0` → Project Settings → Your apps → Web app**.
2. Create `.env.production` in the project root with your real Web App values:
   ```env
   VITE_FIREBASE_API_KEY=<your-resqnet-32ae0-api-key>
   VITE_FIREBASE_AUTH_DOMAIN=resqnet-32ae0.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=resqnet-32ae0
   VITE_FIREBASE_APP_ID=<your-resqnet-32ae0-app-id>
   VITE_FIREBASE_STORAGE_BUCKET=resqnet-32ae0.firebasestorage.app
   VITE_FIREBASE_MESSAGING_SENDER_ID=<your-messaging-sender-id>
   VITE_FIREBASE_FIRESTORE_DATABASE_ID=(default)
   VITE_API_BASE_URL=<your-cloud-run-backend-url>
   ```
   When `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID` are all set, `src/js/firebase-config.js` ignores `firebase-applet-config.json` completely and connects directly to `resqnet-32ae0`.
3. Build the production frontend:
   ```bash
   npm install
   npm run build
   ```
4. Confirm `dist/` contains no reference to `neural-component-1vg3r` (note: `firebase-applet-config.json` is still bundled as a fallback import unless you also replace it in your external copy with the `resqnet-32ae0` JSON config). To ensure zero references in the external copy, replace `firebase-applet-config.json` **in the exported repo only** with your `resqnet-32ae0` Web App config and `"firestoreDatabaseId": "(default)"`.

## 3. Review & Deploy Firestore Rules and Indexes (Non-Destructive)
Deploying rules and indexes does **not** delete or overwrite existing Firestore documents or Authentication accounts/UIDs.

1. In **Firebase Console → `resqnet-32ae0` → Authentication → Sign-in method**, confirm your existing sign-in providers (Email/Password and/or Google) are enabled.
2. Review `firestore.rules` before deploying:
   - `isBootstrappedAdmin()` currently grants admin access to verified email `tanvimm033@gmail.com`. If your existing admin account in `resqnet-32ae0` uses a different email, ensure its `users/{uid}` document already has `"role": "admin"` and `"active": true` (or update the bootstrapped email in `firestore.rules`).
   - Rescue Team accounts (`role == 'rescuer'` or un-rejected `requestedRole == 'rescuer'`) operate independently without waiting for admin approval, while rejected/deactivated accounts remain blocked.
3. Deploy rules and indexes to `resqnet-32ae0`:
   ```bash
   firebase login
   firebase deploy --only firestore:rules,firestore:indexes --project resqnet-32ae0
   ```
4. Confirm indexes finish building in **Firebase Console → Firestore Database → Indexes** (`emergencies`, `messages` collection group, `notifications`).

## 4. Deploy the Flask Backend to Cloud Run
From `backend/`:
```bash
gcloud run deploy resqnet-api \
  --source . \
  --project resqnet-32ae0 \
  --region asia-east1 \
  --allow-unauthenticated \
  --set-env-vars "FIREBASE_PROJECT_ID=resqnet-32ae0,FIRESTORE_DATABASE_ID=(default),ALLOWED_ORIGINS=https://resqnet-32ae0.web.app,RESQNET_ADMIN_EMAIL=<your-admin-email>"
```
Make sure the Cloud Run runtime service account has Firebase Authentication token verification and Firestore read/write access on `resqnet-32ae0`.

Verify the backend health endpoint returns `resqnet-32ae0`:
```bash
curl https://<your-cloud-run-url>/api/health
```
Expected JSON includes `"projectId": "resqnet-32ae0"` and `"databaseId": "(default)"`.

## 5. Deploy Frontend Hosting & Verify All Four Dashboards
```bash
firebase deploy --only hosting --project resqnet-32ae0
```
Before announcing production readiness, sign in and verify existing UIDs and role access for:
- **Victim:** SOS submission, message delivery, emergency history.
- **Rescuer:** Independent access to Rescuer Operations, incoming alerts, status updates, and victim messaging.
- **Volunteer:** Emergency requests, nearby alerts, and relay queue.
- **Administrator:** User management, role updates, active/deactivated account enforcement, and emergency monitoring.

Verify that both the frontend and backend read/write the same `resqnet-32ae0` Firestore `(default)` database by creating or updating a test record and confirming visibility in both interfaces and the Firebase Console.
