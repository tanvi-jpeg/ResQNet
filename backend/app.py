from collections import defaultdict, deque
import threading
import time
from flask import Flask, jsonify, request
from flask_cors import CORS
from config import Config
from routes.auth_routes import auth_bp
from routes.sos_routes import sos_bp
from routes.message_routes import message_bp
from routes.user_routes import user_bp
from routes.rescuer_routes import rescuer_bp
from routes.volunteer_routes import volunteer_bp
from routes.admin_routes import admin_bp


def create_app() -> Flask:
    app = Flask(__name__)
    app.config.from_object(Config)

    # Restrict CORS to configured origins (never wildcard '*' on authenticated endpoints)
    CORS(
        app,
        resources={r"/api/*": {"origins": Config.ALLOWED_ORIGINS}},
        supports_credentials=True,
        allow_headers=["Content-Type", "Authorization"],
    )

    rate_buckets = defaultdict(deque)
    rate_lock = threading.Lock()
    rate_limit = max(1, int(Config.RATE_LIMIT_PER_MINUTE))

    @app.before_request
    def enforce_rate_limit():
        if request.method == "OPTIONS" or request.path == "/api/health":
            return None
        forwarded = request.headers.get("X-Forwarded-For", "")
        client_ip = forwarded.split(",")[0].strip() if forwarded else (request.remote_addr or "unknown")
        now = time.monotonic()
        cutoff = now - 60.0
        with rate_lock:
            bucket = rate_buckets[client_ip]
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= rate_limit:
                return jsonify({"ok": False, "message": "Rate limit exceeded. Try again shortly."}), 429
            bucket.append(now)
        return None

    @app.after_request
    def apply_security_headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        return response

    @app.get("/api/health")
    def health():
        return jsonify({
            "ok": True,
            "service": "ResQNet Emergency API",
            "projectId": Config.FIREBASE_PROJECT_ID or None,
            "databaseId": Config.FIRESTORE_DATABASE_ID,
        }), 200

    app.register_blueprint(auth_bp, url_prefix="/api/auth")
    app.register_blueprint(sos_bp, url_prefix="/api/sos")
    app.register_blueprint(message_bp, url_prefix="/api/messages")
    app.register_blueprint(user_bp, url_prefix="/api/users")
    app.register_blueprint(rescuer_bp, url_prefix="/api/rescuers")
    app.register_blueprint(volunteer_bp, url_prefix="/api/volunteers")
    app.register_blueprint(admin_bp, url_prefix="/api/admin")

    @app.errorhandler(404)
    def not_found(_err):
        return jsonify({"ok": False, "message": "Endpoint not found."}), 404

    @app.errorhandler(500)
    def server_error(_err):
        return jsonify({"ok": False, "message": "Internal server error."}), 500

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=Config.PORT, debug=Config.DEBUG)
