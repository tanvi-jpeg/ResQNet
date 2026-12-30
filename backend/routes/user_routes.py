from flask import Blueprint, g, request
from firebase_admin import firestore
from middleware.authentication import require_auth
from services.firebase_service import get_db
from utils.response import ok, error

user_bp = Blueprint("users", __name__)


@user_bp.get("/me")
@require_auth
def get_me():
    if not g.user_profile:
        return error("Profile not found.", 404)
    return ok(g.user_profile)


@user_bp.patch("/me")
@require_auth
def update_me():
    body = request.get_json(silent=True) or {}
    allowed = {}
    for field, limit_len in [("fullName", 120), ("phone", 32), ("emergencyContact", 64), ("locationText", 200)]:
        if field in body:
            allowed[field] = str(body[field]).strip()[:limit_len]
    if "availability" in body and body["availability"] in {"available", "busy", "offline"}:
        allowed["availability"] = body["availability"]
    if not allowed:
        return error("No updatable fields supplied.", 400)
    allowed["updatedAt"] = firestore.SERVER_TIMESTAMP

    db = get_db()
    db.collection("users").document(g.uid).update(allowed)

    public_updates = {}
    if "fullName" in allowed:
        public_updates["displayName"] = allowed["fullName"]
    if "availability" in allowed:
        public_updates["availability"] = allowed["availability"]
    if public_updates:
        public_updates["uid"] = g.uid
        public_updates["updatedAt"] = firestore.SERVER_TIMESTAMP
        db.collection("users_public").document(g.uid).set(public_updates, merge=True)

    return ok({"uid": g.uid, **{k: v for k, v in allowed.items() if k != "updatedAt"}}, "Profile updated.")
