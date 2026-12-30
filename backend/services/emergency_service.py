from firebase_admin import firestore
from services.firebase_service import get_db


def create_emergency(uid: str, profile: dict, payload: dict) -> dict:
    db = get_db()
    em_id = payload["emergencyId"]
    ref = db.collection("emergencies").document(em_id)
    snap = ref.get()
    if snap.exists:
        return {**snap.to_dict(), "duplicatePrevented": True}

    doc_data = {
        "emergencyId": em_id,
        "victimUid": uid,
        "victimName": str(profile.get("fullName", "ResQNet User"))[:120],
        "emergencyType": payload["emergencyType"],
        "severity": payload["severity"],
        "peopleCount": int(payload.get("peopleCount", 1)),
        "description": str(payload.get("description", ""))[:1000],
        "latitude": float(payload["latitude"]),
        "longitude": float(payload["longitude"]),
        "address": str(payload.get("address", ""))[:240],
        "status": "sos_sent",
        "assignedRescuerUid": "",
        "assignedRescuerName": "",
        "hopCount": int(payload.get("hopCount", 0)),
        "maximumHops": int(payload.get("maximumHops", 5)),
        "sourceMode": payload.get("sourceMode", "online"),
        "integrityHash": str(payload.get("integrityHash", ""))[:128],
        "createdAt": firestore.SERVER_TIMESTAMP,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }
    ref.set(doc_data)
    return {**doc_data, "createdAt": None, "updatedAt": None}
