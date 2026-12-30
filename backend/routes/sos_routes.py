from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from middleware.authorization import require_roles, is_admin_profile
from services.firebase_service import get_db
from services.emergency_service import create_emergency
from services.message_service import save_message
from services.notification_service import create_notification
from utils.validators import is_valid_id, validate_sos_payload, VALID_STATUSES
from utils.response import ok, error
import time

sos_bp = Blueprint("sos", __name__)


def _can_access_emergency(em_data: dict) -> bool:
    profile = g.user_profile or {}
    if is_admin_profile():
        return True
    if em_data.get("victimUid") == g.uid:
        return True
    if profile.get("role") == "volunteer" and profile.get("active") is not False:
        return True
    if (
        profile.get("role") == "rescuer"
        and profile.get("approvalStatus") == "approved"
        and profile.get("active") is not False
    ):
        return True
    return False


@sos_bp.post("")
@require_auth
def create_sos():
    profile = g.user_profile or {}
    if profile.get("role") == "volunteer":
        return error("Volunteers are not permitted to create victim SOS requests.", 403)
    body = request.get_json(silent=True) or {}
    if not is_valid_id(str(body.get("emergencyId", ""))):
        return error("Valid emergencyId is required.", 400)
    errs = validate_sos_payload(body)
    if errs:
        return error("Validation failed.", 400, errs)
    record = create_emergency(g.uid, profile, body)
    return ok(record, "SOS request recorded.", 201)


@sos_bp.get("")
@require_auth
def list_sos():
    db = get_db()
    profile = g.user_profile or {}
    col = db.collection("emergencies")
    if is_admin_profile() or (profile.get("role") == "volunteer" and profile.get("active") is not False) or (
        profile.get("role") == "rescuer"
        and profile.get("approvalStatus") == "approved"
        and profile.get("active") is not False
    ):
        docs = col.order_by("createdAt", direction=firestore.Query.DESCENDING).limit(50).stream()
    else:
        docs = col.where("victimUid", "==", g.uid).limit(50).stream()
    return ok([d.to_dict() for d in docs])


@sos_bp.get("/<emergency_id>")
@require_auth
def get_sos(emergency_id):
    if not is_valid_id(emergency_id):
        return error("Invalid emergencyId.", 400)
    db = get_db()
    snap = db.collection("emergencies").document(emergency_id).get()
    if not snap.exists:
        return error("Emergency not found.", 404)
    data = snap.to_dict()
    if not _can_access_emergency(data):
        return error("Insufficient permissions to view this emergency.", 403)
    return ok(data)


@sos_bp.patch("/<emergency_id>/status")
@require_auth
@require_roles("rescuer", require_approved=True)
def update_status(emergency_id):
    if not is_valid_id(emergency_id):
        return error("Invalid emergencyId.", 400)
    body = request.get_json(silent=True) or {}
    next_status = body.get("status")
    note = str(body.get("note", "")).strip()[:400]
    if next_status not in VALID_STATUSES:
        return error("Invalid status value.", 400)

    db = get_db()
    ref = db.collection("emergencies").document(emergency_id)
    snap = ref.get()
    if not snap.exists:
        return error("Emergency not found.", 404)
    current = snap.to_dict()
    if current.get("status") == "resolved" and not is_admin_profile():
        return error("Resolved emergencies cannot be modified.", 409)

    profile = g.user_profile or {}
    update_fields = {"status": next_status, "updatedAt": firestore.SERVER_TIMESTAMP}
    if (
        next_status in {"rescuer_assigned", "acknowledged"}
        and not current.get("assignedRescuerUid")
        and profile.get("role") == "rescuer"
    ):
        update_fields["assignedRescuerUid"] = g.uid
        update_fields["assignedRescuerName"] = str(profile.get("fullName", "Rescuer"))[:120]

    ref.update(update_fields)

    actor_name = str(profile.get("fullName", "Rescuer"))[:120]
    log_body = (
        f"Status changed to {next_status} by {actor_name}: {note}"
        if note
        else f"Status changed to {next_status} by {actor_name}."
    )
    save_message(g.uid, profile, {
        "messageId": f"msg_stat_{int(time.time() * 1000)}",
        "emergencyId": emergency_id,
        "recipientRole": "all",
        "messageType": "status",
        "payload": log_body,
        "latitude": float(current.get("latitude", 0)),
        "longitude": float(current.get("longitude", 0)),
        "locationStatus": current.get("locationStatus") or ("unavailable" if (float(current.get("latitude", 0)) == 0 and float(current.get("longitude", 0)) == 0) else "available"),
        "hopCount": 0,
        "maximumHops": 5,
    })

    victim_uid = current.get("victimUid")
    if victim_uid and victim_uid != g.uid:
        create_notification(
            victim_uid,
            emergency_id,
            f"SOS Update: {next_status.replace('_', ' ').title()}",
            log_body,
            "success" if next_status in {"resolved", "victim_assisted"} else "info",
        )

    return ok({"emergencyId": emergency_id, "status": next_status}, "Status updated.")
