import time
from firebase_admin import firestore
from services.firebase_service import get_db


def create_notification(recipient_uid: str, emergency_id: str, title: str, body: str, severity="info"):
    db = get_db()
    notif_id = f"ntf_{int(time.time() * 1000)}"
    db.collection("notifications").document(notif_id).set({
        "notificationId": notif_id,
        "recipientUid": recipient_uid,
        "emergencyId": emergency_id,
        "title": title[:140],
        "body": body[:500],
        "severity": severity,
        "read": False,
        "createdAt": firestore.SERVER_TIMESTAMP,
    })
    return notif_id
