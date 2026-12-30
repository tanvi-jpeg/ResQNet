from firebase_admin import firestore
from services.firebase_service import get_db


def create_emergency(uid: str, profile: dict, payload: dict) -> dict:
    db = get_db()
    em_id = payload["emergencyId"]
    ref = db.collection("emergencies").document(em_id)
    snap = ref.get()
    if snap.exists:
        return {**snap.to_dict(), "duplicatePrevented": True}

    lat = float(payload["latitude"]) if payload.get("latitude") is not None else 0.0
    lng = float(payload["longitude"]) if payload.get("longitude") is not None else 0.0
    location_status = payload.get("locationStatus")
    if location_status not in {"available", "unavailable", "pending"}:
        location_status = "unavailable" if (lat == 0.0 and lng == 0.0) else "available"

    doc_data = {
        "emergencyId": em_id,
        "victimUid": uid,
        "victimName": str(profile.get("fullName", "ResQNet User"))[:120],
        "emergencyType": payload["emergencyType"],
        "severity": payload["severity"],
        "peopleCount": int(payload.get("peopleCount", 1)),
        "description": str(payload.get("description", ""))[:1000],
        "latitude": lat,
        "longitude": lng,
        "locationStatus": location_status,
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
