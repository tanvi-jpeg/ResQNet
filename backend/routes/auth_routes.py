from flask import Blueprint, g
from middleware.authentication import require_auth
from utils.response import ok

auth_bp = Blueprint("auth", __name__)


@auth_bp.post("/verify")
@require_auth
def verify():
    return ok({
        "uid": g.uid,
        "email": g.email,
        "emailVerified": g.email_verified,
        "profile": g.user_profile,
    }, "Token verified.")
