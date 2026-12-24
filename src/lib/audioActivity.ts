/**
 * Active-speaker detection with smoothing, activation/release thresholds and a
 * short release decay. Used per participant for the live Participant View and
 * recording video composition. Microphone activation alone never marks someone
 * as speaking — actual audio energy (or decrypted PCM RMS) must be present.
 */
export interface SpeakerActivityOptions {
  activationDb?: number
  releaseDb?: number
  attackMs?: number
  releaseMs?: number
  smoothing?: number
}

export interface SpeakerActivitySnapshot {
  speaking: boolean
  /** Current measured level in dBFS (kept for meter/display). */
  levelDb: number
  /** Smoothed energy in dBFS used for threshold decisions. */
  smoothedDb: number
  lastVoiceAt: number | null
}

interface Entry {
  smoothedDb: number
  speaking: boolean
  loudSince: number | null
  /** Accumulated duration of voiced frames since loudSince; immune to bursty callback scheduling. */
  voicedMs: number
  lastVoiceAt: number | null
  lastFrameAt: number
  lastRawDb: number
  initialized: boolean
}

function clampDb(db: number): number {
  if (!Number.isFinite(db)) return -100
  return Math.max(-100, Math.min(0, db))
}

export function rmsDbFromPcm16(pcm: Int16Array): number {
  if (!pcm.length) return -100
  let sum = 0
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i] / 32768
    sum += s * s
  }
  const rms = Math.sqrt(sum / pcm.length)
  if (rms <= 1e-7) return -100
  return clampDb(20 * Math.log10(rms))
}

export class SpeakerActivityTracker {
  private readonly activationDb: number
  private readonly releaseDb: number
  private readonly attackMs: number
  private readonly releaseMs: number
  private readonly smoothing: number
  private readonly entries = new Map<string, Entry>()

  constructor(options: SpeakerActivityOptions = {}) {
    this.activationDb = options.activationDb ?? -42
    this.releaseDb = options.releaseDb ?? -50
    this.attackMs = Math.max(0, options.attackMs ?? 80)
    this.releaseMs = Math.max(0, options.releaseMs ?? 450)
    this.smoothing = Math.max(0.05, Math.min(0.95, options.smoothing ?? 0.35))
  }

  private entryFor(pubkey: string): Entry {
    const key = pubkey.toLowerCase()
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        smoothedDb: -100,
        speaking: false,
        loudSince: null,
        voicedMs: 0,
        lastVoiceAt: null,
        lastFrameAt: 0,
        lastRawDb: -100,
        initialized: false,
      }
      this.entries.set(key, entry)
    }
    return entry
  }

  /**
   * Feed a PCM RMS measurement (dBFS) from a local or decrypted remote frame.
   * `frameDurationMs` is the audio duration represented by the frame (e.g. 20 ms
   * for 320 samples at 16 kHz). Supplying it keeps attack timing accurate even
   * when async decryption/main-thread load delivers several frames in one burst.
   */
  noteFrame(pubkey: string, rmsDbInput: number, nowMs = Date.now(), frameDurationMs = 0): void {
    if (typeof pubkey !== 'string' || !pubkey) return
    const rmsDb = clampDb(rmsDbInput)
    const frameMs = Number.isFinite(frameDurationMs) && frameDurationMs > 0 ? frameDurationMs : 0
    const entry = this.entryFor(pubkey)
    if (!entry.initialized) {
      // Start from the actual noise level so a noisy room does not immediately
      // cross a fixed threshold just because smoothing began at -100 dB.
      entry.smoothedDb = rmsDb
      entry.initialized = true
    } else {
      entry.smoothedDb = entry.smoothedDb * (1 - this.smoothing) + rmsDb * this.smoothing
    }
    entry.lastRawDb = rmsDb
    entry.lastFrameAt = nowMs
    const threshold = entry.speaking ? this.releaseDb : this.activationDb
    const voiced = entry.smoothedDb >= threshold && rmsDb > -70
    if (voiced) {
      entry.lastVoiceAt = nowMs
      if (!entry.speaking) {
        if (entry.loudSince === null) {
          entry.loudSince = nowMs
          entry.voicedMs = 0
        }
        entry.voicedMs += frameMs
        if (nowMs - entry.loudSince >= this.attackMs || entry.voicedMs >= this.attackMs) entry.speaking = true
      }
    } else {
      entry.loudSince = null
      entry.voicedMs = 0
    }
    this.applyRelease(entry, nowMs)
  }

  /** Notify that a transmitter stopped (PTT released, muted, revoked). */
  noteInactive(pubkey: string, nowMs = Date.now()): void {
    const entry = this.entries.get(pubkey.toLowerCase())
    if (!entry) return
    entry.loudSince = null
    entry.voicedMs = 0
    if (entry.lastVoiceAt !== null) {
      entry.lastVoiceAt = Math.min(entry.lastVoiceAt, nowMs - this.releaseMs - 1)
    }
    entry.smoothedDb = -100
    entry.lastRawDb = -100
    this.applyRelease(entry, nowMs)
  }

  clear(pubkey: string): void {
    this.entries.delete(pubkey.toLowerCase())
  }

  reset(): void {
    this.entries.clear()
  }

  private applyRelease(entry: Entry, nowMs: number): void {
    if (!entry.speaking) return
    if (entry.lastVoiceAt === null || nowMs - entry.lastVoiceAt > this.releaseMs) {
      entry.speaking = false
      entry.loudSince = null
      entry.voicedMs = 0
    }
  }

  snapshot(pubkey: string, nowMs = Date.now()): SpeakerActivitySnapshot {
    const entry = this.entries.get(pubkey.toLowerCase())
    if (!entry) {
      return { speaking: false, levelDb: -100, smoothedDb: -100, lastVoiceAt: null }
    }
    // If no frame arrived for the attack window, a partial candidate expires.
    if (!entry.speaking && entry.loudSince !== null && nowMs - entry.lastFrameAt > this.attackMs) {
      entry.loudSince = null
      entry.voicedMs = 0
    }
    this.applyRelease(entry, nowMs)
    const idleMs = Math.max(0, nowMs - entry.lastFrameAt)
    const levelDb = idleMs > 150 ? clampDb(entry.lastRawDb - Math.min(60, idleMs * 0.04)) : entry.lastRawDb
    return {
      speaking: entry.speaking,
      levelDb: Math.round(levelDb * 10) / 10,
      smoothedDb: Math.round(entry.smoothedDb * 10) / 10,
      lastVoiceAt: entry.lastVoiceAt,
    }
  }

  activeSpeakers(nowMs = Date.now()): string[] {
    const out: string[] = []
    for (const pubkey of this.entries.keys()) {
      if (this.snapshot(pubkey, nowMs).speaking) out.push(pubkey)
    }
    return out.sort()
  }

  isSpeaking(pubkey: string, nowMs = Date.now()): boolean {
    return this.snapshot(pubkey, nowMs).speaking
  }
}
