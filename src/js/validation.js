// ResQNet — Input Validation (Synchronized with firebase-blueprint.json constraints)

export const LIMITS = {
  id: 128,
  fullName: 120,
  email: 180,
  phone: 32,
  emergencyContact: 64,
  description: 1000,
  address: 240,
  messagePayload: 1000,
  locationText: 200,
  note: 400,
  peopleMin: 1,
  peopleMax: 500,
  maxHopsLimit: 20,
};

export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_PATTERN = /^[+\d][\d\s\-()]{5,30}$/;

export function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

export function validateRegistration(data) {
  const errors = [];
  const fullName = String(data.fullName || '').trim();
  const email = String(data.email || '').trim();
  const phone = String(data.phone || '').trim();
  const password = String(data.password || '');
  const confirmPassword = String(data.confirmPassword || '');
  const role = String(data.role || 'victim');

  if (fullName.length < 2 || fullName.length > LIMITS.fullName) {
    errors.push('Full name must be between 2 and 120 characters.');
  }
  if (!EMAIL_PATTERN.test(email) || email.length > LIMITS.email) {
    errors.push('Please enter a valid email address.');
  }
  if (phone && !PHONE_PATTERN.test(phone)) {
    errors.push('Please enter a valid phone number.');
  }
  if (password.length < 8) {
    errors.push('Password must be at least 8 characters long.');
  }
  if (!/[A-Z]/.test(password) || !/\d/.test(password)) {
    errors.push('Password must include at least one uppercase letter and one number.');
  }
  if (confirmPassword && password !== confirmPassword) {
    errors.push('Passwords do not match.');
  }
  if (!['victim', 'volunteer', 'rescuer'].includes(role)) {
    errors.push('Please choose Victim, Volunteer, or Rescue Team.');
  }

  return { valid: errors.length === 0, errors };
}

export function validateLogin(data) {
  const errors = [];
  const email = String(data.email || '').trim();
  const password = String(data.password || '');
  if (!EMAIL_PATTERN.test(email)) errors.push('Enter a valid email address.');
  if (!password) errors.push('Enter your password.');
  return { valid: errors.length === 0, errors };
}

export function validateCoordinates(latRaw, lngRaw) {
  if (latRaw === '' || latRaw === null || latRaw === undefined || lngRaw === '' || lngRaw === null || lngRaw === undefined) {
    return { valid: false, error: 'GPS coordinates are missing. Capture GPS or confirm sending without location.' };
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { valid: false, error: 'GPS coordinates must be valid numbers.' };
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { valid: false, error: 'GPS coordinates are out of range (lat -90..90, lng -180..180).' };
  }
  if (lat === 0 && lng === 0) {
    return { valid: false, error: 'Placeholder coordinates (0, 0) are not valid. Capture GPS or confirm sending without location.' };
  }
  return { valid: true, latitude: lat, longitude: lng };
}

export function validateSosInput(data) {
  const errors = [];
  const validTypes = ['Medical', 'Flood', 'Earthquake', 'Landslide', 'Fire', 'Trapped', 'Other'];
  const validSeverities = ['critical', 'high', 'medium', 'low'];
  const peopleCount = Number(data.peopleCount);
  const description = String(data.description || '').trim();
  const allowUnavailable =
    Boolean(data.allowUnavailableLocation) || data.locationStatus === 'unavailable';

  if (!validTypes.includes(data.emergencyType)) {
    errors.push('Select a valid emergency type.');
  }
  if (!validSeverities.includes(data.severity)) {
    errors.push('Select a valid severity level.');
  }
  if (!Number.isFinite(peopleCount) || peopleCount < LIMITS.peopleMin || peopleCount > LIMITS.peopleMax) {
    errors.push('People in need must be between 1 and 500.');
  }
  if (description.length > LIMITS.description) {
    errors.push(`Description cannot exceed ${LIMITS.description} characters.`);
  }

  if (!allowUnavailable) {
    const coordCheck = validateCoordinates(data.latitude, data.longitude);
    if (!coordCheck.valid) {
      errors.push(coordCheck.error);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateMessageInput(text) {
  const clean = String(text || '').trim();
  if (!clean) return { valid: false, error: 'Message cannot be empty.' };
  if (clean.length > LIMITS.messagePayload) {
    return { valid: false, error: `Message cannot exceed ${LIMITS.messagePayload} characters.` };
  }
  return { valid: true, value: clean };
}
