import re

ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,128}$")
VALID_TYPES = {"Medical", "Flood", "Earthquake", "Landslide", "Fire", "Trapped", "Other"}
VALID_SEVERITIES = {"critical", "high", "medium", "low"}
VALID_STATUSES = {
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
VALID_ROLES = {"victim", "volunteer", "rescuer", "admin"}


def is_valid_id(value: str) -> bool:
    return isinstance(value, str) and bool(ID_RE.match(value))


def validate_sos_payload(data: dict):
    errors = []
    if not isinstance(data, dict):
        return ["Invalid JSON payload."]
    if data.get("emergencyType") not in VALID_TYPES:
        errors.append("Invalid emergencyType.")
    if data.get("severity") not in VALID_SEVERITIES:
        errors.append("Invalid severity.")
    people = data.get("peopleCount", 1)
    if not isinstance(people, (int, float)) or people < 1 or people > 500:
        errors.append("peopleCount must be between 1 and 500.")
    lat = data.get("latitude")
    lng = data.get("longitude")
    if not isinstance(lat, (int, float)) or lat < -90 or lat > 90:
        errors.append("Invalid latitude.")
    if not isinstance(lng, (int, float)) or lng < -180 or lng > 180:
        errors.append("Invalid longitude.")
    desc = str(data.get("description", ""))
    if len(desc) > 1000:
        errors.append("description exceeds 1000 characters.")
    return errors


def validate_message_payload(data: dict):
    errors = []
    if not isinstance(data, dict):
        return ["Invalid JSON payload."]
    if not is_valid_id(str(data.get("emergencyId", ""))):
        errors.append("Valid emergencyId required.")
    payload = str(data.get("payload", "")).strip()
    if not payload or len(payload) > 1000:
        errors.append("payload must be 1 to 1000 characters.")
    hops = data.get("hopCount", 0)
    max_hops = data.get("maximumHops", 5)
    if not isinstance(hops, int) or not isinstance(max_hops, int) or hops < 0 or max_hops < 1 or hops > max_hops:
        errors.append("Invalid hopCount / maximumHops values.")
    return errors
