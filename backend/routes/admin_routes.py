from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from middleware.authorization import require_roles
from services.firebase_service import get_db
from utils.validators import is_valid_id, VALID_ROLES
from utils.response import ok, error

admin_bp = Blueprint("admin", __name__)


@admin_bp.get("/users")
@require_auth
@require_roles("admin")
def list_users():
    db = get_db()
    docs = db.collection("users").limit(100).stream()
    return ok([d.to_dict() for d in docs])


@admin_bp.patch("/rescuers/<uid>")
@require_auth
@require_roles("admin")
def approve_rescuer(uid):
    if not is_valid_id(uid):
        return error("Invalid user ID.", 400)
    if uid == getattr(g, "uid", None):
        return error("Administrators cannot modify their own approval status.", 400)
    body = request.get_json(silent=True) or {}
    status = body.get("approvalStatus")
    if status not in {"approved", "rejected", "pending"}:
        return error("Invalid approvalStatus.", 400)
    role = "rescuer" if status == "approved" else "victim"

    db = get_db()
    user_ref = db.collection("users").document(uid)
    user_snap = user_ref.get()
    if not user_snap.exists:
        return error("User not found.", 404)
    user_data = user_snap.to_dict() or {}
    availability = user_data.get("availability", "available") if status == "approved" else "offline"

    user_ref.set({
        "role": role,
        "approvalStatus": status,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    db.collection("users_public").document(uid).set({
        "uid": uid,
        "displayName": str(user_data.get("fullName", "Rescuer"))[:120],
        "role": role,
        "approvalStatus": status,
        "availability": availability,
        "active": bool(user_data.get("active", True)),
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    db.collection("rescuers").document(uid).set({
        "uid": uid,
        "displayName": str(user_data.get("fullName", "Rescuer"))[:120],
        "approvalStatus": status,
        "availability": availability,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return ok({"uid": uid, "role": role, "approvalStatus": status}, "Rescuer status updated.")


@admin_bp.patch("/users/<uid>/role")
@require_auth
@require_roles("admin")
def update_user_role(uid):
    if not is_valid_id(uid):
        return error("Invalid user ID.", 400)
    if uid == getattr(g, "uid", None):
        return error("Administrators cannot modify their own role.", 400)
    body = request.get_json(silent=True) or {}
    role = body.get("role")
    if role not in VALID_ROLES:
        return error("Invalid role.", 400)
    approval_status = body.get("approvalStatus")
    if approval_status is not None and approval_status not in {"approved", "rejected", "pending"}:
        return error("Invalid approvalStatus.", 400)
    if approval_status is None:
        approval_status = "approved"

    db = get_db()
    user_ref = db.collection("users").document(uid)
    user_snap = user_ref.get()
    if not user_snap.exists:
        return error("User not found.", 404)
    user_data = user_snap.to_dict() or {}
    display_name = str(user_data.get("fullName", role.title()))[:120]
    availability = user_data.get("availability", "available")
    active = bool(user_data.get("active", True))

    user_ref.set({
        "role": role,
        "approvalStatus": approval_status,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    db.collection("users_public").document(uid).set({
        "uid": uid,
        "displayName": display_name,
        "role": role,
        "approvalStatus": approval_status,
        "availability": availability,
        "active": active,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)

    admin_ref = db.collection("admins").document(uid)
    if role == "admin":
        admin_ref.set({
            "uid": uid,
            "grantedBy": getattr(g, "uid", ""),
            "grantedAt": firestore.SERVER_TIMESTAMP,
        }, merge=True)
    else:
        admin_ref.delete()

    if role == "rescuer":
        db.collection("rescuers").document(uid).set({
            "uid": uid,
            "displayName": display_name,
            "approvalStatus": approval_status,
            "availability": availability,
            "updatedAt": firestore.SERVER_TIMESTAMP,
        }, merge=True)
    elif role == "volunteer":
        vol_ref = db.collection("volunteers").document(uid)
        vol_snap = vol_ref.get()
        existing_relayed = (vol_snap.to_dict() or {}).get("relayedCount", 0) if vol_snap.exists else 0
        vol_ref.set({
            "uid": uid,
            "displayName": display_name,
            "availability": availability,
            "relayEnabled": True,
            "relayedCount": existing_relayed,
            "updatedAt": firestore.SERVER_TIMESTAMP,
        }, merge=True)

    return ok({"uid": uid, "role": role, "approvalStatus": approval_status}, "User role updated.")


@admin_bp.patch("/users/<uid>/status")
@require_auth
@require_roles("admin")
def update_user_status(uid):
    if not is_valid_id(uid):
        return error("Invalid user ID.", 400)
    if uid == getattr(g, "uid", None):
        return error("Administrators cannot deactivate their own account.", 400)
    body = request.get_json(silent=True) or {}
    if "active" not in body or not isinstance(body["active"], bool):
        return error("Boolean 'active' field is required.", 400)
    active = body["active"]

    db = get_db()
    user_ref = db.collection("users").document(uid)
    user_snap = user_ref.get()
    if not user_snap.exists:
        return error("User not found.", 404)
    user_data = user_snap.to_dict() or {}

    user_ref.set({
        "active": active,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    db.collection("users_public").document(uid).set({
        "uid": uid,
        "displayName": str(user_data.get("fullName", "User"))[:120],
        "role": user_data.get("role", "victim"),
        "approvalStatus": user_data.get("approvalStatus", "approved"),
        "availability": user_data.get("availability", "available"),
        "active": active,
        "updatedAt": firestore.SERVER_TIMESTAMP,
    }, merge=True)
    return ok({"uid": uid, "active": active}, "User account status updated.")


@admin_bp.get("/reports")
@require_auth
@require_roles("admin")
def get_admin_reports():
    db = get_db()
    emergencies = [d.to_dict() or {} for d in db.collection("emergencies").limit(500).stream()]
    users = [d.to_dict() or {} for d in db.collection("users").limit(500).stream()]
    rescuers = [d.to_dict() or {} for d in db.collection("rescuers").limit(200).stream()]
    volunteers = [d.to_dict() or {} for d in db.collection("volunteers").limit(200).stream()]

    status_counts = {}
    severity_counts = {}
    for em in emergencies:
        st = str(em.get("status", "unknown"))
        sv = str(em.get("severity", "unknown"))
        status_counts[st] = status_counts.get(st, 0) + 1
        severity_counts[sv] = severity_counts.get(sv, 0) + 1

    role_counts = {}
    pending_rescuers = 0
    for u in users:
        r = str(u.get("role", "victim"))
        role_counts[r] = role_counts.get(r, 0) + 1
        if u.get("approvalStatus") == "pending":
            pending_rescuers += 1

    return ok({
        "totalEmergencies": len(emergencies),
        "activeEmergencies": sum(1 for e in emergencies if e.get("status") not in {"resolved", "rejected"}),
        "resolvedEmergencies": status_counts.get("resolved", 0),
        "statusBreakdown": status_counts,
        "severityBreakdown": severity_counts,
        "totalUsers": len(users),
        "roleBreakdown": role_counts,
        "pendingRescuers": pending_rescuers,
        "totalRescuers": len(rescuers),
        "totalVolunteers": len(volunteers),
    })
