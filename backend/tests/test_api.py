import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from app import create_app
from utils.validators import (
    validate_sos_payload,
    validate_message_payload,
    is_valid_id,
    VALID_STATUSES,
    VALID_ROLES,
)


def test_health_endpoint():
    client = create_app().test_client()
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.get_json()
    assert body["ok"] is True
    assert "databaseId" in body
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert res.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin"


def test_unauthenticated_endpoints_rejected():
    client = create_app().test_client()
    assert client.post("/api/sos", json={"emergencyId": "sos_1"}).status_code == 401
    assert client.get("/api/sos/sos_1").status_code == 401
    assert client.get("/api/messages/sos_1").status_code == 401
    assert client.patch("/api/messages/sos_1/msg_1/ack", json={}).status_code == 401
    assert client.get("/api/volunteers").status_code == 401
    assert client.get("/api/admin/reports").status_code == 401
    assert client.patch("/api/admin/users/user_1/status", json={"active": False}).status_code == 401


def test_validators():
    assert is_valid_id("sos_123-abc") is True
    assert is_valid_id("../bad") is False
    assert is_valid_id("") is False
    assert is_valid_id("a/b") is False

    expected_statuses = {
        "sos_sent",
        "sos_received",
        "request_received",
        "acknowledged",
        "rescuer_assigned",
        "help_on_the_way",
        "reached_location",
        "victim_assisted",
        "resolved",
        "rejected",
    }
    assert expected_statuses == VALID_STATUSES
    assert VALID_ROLES == {"victim", "rescuer", "volunteer", "admin"}

    assert validate_sos_payload({
        "emergencyType": "Flood",
        "severity": "critical",
        "peopleCount": 3,
        "latitude": 12.97,
        "longitude": 77.59,
        "description": "Water rising rapidly.",
    }) == []
    assert len(validate_sos_payload({"emergencyType": "Unknown", "severity": "bad"})) > 0
    assert len(validate_sos_payload({
        "emergencyType": "Flood",
        "severity": "high",
        "peopleCount": 1,
        "latitude": 99.0,
        "longitude": 200.0,
        "description": "Out of bounds coordinates",
    })) > 0
    assert len(validate_sos_payload({
        "emergencyType": "Flood",
        "severity": "high",
        "peopleCount": 1,
        "latitude": 0,
        "longitude": 0,
        "description": "Placeholder zero coordinates",
    })) > 0
    assert validate_sos_payload({
        "emergencyType": "Flood",
        "severity": "high",
        "peopleCount": 1,
        "latitude": None,
        "longitude": None,
        "locationStatus": "unavailable",
        "description": "Explicitly marked unavailable",
    }) == []
    assert validate_message_payload({
        "emergencyId": "sos_1",
        "payload": "Send boat",
        "hopCount": 1,
        "maximumHops": 5,
    }) == []
    assert len(validate_message_payload({
        "emergencyId": "../bad",
        "payload": "",
        "hopCount": 10,
        "maximumHops": 5,
    })) > 0


def test_shared_ble_protocol_vectors():
    import hashlib
    import json

    vectors_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(__file__))),
        "tests",
        "ble-protocol-vectors.json",
    )
    with open(vectors_path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    for vec in data["vectors"]:
        raw = "|".join([
            vec["message_id"],
            vec["emergency_id"],
            vec["sender_id"],
            vec["recipient_role"],
            vec["message_type"],
            vec["payload"],
            vec["coord_str_lat"],
            vec["coord_str_lng"],
            str(vec["timestamp"]),
        ])
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
        assert digest == vec["expected_sha256"], f"Vector mismatch: {vec['name']}"


def test_pending_rescuer_denied_emergency_access():
    from flask import g
    from routes.sos_routes import _can_access_emergency
    from routes.message_routes import _can_access_thread

    app = create_app()
    em = {"victimUid": "victim_owner", "emergencyId": "sos_test"}

    with app.test_request_context():
        g.uid = "pending_u1"
        g.email = "pending@example.com"
        g.email_verified = True
        g.user_profile = {"role": "victim", "requestedRole": "rescuer", "approvalStatus": "pending", "active": True}
        assert _can_access_emergency(em) is False
        assert _can_access_thread(em) is False

        g.user_profile = {"role": "rescuer", "approvalStatus": "pending", "active": True}
        assert _can_access_emergency(em) is False
        assert _can_access_thread(em) is False

        g.user_profile = {"role": "rescuer", "approvalStatus": "rejected", "active": True}
        assert _can_access_emergency(em) is False
        assert _can_access_thread(em) is False

        g.user_profile = {"role": "rescuer", "approvalStatus": "approved", "active": False}
        assert _can_access_emergency(em) is False
        assert _can_access_thread(em) is False

        g.user_profile = {"role": "rescuer", "approvalStatus": "approved", "active": True}
        assert _can_access_emergency(em) is True
        assert _can_access_thread(em) is True


