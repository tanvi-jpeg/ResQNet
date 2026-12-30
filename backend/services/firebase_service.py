import firebase_admin
from firebase_admin import auth as fb_auth, credentials, firestore
from config import Config

_app = None
_db = None


def init_firebase():
    """Initialize Firebase Admin SDK once using Application Default Credentials (or explicit credential path)."""
    global _app, _db
    if _app is not None and _db is not None:
        return _app, _db

    if firebase_admin._apps:
        _app = firebase_admin.get_app()
    else:
        options = {}
        if Config.FIREBASE_PROJECT_ID:
            options["projectId"] = Config.FIREBASE_PROJECT_ID

        if Config.GOOGLE_APPLICATION_CREDENTIALS:
            cred = credentials.Certificate(Config.GOOGLE_APPLICATION_CREDENTIALS)
            _app = firebase_admin.initialize_app(cred, options or None)
        else:
            _app = firebase_admin.initialize_app(options=options or None)

    db_id = (Config.FIRESTORE_DATABASE_ID or "").strip()
    if db_id and db_id != "(default)":
        _db = firestore.client(app=_app, database_id=db_id)
    else:
        _db = firestore.client(app=_app)
    return _app, _db


def get_db():
    _, db = init_firebase()
    return db


def verify_id_token(token: str):
    init_firebase()
    return fb_auth.verify_id_token(token, check_revoked=False)
