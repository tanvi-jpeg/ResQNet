from flask import jsonify


def ok(data=None, message="Success", status=200):
    return jsonify({"ok": True, "message": message, "data": data}), status


def error(message="Request failed", status=400, details=None):
    body = {"ok": False, "message": message}
    if details:
        body["details"] = details
    return jsonify(body), status
