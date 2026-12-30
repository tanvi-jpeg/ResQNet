from firebase_admin import firestore
from services.firebase_service import get_db


def save_message(uid: str, profile: dict, payload: dict) -> dict:
    db = get_db()
    em_id = payload["emergencyId"]
    msg_id = payload["messageId"]
    ref = db.collection("emergencies").document(em_id).collection("messages").document(msg_id)
    snap = ref.get()
    if snap.exists:
        return {**snap.to_dict(), "duplicatePrevented": True}

    doc_data = {
        "messageId": msg_id,
        "emergencyId": em_id,
        "senderId": uid,
        "senderName": str(profile.get("fullName", "ResQNet User"))[:120],
        "senderRole": profile.get("role", "victim"),
        "recipientRole": payload.get("recipientRole", "all"),
        "messageType": payload.get("messageType", "text"),
        "payload": str(payload["payload"]).strip()[:1000],
        "latitude": float(payload.get("latitude", 0)),
        "longitude": float(payload.get("longitude", 0)),
        "hopCount": int(payload.get("hopCount", 0)),
        "maximumHops": int(payload.get("maximumHops", 5)),
        "acknowledgementStatus": payload.get("acknowledgementStatus", "delivered"),
        "integrityHash": str(payload.get("integrityHash", ""))[:128],
        "expiryTimestamp": int(payload.get("expiryTimestamp", 0)),
        "createdAt": firestore.SERVER_TIMESTAMP,
    }
    ref.set(doc_data)
    return {**doc_data, "createdAt": None}
