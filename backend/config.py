import os


class Config:
    """Environment-driven Flask configuration for ResQNet."""

    ENV = os.getenv("FLASK_ENV", "production")
    DEBUG = ENV == "development"
    PORT = int(os.getenv("PORT", "8080"))
    FIREBASE_PROJECT_ID = os.getenv("FIREBASE_PROJECT_ID", "resqnet-32ae0")
    FIRESTORE_DATABASE_ID = os.getenv("FIRESTORE_DATABASE_ID", "(default)")
    GOOGLE_APPLICATION_CREDENTIALS = os.getenv("GOOGLE_APPLICATION_CREDENTIALS", "")
    ALLOWED_ORIGINS = [
        o.strip()
        for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:3000").split(",")
        if o.strip()
    ]
    RATE_LIMIT_PER_MINUTE = int(os.getenv("RATE_LIMIT_PER_MINUTE", "60"))
    ADMIN_EMAIL = os.getenv("RESQNET_ADMIN_EMAIL", "").strip().lower()
