# 🆘 ResQNet – Disaster-Resilient Emergency Communication System

**When communication fails, ResQNet keeps help within reach.**

ResQNet is a hybrid online and offline emergency communication system designed to support people during natural disasters and emergency situations such as floods, earthquakes, landslides, fires and medical emergencies.

The system combines real-time SOS reporting, GPS-based location sharing, role-based emergency coordination and Bluetooth Low Energy (BLE) communication to help victims connect with rescuers even when conventional network infrastructure is unavailable.

The platform uses a web-based emergency management system alongside a native Android BLE companion application to support nearby device communication and multi-hop message forwarding.

---

## 🌍 Problem Statement

During natural disasters, cellular networks and internet connectivity can become unavailable due to infrastructure damage, network congestion or power failures.

Traditional emergency communication methods depend heavily on network availability, making it difficult for victims to communicate their location and request immediate assistance.

ResQNet addresses this challenge through a hybrid communication approach that supports both internet-based communication and offline message transmission using Bluetooth Low Energy.

## 💡 Our Solution

ResQNet provides a centralized emergency communication platform connecting victims, volunteers, rescuers and administrators.

Its hybrid communication architecture allows emergency requests to be transmitted through the internet when connectivity is available or stored and relayed through nearby Bluetooth-enabled devices when network connectivity is unavailable.

### Key Objectives

- Enable victims to send emergency SOS alerts quickly.
- Share geographical location information with emergency responders.
- Support offline emergency communication through BLE.
- Implement multi-hop store-and-forward message relay.
- Provide role-based dashboards for emergency coordination.
- Maintain emergency messages locally until connectivity is restored.
- Improve communication and coordination between victims and rescue teams.

---

## 🚀 Key Features

### 1. Emergency SOS System
- Quick SOS alert generation.
- Emergency category and severity selection.
- Victim details and emergency description.
- GPS-based latitude and longitude collection.
- Emergency request tracking and status updates.

### 2. Hybrid Online and Offline Communication
- Online communication through the Flask API and Firebase.
- Local emergency message storage when internet connectivity is unavailable.
- BLE-based nearby device discovery and communication through the Android companion.
- Store-and-forward message handling.
- Automatic synchronization of eligible offline records when connectivity becomes available.

### 3. Bluetooth Low Energy (BLE) Multi-Hop Relay

ResQNet incorporates a BLE-based communication mechanism that allows nearby Android devices to participate in emergency message forwarding.

The relay mechanism includes:

- BLE device discovery using scanning.
- BLE advertising for nearby device identification.
- GATT-based communication.
- Message fragmentation and reassembly.
- SHA-256 message integrity verification.
- Duplicate message suppression.
- Hop-count tracking and maximum hop enforcement.
- Message expiration using Time-To-Live (TTL).
- Local relay queue management.
- Acknowledgement handling.

**Example communication flow:**

Victim Device → Volunteer Relay Device → Rescuer Device

When a device receives an eligible emergency packet, it validates the packet, checks for duplicates, stores the message and queues it for forwarding when another relay connection is available.

### 4. Role-Based Dashboards

ResQNet provides four different user roles:

| Role | Responsibilities |
|---|---|
| Victim | Generate SOS alerts, share location and communicate with responders. |
| Volunteer | Support emergency coordination and nearby BLE message relay. |
| Rescuer | View emergency requests, respond to incidents and update rescue status. |
| Administrator | Manage users, monitor emergency activities and coordinate operations. |

### 5. Firebase Authentication and Security
- Email and password authentication.
- Google Sign-In integration.
- Role-based access control.
- Firebase ID token verification.
- Firestore security rules.
- Server-side authorization.
- Protected user information.

### 6. Offline Data Management
- IndexedDB-based browser-side local persistence.
- Room database integration in the Android companion.
- Local emergency message queues.
- Duplicate message tracking.
- Pending message synchronization.

---

## 🏗️ System Architecture

ResQNet follows a modular architecture consisting of a web frontend, backend API, Firebase services and a native Android BLE communication layer.

```text
                  RESQNET SYSTEM
                         |
          +--------------+--------------+
          |                             |
     Web Application              Android App
          |                             |
     HTML / CSS / JS              Java / XML
          |                             |
     Vite + SPA Routing           BLE Communication
          |                             |
          +--------------+--------------+
                         |
                Communication Layer
                         |
          +--------------+--------------+
          |                             |
     Internet Available          Internet Unavailable
          |                             |
      Flask REST API             Bluetooth Low Energy
          |                             |
     Firebase Auth               Nearby Device Discovery
          |                             |
     Cloud Firestore             Multi-Hop Relay
          |                             |
     Emergency Data              Room Local Database
          |                             |
          +--------------+--------------+
                         |
                Emergency Coordination
                         |
          Victims / Volunteers / Rescuers
                         |
                   Administrator
```

### Communication Workflow

**Online Mode**

1. A victim generates an SOS request.
2. The application collects emergency details and available location information.
3. The request is transmitted to the Flask backend.
4. Firebase authentication and authorization are used to validate access.
5. Emergency information is stored in Cloud Firestore.
6. Authorized rescuers can access and manage emergency requests.

**Offline Mode**

1. A victim generates an SOS request without internet connectivity.
2. The emergency information is retained locally.
3. The Android BLE companion supports nearby device discovery.
4. The emergency packet is transferred to a compatible nearby device.
5. The receiving device validates the message using its integrity hash.
6. Duplicate messages are rejected and eligible messages are stored in the local relay queue.
7. The packet can be forwarded through additional relay devices within the configured hop limit.
8. When connectivity becomes available, pending records can be synchronized with the backend.

---

## 🛠️ Technology Stack

| Component | Technologies |
|---|---|
| Frontend | HTML5, CSS3, JavaScript |
| Frontend Build Tool | Vite |
| Application Architecture | Hash-Based SPA Routing |
| Backend | Python, Flask |
| Authentication | Firebase Authentication |
| Database | Firebase Cloud Firestore |
| Offline Web Storage | IndexedDB |
| Android Application | Java, XML |
| Android Local Database | Room |
| Wireless Communication | Bluetooth Low Energy (BLE) |
| BLE Communication | GATT Server and Client |
| Message Integrity | SHA-256 |
| Backend Server | Gunicorn |
| Backend Deployment | Docker, Google Cloud Run |
| Version Control | Git and GitHub |

---

## 📂 Project Structure

```text
ResQNet/
│
├── index.html
├── splash.html
├── welcome.html
├── role-selection.html
├── login.html
├── register.html
├── home.html
├── victim-dashboard.html
├── rescuer-dashboard.html
├── volunteer-dashboard.html
├── admin-dashboard.html
├── messages.html
├── profile.html
├── emergency-details.html
│
├── src/
│   ├── css/
│   │   ├── stylesheets
│   │   └── dashboard styles
│   │
│   └── js/
│       ├── authentication modules
│       ├── firebase-config.js
│       ├── ble-service.js
│       ├── ble-message-queue.js
│       ├── offline-storage.js
│       ├── SOS modules
│       ├── dashboard modules
│       └── routing and utilities
│
├── backend/
│   ├── app.py
│   ├── config.py
│   ├── requirements.txt
│   ├── Dockerfile
│   │
│   ├── middleware/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   └── tests/
│
├── android/
│   ├── app/
│   │   └── src/main/
│   │       ├── java/com/resqnet/companion/
│   │       │   ├── MainActivity.java
│   │       │   └── ble/
│   │       │       ├── BLEMessageService.java
│   │       │       ├── BLEManager.java
│   │       │       ├── BLEProtocol.java
│   │       │       ├── BLEAdvertiser.java
│   │       │       └── BLEScanner.java
│   │       │
│   │       ├── res/
│   │       └── AndroidManifest.xml
│   │
│   └── settings.gradle
│
├── firestore.rules
├── firestore.indexes.json
├── firebase-blueprint.json
├── .env.example
├── package.json
└── README.md
```

---

## ⚙️ Installation and Setup

### Prerequisites

Install the following tools before running the project:

- Node.js and npm
- Python 3.11 or later
- Android Studio
- JDK 17
- Git
- Firebase project
- Android devices supporting Bluetooth Low Energy (for physical BLE testing)

### 1. Clone the Repository

```bash
git clone https://github.com/tanvi-jpeg/ResQNet.git

cd ResQNet
```

### 2. Frontend Setup

Install the required dependencies:

```bash
npm install
```

Create a `.env` file in the project root using `.env.example` as a reference.

Configure the Firebase web application credentials:

```env
VITE_FIREBASE_API_KEY=your_api_key
VITE_FIREBASE_AUTH_DOMAIN=your_auth_domain
VITE_FIREBASE_PROJECT_ID=your_project_id
VITE_FIREBASE_APP_ID=your_app_id
VITE_FIREBASE_FIRESTORE_DATABASE_ID=(default)

VITE_API_BASE_URL=your_backend_api_url
```

Use the actual Firebase configuration from your Firebase project.

Start the development server:

```bash
npm run dev
```

Open the application at:

```text
http://localhost:3000
```

To generate a production build:

```bash
npm run build
```

The production files will be generated inside the `dist/` directory.

### 3. Firebase Configuration

1. Create or select a Firebase project.
2. Register the web application.
3. Configure Firebase Authentication.
4. Enable the required sign-in providers, including Email/Password and Google.
5. Configure Cloud Firestore.
6. Apply the project's Firestore security rules and indexes.
7. Configure the Firebase credentials in the frontend environment.
8. Configure Firebase Admin credentials for the backend.

Never commit private service-account credentials or production secrets to GitHub.

### 4. Backend Setup

Navigate to the backend directory:

```bash
cd backend
```

Create a Python virtual environment:

```bash
python -m venv venv
```

Activate the environment on Windows:

```bash
venv\Scripts\activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Configure the backend environment variables:

```env
FIREBASE_PROJECT_ID=your_project_id
FIRESTORE_DATABASE_ID=(default)
GOOGLE_APPLICATION_CREDENTIALS=path_to_service_account.json
ALLOWED_ORIGINS=http://localhost:3000
RESQNET_ADMIN_EMAIL=your_admin_email
PORT=8080
```

Start the Flask backend:

```bash
gunicorn --bind 0.0.0.0:8080 app:app
```

For local development, you can also run:

```bash
python app.py
```

The health-check endpoint is:

```text
http://localhost:8080/api/health
```

### 5. Android BLE Companion Setup

1. Open Android Studio.
2. Select **Open Project**.
3. Navigate to the `android/` directory.
4. Allow Gradle synchronization to complete.
5. Connect a compatible Android device.
6. Grant the required Bluetooth and notification permissions.
7. Enable Bluetooth.
8. Build and install the Android application.
9. Start the BLE relay service using the application interface.

The Android application uses Java 17, compile SDK 34 and minimum SDK 26.

---

## 📡 BLE Multi-Hop Message Relay Algorithm

ResQNet implements a store-and-forward approach for handling emergency packets across nearby Bluetooth-enabled devices.

### Algorithm Workflow

```text
        Generate SOS Message
                 |
                 v
        Create BLE Packet
                 |
                 v
       Calculate SHA-256 Hash
                 |
                 v
        Discover Nearby Nodes
                 |
                 v
         Receive BLE Packet
                 |
                 v
       Verify Message Integrity
                 |
           +-----+-----+
           |           |
         Valid       Invalid
           |           |
           v           v
     Check Duplicate   Reject
           |
      +----+----+
      |         |
    New       Seen
      |         |
      v         v
   Store     Reject
      |
      v
  Check TTL and Hop Limit
      |
      v
  Queue for Forwarding
      |
      v
  Forward to Next Device
      |
      v
  Repeat Until Destination
      |
      v
  Synchronize When Online
```

### Important Algorithm Parameters

| Parameter | Description |
|---|---|
| SHA-256 | Verifies message integrity. |
| TTL | Prevents forwarding expired messages. |
| Maximum Hop Count | Limits the number of relay hops. |
| Duplicate Suppression | Prevents repeated processing of the same message ID. |
| Store-and-Forward | Retains messages until forwarding is possible. |
| Acknowledgement | Tracks message acknowledgement and delivery status. |

The default relay configuration uses a maximum of five hops and a message lifetime of 24 hours.

---

## 🧪 Testing and Validation

ResQNet includes components for testing authentication, backend operations, offline message storage and BLE communication.

### Backend Testing

Run the backend test suite:

```bash
cd backend

pytest
```

### BLE Physical Device Testing

A practical three-device test arrangement is:

| Device | Role |
|---|---|
| Device A | Victim |
| Device B | Volunteer Relay |
| Device C | Rescuer |

Testing procedure:

1. Install the Android companion application on all three devices.
2. Enable Bluetooth and grant the required permissions.
3. Disable Wi-Fi and mobile data.
4. Place Device A and Device C outside each other's direct Bluetooth range, with Device B between them.
5. Generate an SOS packet on Device A.
6. Verify packet reception, integrity validation, duplicate suppression and local storage on Device B.
7. Verify forwarding and message reception on Device C.
8. Check acknowledgement handling.
9. Restore internet connectivity and verify synchronization of pending records.

**Note:** A successful application build or simulated relay does not independently establish successful physical multi-hop delivery. Complete end-to-end testing should be performed on compatible physical devices.

---

## 🔐 Security Considerations

ResQNet incorporates multiple security mechanisms:

- Firebase Authentication for user identity verification.
- Firebase ID token verification at the backend.
- Role-based authorization.
- Firestore security rules.
- Input validation and API rate limiting.
- Restricted Cross-Origin Resource Sharing (CORS).
- SHA-256 message integrity verification.
- Duplicate message suppression.
- Expiry and hop-limit enforcement.

SHA-256 integrity verification detects changes to packet fields covered by the hash. It is not a replacement for encryption or cryptographic authentication.

---

## 🔮 Future Enhancements

Potential improvements to ResQNet include:

- End-to-end encryption for emergency messages.
- More extensive BLE interoperability and device testing.
- Improved automatic relay discovery and acknowledgement handling.
- Battery-efficient background communication.
- Voice and multimedia emergency messaging.
- Advanced rescue route planning.
- Integration with government emergency response systems.
- AI-assisted emergency prioritization.
- Improved location tracking and synchronization.

---

## 🌟 Expected Impact

ResQNet aims to reduce communication gaps during disasters by providing an alternative way to transmit emergency information.

By combining internet-based services with nearby Bluetooth communication, the system provides a foundation for more resilient emergency coordination.

Its modular architecture also provides opportunities for future integration with disaster management authorities, volunteer networks and emergency response organizations.

---

## 👩‍💻 Contributors

**Project: ResQNet – Disaster-Resilient Emergency Communication System**

Developed as an academic engineering project.

---

## 📜 License

This project is intended for academic and educational purposes. A formal open-source license should be added to the repository before external redistribution.

---

## ⚠️ Disclaimer

ResQNet is an academic prototype and should not be considered a replacement for official emergency services.

Its communication capabilities depend on device compatibility, Bluetooth availability, permissions, connectivity, backend configuration and successful physical testing.

Always contact official emergency services whenever possible.

---

**Built with ❤️ to make emergency communication more accessible and resilient.**
