from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from middleware.authorization import is_admin_profile
from services.firebase_service import get_db
from services.message_service import save_message
from utils.validators import is_valid_id, validate_message_payload
from utils.response import ok, error

message_bp = Blueprint("messages", __name__)


def _can_access_thread(em_data: dict) -> bool:
    profile = g.user_profile or {}
    if is_admin_profile():
        return True
    if em_data.get("victimUid") == g.uid:
        return True
    if profile.get("role") == "volunteer" and profile.get("active") is not False:
        return True
    if (
        (profile.get("role") == "rescuer" or profile.get("requestedRole") == "rescuer")
        and profile.get("approvalStatus") != "rejected"
        and profile.get("active") is not False
    ):
        return True
    return False


@message_bp.post("")
@require_auth
def send_message():
    body = request.get_json(silent=True) or {}
    if not is_valid_id(str(body.get("messageId", ""))):
        return error("Valid messageId is required.", 400)
    errs = validate_message_payload(body)
    if errs:
        return error("Validation failed.", 400, errs)

    db = get_db()
    em_snap = db.collection("emergencies").document(body["emergencyId"]).get()
    if not em_snap.exists:
        return error("Emergency not found.", 404)
    if not _can_access_thread(em_snap.to_dict()):
        return error("Insufficient permissions to message this emergency thread.", 403)

    record = save_message(g.uid, g.user_profile or {}, body)
    return ok(record, "Message stored.", 201)


@message_bp.get("/<emergency_id>")
@require_auth
def get_messages(emergency_id):
    if not is_valid_id(emergency_id):
        return error("Invalid emergencyId.", 400)
    db = get_db()
    em_snap = db.collection("emergencies").document(emergency_id).get()
    if not em_snap.exists:
        return error("Emergency not found.", 404)
    if not _can_access_thread(em_snap.to_dict()):
        return error("Insufficient permissions to view messages for this emergency.", 403)
    docs = (
        db.collection("emergencies")
        .document(emergency_id)
        .collection("messages")
        .order_by("createdAt", direction=firestore.Query.ASCENDING)
        .limit(50)
        .stream()
    )
    return ok([d.to_dict() for d in docs])


@message_bp.patch("/<emergency_id>/<message_id>/ack")
@require_auth
def acknowledge_message(emergency_id, message_id):
    if not is_valid_id(emergency_id) or not is_valid_id(message_id):
        return error("Invalid emergencyId or messageId.", 400)
    db = get_db()
    em_snap = db.collection("emergencies").document(emergency_id).get()
    if not em_snap.exists:
        return error("Emergency not found.", 404)
    if not _can_access_thread(em_snap.to_dict()):
        return error("Insufficient permissions to acknowledge this message.", 403)

    msg_ref = db.collection("emergencies").document(emergency_id).collection("messages").document(message_id)
    if not msg_ref.get().exists:
        return error("Message not found.", 404)
    msg_ref.update({"acknowledgementStatus": "acknowledged"})
    return ok({"emergencyId": emergency_id, "messageId": message_id, "acknowledgementStatus": "acknowledged"})
