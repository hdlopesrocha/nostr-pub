/**
 * Browser live-location sharing controller for Messenger chats.
 *
 * While a share is active it watches `navigator.geolocation.watchPosition`,
 * sends the current coordinates over encrypted NIP-04 live-location DMs and
 * refreshes the recipient at a throttled interval. Both chat peers can share
 * their own location simultaneously.
 */
import { reactive } from 'vue'
import { randomId } from './protocol'
import { normalizePubkeyInput, buildLiveLocationShare } from './messengerProtocol'
import { messengerService } from './messengerService'
import { TIMINGS } from './timings'
import { haversineKm } from './geo'
import { nostr } from './nostr'

export interface LiveLocationSession {
  peerPubkey: string
  sessionId: string
  label: string
  startedAt: number
  lastSentAt: number
  lastLat: number | null
  lastLng: number | null
  lastAccuracy?: number
  error: string
}

export interface StartLiveLocationOptions {
  label?: string
  sessionId?: string
}

function geoErrorMessage(err: GeolocationPositionError): string {
  if (err.code === 1) return 'Location permission was denied — allow location access to share live position.'
  if (err.code === 2) return 'Your current location is unavailable.'
  if (err.code === 3) return 'Getting your location timed out — try again.'
  return err.message || 'Could not determine your current location.'
}

class LiveLocationManager {
  /** Active outgoing shares keyed by peer pubkey. */
  readonly shares = reactive<Record<string, LiveLocationSession>>({})

  private watches = new Map<string, number>()
  private timers = new Map<string, number>()
  private sending = new Set<string>()
  private pendingStart = new Map<string, Promise<LiveLocationSession>>()

  isSharing(peerInput: string): boolean {
    const peer = normalizePubkeyInput(peerInput)
    return !!peer && !!this.shares[peer]
  }

  shareFor(peerInput: string): LiveLocationSession | null {
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) return null
    return this.shares[peer] ?? null
  }

  private clearPeerTimers(peer: string): void {
    const watch = this.watches.get(peer)
    if (watch !== undefined) {
      try {
        navigator.geolocation.clearWatch(watch)
      } catch {
        /* ignore */
      }
      this.watches.delete(peer)
    }
    const timer = this.timers.get(peer)
    if (timer !== undefined) {
      window.clearInterval(timer)
      this.timers.delete(peer)
    }
    this.sending.delete(peer)
  }

  private removeSession(peer: string): void {
    this.clearPeerTimers(peer)
    delete this.shares[peer]
  }

  /** Begin live location sharing with a contact; resolves after the first encrypted update is published. */
  start(peerInput: string, options: StartLiveLocationOptions = {}): Promise<LiveLocationSession> {
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) return Promise.reject(new Error('Select a contact to share your live location with'))
    if (peer === nostr.pubkey.value) return Promise.reject(new Error('You cannot share your live location with yourself'))
    if (this.shares[peer]) return Promise.reject(new Error('You are already sharing live location with this contact'))
    const existingStart = this.pendingStart.get(peer)
    if (existingStart) return existingStart
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return Promise.reject(new Error('Geolocation is not supported by this browser'))
    }

    const sessionId = options.sessionId && /^[A-Za-z0-9_-]{6,64}$/.test(options.sessionId) ? options.sessionId : `loc-${randomId(8)}`
    const label = (options.label ?? '').trim().slice(0, 100)
    const session: LiveLocationSession = {
      peerPubkey: peer,
      sessionId,
      label,
      startedAt: Date.now(),
      lastSentAt: 0,
      lastLat: null,
      lastLng: null,
      error: '',
    }
    this.shares[peer] = session

    const promise = new Promise<LiveLocationSession>((resolve, reject) => {
      let initialized = false
      let settled = false
      let lastMoveLat: number | null = null
      let lastMoveLng: number | null = null
      let interval: number | null = null

      const fail = (err: unknown): void => {
        if (settled) return
        settled = true
        const message = err instanceof Error ? err.message : 'Could not share your live location'
        if (this.shares[peer]?.sessionId === sessionId) this.removeSession(peer)
        this.pendingStart.delete(peer)
        reject(err instanceof Error ? err : new Error(message))
      }

      const sendUpdate = async (force: boolean): Promise<void> => {
        if (!this.shares[peer] || this.shares[peer].sessionId !== sessionId) return
        if (session.lastLat === null || session.lastLng === null) return
        if (!force && this.sending.has(peer)) return
        const now = Date.now()
        if (!force && now - session.lastSentAt < TIMINGS.locationIntervalMs) return
        this.sending.add(peer)
        try {
          await messengerService.sendLocationShare(
            peer,
            buildLiveLocationShare({
              sessionId,
              lat: session.lastLat,
              lng: session.lastLng,
              ...(session.lastAccuracy !== undefined ? { accuracy: session.lastAccuracy } : {}),
              ...(session.label ? { label: session.label } : {}),
              active: true,
              updatedAt: now,
            }),
          )
          session.lastSentAt = now
          lastMoveLat = session.lastLat
          lastMoveLng = session.lastLng
          if (!settled) {
            settled = true
            initializeTimer()
            this.pendingStart.delete(peer)
            resolve({ ...session })
          }
        } catch (err) {
          if (!settled) fail(err)
          else session.error = err instanceof Error ? err.message : 'Could not send a location update'
        } finally {
          this.sending.delete(peer)
        }
      }

      const initializeTimer = (): void => {
        if (interval !== null) return
        interval = window.setInterval(() => {
          if (!this.shares[peer] || this.shares[peer].sessionId !== sessionId) {
            if (interval !== null) window.clearInterval(interval)
            interval = null
            return
          }
          if (session.lastLat !== null && session.lastLng !== null) void sendUpdate(false)
        }, TIMINGS.locationIntervalMs)
        this.timers.set(peer, interval)
      }

      const onPosition = (pos: GeolocationPosition): void => {
        if (!this.shares[peer] || this.shares[peer].sessionId !== sessionId) return
        const lat = pos.coords.latitude
        const lng = pos.coords.longitude
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : undefined
        session.lastLat = lat
        session.lastLng = lng
        if (accuracy !== undefined) session.lastAccuracy = accuracy
        if (!initialized) {
          initialized = true
          void sendUpdate(true)
          return
        }
        const movedMeters =
          lastMoveLat !== null && lastMoveLng !== null
            ? haversineKm({ lat: lastMoveLat, lng: lastMoveLng }, { lat, lng }) * 1000
            : Infinity
        if (movedMeters >= 15 || Date.now() - session.lastSentAt >= TIMINGS.locationIntervalMs) {
          void sendUpdate(false)
        }
      }

      const onError = (err: GeolocationPositionError): void => {
        if (!initialized) fail(new Error(geoErrorMessage(err)))
        else if (this.shares[peer]?.sessionId === sessionId) session.error = geoErrorMessage(err)
      }

      try {
        const watchId = navigator.geolocation.watchPosition(onPosition, onError, {
          enableHighAccuracy: true,
          maximumAge: 5000,
          timeout: 20_000,
        })
        this.watches.set(peer, watchId)
      } catch (err) {
        fail(err)
      }
    })
    this.pendingStart.set(peer, promise)
    promise.finally(() => {
      if (this.pendingStart.get(peer) === promise) this.pendingStart.delete(peer)
    }).catch(() => undefined)
    return promise
  }

  /** Stop sharing and send a final encrypted update with `active: false`. */
  async stop(peerInput: string): Promise<boolean> {
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) return false
    const session = this.shares[peer]
    if (!session) return false
    const lastLat = session.lastLat
    const lastLng = session.lastLng
    const accuracy = session.lastAccuracy
    const label = session.label
    const sessionId = session.sessionId
    this.removeSession(peer)
    if (lastLat !== null && lastLng !== null) {
      await messengerService.sendLocationShare(
        peer,
        buildLiveLocationShare({
          sessionId,
          lat: lastLat,
          lng: lastLng,
          ...(accuracy !== undefined ? { accuracy } : {}),
          ...(label ? { label } : {}),
          active: false,
          updatedAt: Date.now(),
        }),
      )
    }
    return true
  }

  async stopAll(): Promise<void> {
    for (const peer of Object.keys(this.shares)) {
      await this.stop(peer).catch(() => undefined)
    }
  }
}

export const liveLocationManager = new LiveLocationManager()
