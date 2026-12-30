from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from middleware.authorization import require_roles, is_admin_profile
from services.firebase_service import get_db
from utils.response import ok, error

rescuer_bp = Blueprint("rescuers", __name__)


@rescuer_bp.get("")
@require_auth
@require_roles("rescuer", "volunteer", require_approved=True)
def list_rescuers():
    profile = getattr(g, "user_profile", None) or {}
    role = profile.get("role")
    if not is_admin_profile():
        if role == "rescuer" and (profile.get("approvalStatus") != "approved" or profile.get("active", True) is False):
            return error("This rescuer account is awaiting approval or has been restricted.", 403)
        if role == "volunteer" and profile.get("active", True) is False:
            return error("Inactive volunteer account.", 403)
    db = get_db()
    docs = db.collection("rescuers").limit(100).stream()
    return ok([d.to_dict() for d in docs])


@rescuer_bp.patch("/availability")
@require_auth
@require_roles("rescuer", require_approved=True)
def set_availability():
    body = request.get_json(silent=True) or {}
    avail = body.get("availability")
    if avail not in {"available", "busy", "offline"}:
        return error("Invalid availability.", 400)
    db = get_db()
    db.collection("rescuers").document(g.uid).update({"availability": avail, "updatedAt": firestore.SERVER_TIMESTAMP})
    return ok({"uid": g.uid, "availability": avail})
