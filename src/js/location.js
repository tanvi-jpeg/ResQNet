// ResQNet — GPS Geolocation, Reverse Geocoding & Leaflet/Offline Map Renderer
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { escapeHtml, formatCoords } from './utils.js';
import { isOnline } from './network-status.js';

export function getCurrentLocation(timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        ok: false,
        latitude: null,
        longitude: null,
        locationStatus: 'unavailable',
        accuracy: null,
        address: 'Geolocation unavailable on this browser',
        error: 'Geolocation API not supported.',
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const latitude = Number(pos.coords.latitude.toFixed(6));
        const longitude = Number(pos.coords.longitude.toFixed(6));
        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          latitude < -90 ||
          latitude > 90 ||
          longitude < -180 ||
          longitude > 180 ||
          (latitude === 0 && longitude === 0)
        ) {
          resolve({
            ok: false,
            latitude: null,
            longitude: null,
            locationStatus: 'unavailable',
            accuracy: null,
            address: 'GPS returned an invalid location fix',
            error: 'Invalid GPS fix received (placeholder 0,0 or out of range).',
          });
          return;
        }
        let address = formatCoords(latitude, longitude, 'available');
        if (isOnline()) {
          const rev = await reverseGeocode(latitude, longitude);
          if (rev) address = rev;
        }
        resolve({
          ok: true,
          latitude,
          longitude,
          locationStatus: 'available',
          accuracy: Math.round(pos.coords.accuracy || 0),
          address,
          timestamp: pos.timestamp,
        });
      },
      (err) => {
        resolve({
          ok: false,
          latitude: null,
          longitude: null,
          locationStatus: 'unavailable',
          accuracy: null,
          address: 'Location permission denied or unavailable',
          error: err.message,
        });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
    );
  });
}

export async function reverseGeocode(lat, lng) {
  if (!isOnline()) return '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=16`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);
    if (!res.ok) return '';
    const data = await res.json();
    return data.display_name ? String(data.display_name).slice(0, 220) : '';
  } catch {
    return '';
  }
}

export function calculateDistanceKm(lat1, lng1, lat2, lng2) {
  const aLat = Number(lat1);
  const aLng = Number(lng1);
  const bLat = Number(lat2);
  const bLng = Number(lng2);
  if (![aLat, aLng, bLat, bLng].every(Number.isFinite)) return null;
  if ((aLat === 0 && aLng === 0) || (bLat === 0 && bLng === 0)) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(km) {
  if (km == null || !Number.isFinite(km)) return 'Distance unavailable';
  if (km < 1) return `${Math.round(km * 1000)} m away`;
  if (km < 10) return `${km.toFixed(1)} km away`;
  return `${Math.round(km)} km away`;
}

function getMarkerColor(em, colorBy = 'status') {
  if (colorBy === 'priority') {
    if (em.severity === 'critical') return '#c81e2b';
    if (em.severity === 'high') return '#c97a06';
    if (em.severity === 'medium') return '#1d5fb8';
    return '#1f8a4c';
  }
  return em.status === 'resolved'
    ? '#1f8a4c'
    : em.status === 'rescuer_assigned' || em.status === 'help_on_the_way'
      ? '#1d5fb8'
      : '#c81e2b';
}

export function renderEmergencyMap(
  container,
  emergencies = [],
  { center = null, onSelect = null, userLocation = null, colorBy = 'status', extraMarkers = [] } = {}
) {
  if (!container) return null;

  const validPoints = emergencies.filter(
    (e) =>
      Number.isFinite(Number(e.latitude)) &&
      Number.isFinite(Number(e.longitude)) &&
      (Number(e.latitude) !== 0 || Number(e.longitude) !== 0)
  );

  // Offline clean schematic coordinate grid fallback
  if (!isOnline()) {
    const pinsHtml = validPoints
      .map((e, idx) => {
        const left = 16 + ((idx * 27) % 68);
        const top = 20 + ((idx * 31) % 60);
        const color = getMarkerColor(e, colorBy);
        return `<button type="button" data-em-id="${escapeHtml(e.emergencyId)}" style="position:absolute;left:${left}%;top:${top}%;transform:translate(-50%,-50%);background:${color};color:#fff;border:2px solid #fff;border-radius:99px;padding:4px 10px;font-size:11px;font-weight:700;box-shadow:0 3px 10px rgba(0,0,0,0.2);">${escapeHtml(e.emergencyType)}</button>`;
      })
      .join('');

    container.innerHTML = `
      <div class="offline-map-fallback">
        <div style="position:absolute;top:12px;left:12px;background:#fff;border:1px solid #dce4ee;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;color:#0b1f3a;">
          Offline Coordinate Grid · Map tiles paused until online
        </div>
        ${pinsHtml || '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:13px;color:#4a5d75;">No GPS coordinates recorded yet</div>'}
      </div>
    `;

    if (onSelect) {
      container.querySelectorAll('[data-em-id]').forEach((btn) => {
        btn.addEventListener('click', () => onSelect(btn.dataset.emId));
      });
    }
    return null;
  }

  // Online interactive Leaflet map
  container.innerHTML = '';
  const hasUserLoc =
    userLocation &&
    Number.isFinite(Number(userLocation.latitude)) &&
    Number.isFinite(Number(userLocation.longitude)) &&
    (Number(userLocation.latitude) !== 0 || Number(userLocation.longitude) !== 0);

  const initialCenter =
    center ||
    (hasUserLoc
      ? [Number(userLocation.latitude), Number(userLocation.longitude)]
      : validPoints.length
        ? [Number(validPoints[0].latitude), Number(validPoints[0].longitude)]
        : [20.5937, 78.9629]);
  const zoom = center || validPoints.length || hasUserLoc ? 12 : 5;

  const map = L.map(container, { scrollWheelZoom: false }).setView(initialCenter, zoom);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 19,
  }).addTo(map);

  const bounds = [];
  if (hasUserLoc) {
    const uLat = Number(userLocation.latitude);
    const uLng = Number(userLocation.longitude);
    bounds.push([uLat, uLng]);
    L.circleMarker([uLat, uLng], {
      radius: 8,
      fillColor: '#0b1f3a',
      color: '#ffffff',
      weight: 3,
      opacity: 1,
      fillOpacity: 1,
    })
      .addTo(map)
      .bindPopup(
        `<div style="font-family:inherit;min-width:140px;">
          <strong>Your Location</strong><br/>
          <span style="font-size:11px;font-family:monospace;">${escapeHtml(formatCoords(uLat, uLng))}</span>
        </div>`
      );
  }

  for (const m of extraMarkers) {
    const lat = Number(m.latitude);
    const lng = Number(m.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
    bounds.push([lat, lng]);
    L.circleMarker([lat, lng], {
      radius: m.radius || 7,
      fillColor: m.color || '#1f8a4c',
      color: '#ffffff',
      weight: 2,
      opacity: 1,
      fillOpacity: 0.92,
    })
      .addTo(map)
      .bindPopup(
        `<div style="font-family:inherit;min-width:150px;">
          <strong>${escapeHtml(m.label || 'Responder')}</strong><br/>
          ${m.subtitle ? `<span style="font-size:12px;color:#4a5d75;">${escapeHtml(m.subtitle)}</span><br/>` : ''}
          <span style="font-size:11px;font-family:monospace;">${escapeHtml(formatCoords(lat, lng))}</span>
        </div>`
      );
  }

  for (const e of validPoints) {
    const lat = Number(e.latitude);
    const lng = Number(e.longitude);
    bounds.push([lat, lng]);
    const color = getMarkerColor(e, colorBy);
    const dist = hasUserLoc ? calculateDistanceKm(userLocation.latitude, userLocation.longitude, lat, lng) : null;
    const marker = L.circleMarker([lat, lng], {
      radius: e.severity === 'critical' ? 11 : 9,
      fillColor: color,
      color: '#ffffff',
      weight: 2.5,
      opacity: 1,
      fillOpacity: 0.92,
    }).addTo(map);

    marker.bindPopup(
      `<div style="font-family:inherit;min-width:170px;">
        <strong>${escapeHtml(e.emergencyType)} SOS</strong><br/>
        <span style="font-size:12px;color:#4a5d75;">Priority: ${escapeHtml(e.severity)} · ${escapeHtml(e.peopleCount)} people</span><br/>
        <span style="font-size:12px;color:#0b1f3a;">${escapeHtml(e.victimName || 'Victim')}</span><br/>
        ${dist != null ? `<span style="font-size:11px;color:#1d5fb8;font-weight:600;">${escapeHtml(formatDistance(dist))}</span><br/>` : ''}
        <span style="font-size:11px;font-family:monospace;">${escapeHtml(formatCoords(lat, lng))}</span>
      </div>`
    );

    if (onSelect) {
      marker.on('click', () => onSelect(e.emergencyId));
    }
  }

  if (bounds.length > 1) {
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
  }

  setTimeout(() => map.invalidateSize(), 120);
  return map;
}
