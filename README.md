# ResQNet — Disaster-Resilient Emergency Communication System

ResQNet is a hybrid online/offline emergency communication system designed for floods, earthquakes, landslides, and other disasters where cellular networks and internet connectivity become unavailable.

## Architecture

- **Frontend (Root HTML pages + `src/css/` + `src/js/` + Vite):** Vanilla HTML5, CSS3, and modular ES JavaScript with hash-based SPA routing and standalone multi-page builds.
  - 14 HTML pages: `index.html`, `splash.html`, `welcome.html`, `role-selection.html`, `login.html`, `register.html`, `home.html`, `victim-dashboard.html`, `rescuer-dashboard.html`, `volunteer-dashboard.html`, `admin-dashboard.html`, `messages.html`, `profile.html`, `emergency-details.html`.
  - 13 CSS stylesheets in `src/css/`.
  - 23 modular JS files in `src/js/`.
- **Database & Auth (`firebase-blueprint.json`, `firestore.rules`, `firestore.indexes.json`):** Firebase Authentication and Cloud Firestore with strict role-based security rules and PII isolation.
- **Backend (`backend/`):** Python Flask REST API with Firebase ID token verification, server-side role checks, request validation, pytest suite, and Cloud Run `Dockerfile`.
- **Android Companion (`android/`):** Java + XML Android project with BLE GATT server/client, scanner, advertiser, Room offline database (5 entities), and multi-hop store-and-forward relay handler.

## Authentication Setup

1. **Google Sign-In** works out of the box once Firebase is provisioned.
2. **Email/Password Sign-In:** To enable email/password login and registration in your live Firebase project, open the Firebase Console → **Authentication → Sign-in method → Email/Password → Enable**.

## Running & Building

### Frontend
```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # outputs multi-page dist/
```

### Flask Backend
```bash
cd backend
pip install -r requirements.txt
pytest tests/test_api.py
gunicorn --bind 0.0.0.0:8080 app:app
```
Configure `FIREBASE_PROJECT_ID`, `FIRESTORE_DATABASE_ID`, `ALLOWED_ORIGINS`, `RESQNET_ADMIN_EMAIL`, and `GOOGLE_APPLICATION_CREDENTIALS` via environment variables.

### Android BLE Companion
Open `android/` in Android Studio (JDK 17, compileSdk 34, minSdk 26) and build a signed APK for real-device BLE testing.

## Physical 3-Device BLE Multi-Hop Testing Checklist

1. Install the ResQNet APK on **Device A (Victim)**, **Device B (Volunteer Relay)**, and **Device C (Rescuer)**.
2. Disable Wi-Fi and mobile data on all three devices. Place Device A and Device C out of direct Bluetooth range while Device B sits between them.
3. Grant `BLUETOOTH_SCAN`, `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT`, and `ACCESS_FINE_LOCATION` permissions.
4. Generate an SOS alert on Device A and verify:
   - Device B receives, validates SHA-256 `integrity_hash`, stores in Room DB, suppresses duplicates, increments `hop_count`, and forwards to Device C.
   - Device C displays the SOS and emits an acknowledgement packet.
5. Re-enable internet on Device C (or A) and confirm pending Room/IndexedDB records sync to Firestore without duplicate documents.
