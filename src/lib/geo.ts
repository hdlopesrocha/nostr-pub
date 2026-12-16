/**
 * Geographic helpers shared by store locations, product distance sorting and
 * live location sharing in chat.
 */

export interface GeoPoint {
  lat: number
  lng: number
  /** Optional human-readable place label (e.g. “Berlin, Germany” or “Warehouse”). */
  label?: string
}

export const USER_LOCATION_STORAGE_KEY = 'nw.v1.geo.user'

function cleanLabel(value: unknown, max = 100): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function roundCoord(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/** Validate and normalize an arbitrary WGS84 coordinate pair. Returns null when invalid. */
export function normalizeGeoPoint(input: unknown): GeoPoint | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rec = input as Record<string, unknown>
  const lat = typeof rec.lat === 'number' && Number.isFinite(rec.lat) ? rec.lat : NaN
  const lng = typeof rec.lng === 'number' && Number.isFinite(rec.lng) ? rec.lng : NaN
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return null
  const point: GeoPoint = { lat: roundCoord(lat), lng: roundCoord(lng) }
  const label = cleanLabel(rec.label)
  if (label) point.label = label
  return point
}

export function isGeoPoint(input: unknown): input is GeoPoint {
  return normalizeGeoPoint(input) !== null
}

/** Great-circle distance in kilometres between two coordinates. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number): number => (deg * Math.PI) / 180
  const R = 6371.0088
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return ''
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`
  if (km < 10) return `${km.toFixed(1)} km`
  if (km < 1000) return `${Math.round(km)} km`
  return `${Math.round(km).toLocaleString()} km`
}

export function formatCoords(point: Pick<GeoPoint, 'lat' | 'lng'>, digits = 5): string {
  return `${point.lat.toFixed(digits)}, ${point.lng.toFixed(digits)}`
}

export function loadUserLocation(): GeoPoint | null {
  try {
    const raw = localStorage.getItem(USER_LOCATION_STORAGE_KEY)
    if (!raw) return null
    return normalizeGeoPoint(JSON.parse(raw))
  } catch {
    return null
  }
}

export function saveUserLocation(point: GeoPoint | null): void {
  try {
    const normalized = point ? normalizeGeoPoint(point) : null
    if (normalized) localStorage.setItem(USER_LOCATION_STORAGE_KEY, JSON.stringify(normalized))
    else localStorage.removeItem(USER_LOCATION_STORAGE_KEY)
  } catch {
    /* ignore storage errors */
  }
}

/** Real-time location update shared over a room data channel or Messenger DM. */
export interface LocationShareData {
  sessionId: string
  lat: number
  lng: number
  accuracy?: number
  label?: string
  active: boolean
  updatedAt: number
}

const LOCATION_SESSION_RE = /^[A-Za-z0-9_-]{6,64}$/

export function normalizeLocationShareData(input: unknown): LocationShareData | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rec = input as Record<string, unknown>
  if (typeof rec.sessionId !== 'string' || !LOCATION_SESSION_RE.test(rec.sessionId)) return null
  const point = normalizeGeoPoint(rec)
  if (!point) return null
  if (typeof rec.active !== 'boolean') return null
  const out: LocationShareData = {
    sessionId: rec.sessionId,
    lat: point.lat,
    lng: point.lng,
    active: rec.active,
    updatedAt:
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
        ? Math.floor(rec.updatedAt)
        : Date.now(),
  }
  if (typeof rec.accuracy === 'number' && Number.isFinite(rec.accuracy) && rec.accuracy >= 0) {
    out.accuracy = Math.round(Math.min(rec.accuracy, 1_000_000))
  }
  if (point.label) out.label = point.label.slice(0, 100)
  return out
}

export function locationShareText(share: Pick<LocationShareData, 'active' | 'lat' | 'lng' | 'label'>): string {
  if (!share.active) return 'Live location ended'
  const label = share.label ? `${share.label} · ` : ''
  return `Live location · ${label}${share.lat.toFixed(5)}, ${share.lng.toFixed(5)}`
}
