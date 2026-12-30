import math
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
VALID_LOCATION_STATUSES = {"available", "unavailable", "pending"}


def is_valid_id(value: str) -> bool:
    return isinstance(value, str) and bool(ID_RE.match(value))


def is_valid_coordinate_pair(lat, lng) -> bool:
    if isinstance(lat, bool) or isinstance(lng, bool):
        return False
    if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
        return False
    if not math.isfinite(lat) or not math.isfinite(lng):
        return False
    if lat < -90 or lat > 90 or lng < -180 or lng > 180:
        return False
    if lat == 0 and lng == 0:
        return False
    return True


def validate_sos_payload(data: dict):
    errors = []
    if not isinstance(data, dict):
        return ["Invalid JSON payload."]
    if data.get("emergencyType") not in VALID_TYPES:
        errors.append("Invalid emergencyType.")
    if data.get("severity") not in VALID_SEVERITIES:
        errors.append("Invalid severity.")
    people = data.get("peopleCount", 1)
    if isinstance(people, bool) or not isinstance(people, (int, float)) or people < 1 or people > 500:
        errors.append("peopleCount must be between 1 and 500.")
    location_status = data.get("locationStatus")
    if location_status is not None and location_status not in VALID_LOCATION_STATUSES:
        errors.append("Invalid locationStatus.")
    lat = data.get("latitude")
    lng = data.get("longitude")
    if location_status == "unavailable":
        if lat is not None and (isinstance(lat, bool) or not isinstance(lat, (int, float)) or not math.isfinite(lat) or lat < -90 or lat > 90):
            errors.append("Invalid latitude.")
        if lng is not None and (isinstance(lng, bool) or not isinstance(lng, (int, float)) or not math.isfinite(lng) or lng < -180 or lng > 180):
            errors.append("Invalid longitude.")
    else:
        if not is_valid_coordinate_pair(lat, lng):
            if isinstance(lat, (int, float)) and isinstance(lng, (int, float)) and math.isfinite(lat) and math.isfinite(lng) and lat == 0 and lng == 0:
                errors.append("Placeholder coordinates (0, 0) are not allowed unless locationStatus is 'unavailable'.")
            else:
                errors.append("Valid latitude and longitude coordinates are required.")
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
