from functools import wraps
from flask import g, request
from services.firebase_service import verify_id_token, get_db
from utils.response import error


def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        auth_header = request.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            return error("Missing Bearer authentication token.", 401)
        token = auth_header.split(" ", 1)[1].strip()
        try:
            decoded = verify_id_token(token)
        except Exception:
            return error("Invalid or expired authentication token.", 401)

        g.uid = decoded.get("uid")
        g.email = decoded.get("email", "")
        g.email_verified = bool(decoded.get("email_verified", False))

        # Look up trusted role from Firestore — never trust client-supplied role
        db = get_db()
        snap = db.collection("users").document(g.uid).get()
        g.user_profile = snap.to_dict() if snap.exists else None
        if g.user_profile and g.user_profile.get("active") is False:
            return error("Account is deactivated.", 403)
        return fn(*args, **kwargs)

    return wrapper
