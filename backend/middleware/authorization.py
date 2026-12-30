from functools import wraps
from flask import g
from config import Config
from utils.response import error


def is_admin_profile() -> bool:
    profile = getattr(g, "user_profile", None) or {}
    if profile.get("active") is False:
        return False
    if profile.get("role") == "admin":
        return True
    if Config.ADMIN_EMAIL and g.email_verified and g.email.lower() == Config.ADMIN_EMAIL:
        return True
    return False


def require_roles(*allowed_roles, require_approved=False):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            profile = getattr(g, "user_profile", None) or {}
            if profile.get("active") is False:
                return error("Account is deactivated.", 403)
            role = profile.get("role")
            if is_admin_profile():
                return fn(*args, **kwargs)
            if role not in allowed_roles:
                return error("Insufficient role permissions.", 403)
            if require_approved and role == "rescuer" and profile.get("approvalStatus") != "approved":
                return error("This rescuer account is awaiting administrator approval or has been rejected.", 403)
            if require_approved and role != "rescuer" and profile.get("approvalStatus") == "rejected":
                return error("This account has been restricted.", 403)
            return fn(*args, **kwargs)

        return wrapper

    return decorator
