from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from middleware.authorization import require_roles, is_admin_profile
from services.firebase_service import get_db
from utils.response import ok, error

volunteer_bp = Blueprint("volunteers", __name__)


@volunteer_bp.get("")
@require_auth
@require_roles("volunteer", "rescuer", require_approved=True)
def list_volunteers():
    profile = getattr(g, "user_profile", None) or {}
    role = profile.get("role")
    if not is_admin_profile():
        if role == "rescuer" and (profile.get("approvalStatus") != "approved" or profile.get("active", True) is False):
            return error("This rescuer account is awaiting approval or has been restricted.", 403)
        if role == "volunteer" and profile.get("active", True) is False:
            return error("Inactive volunteer account.", 403)
    db = get_db()
    docs = db.collection("volunteers").limit(100).stream()
    return ok([d.to_dict() for d in docs])


@volunteer_bp.patch("/availability")
@require_auth
@require_roles("volunteer", "rescuer", require_approved=True)
def update_volunteer():
    body = request.get_json(silent=True) or {}
    avail = body.get("availability", "available")
    if avail not in {"available", "busy", "offline"}:
        return error("Invalid availability.", 400)
    relay_enabled = bool(body.get("relayEnabled", True))
    db = get_db()
    db.collection("volunteers").document(g.uid).set({
        "uid": g.uid,
        "displayName": str((g.user_profile or {}).get("fullName", "Volunteer"))[:120],
        "availability": avail,
        "relayEnabled": relay_enabled,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return ok({"uid": g.uid, "availability": avail, "relayEnabled": relay_enabled})
