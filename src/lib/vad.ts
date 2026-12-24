/**
 * Lightweight local Voice Activity Detector (energy + adaptive noise floor +
 * hysteresis/hangover). Works on mono Float32 PCM frames from the Web Audio
 * capture pipeline. It never captures or transmits audio by itself.
 */
export interface VadOptions {
  /** Absolute silence floor in dBFS. */
  minSpeechDb?: number
  /** Margin above the adaptive noise floor. */
  noiseMarginDb?: number
  /** Speech must persist at least this long before transmitting. */
  attackMs?: number
  /** Keep transmitting for this long after the last detected speech. */
  hangoverMs?: number
  /** Adaptive noise floor smoothing factor (0..1). */
  noiseAdaptRate?: number
}

export interface VadFrameResult {
  rmsDb: number
  noiseFloorDb: number
  /** Instantaneous speech energy above threshold. */
  voiceDetected: boolean
  /** Stable transmitting decision with attack/hangover hysteresis. */
  speaking: boolean
}

export function pcmFloatToDb(samples: Float32Array): number {
  if (!samples.length) return -100
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    sum += v * v
  }
  const rms = Math.sqrt(sum / samples.length)
  if (rms <= 1e-7) return -100
  return Math.max(-100, Math.min(0, 20 * Math.log10(rms)))
}

export class VoiceActivityDetector {
  private readonly minSpeechDb: number
  private readonly noiseMarginDb: number
  private readonly attackMs: number
  private readonly hangoverMs: number
  private readonly noiseAdaptRate: number
  private noiseFloorDb: number
  private speechStartedAt: number | null = null
  private lastVoiceAt: number | null = null
  private speaking = false
  private initialized = false

  constructor(options: VadOptions = {}) {
    this.minSpeechDb = options.minSpeechDb ?? -48
    this.noiseMarginDb = options.noiseMarginDb ?? 12
    this.attackMs = Math.max(0, options.attackMs ?? 60)
    this.hangoverMs = Math.max(0, options.hangoverMs ?? 320)
    this.noiseAdaptRate = Math.max(0.001, Math.min(0.5, options.noiseAdaptRate ?? 0.06))
    this.noiseFloorDb = -60
  }

  reset(): void {
    this.noiseFloorDb = -60
    this.speechStartedAt = null
    this.lastVoiceAt = null
    this.speaking = false
    this.initialized = false
  }

  get currentNoiseFloorDb(): number {
    return this.noiseFloorDb
  }

  process(frame: Float32Array, nowMs = Date.now()): VadFrameResult {
    const rmsDb = pcmFloatToDb(frame)
    if (!this.initialized) {
      this.noiseFloorDb = Math.min(-35, rmsDb)
      this.initialized = true
    }
    const threshold = Math.max(this.minSpeechDb, this.noiseFloorDb + this.noiseMarginDb)
    const voiceDetected = rmsDb >= threshold

    if (voiceDetected) {
      if (this.speechStartedAt === null) this.speechStartedAt = nowMs
      this.lastVoiceAt = nowMs
    } else {
      this.speechStartedAt = null
      if (rmsDb < threshold - 4) {
        // Slowly track background noise only while speech is not active.
        this.noiseFloorDb = this.noiseFloorDb * (1 - this.noiseAdaptRate) + rmsDb * this.noiseAdaptRate
        this.noiseFloorDb = Math.max(-80, Math.min(-35, this.noiseFloorDb))
      }
    }

    if (!this.speaking) {
      if (this.speechStartedAt !== null && nowMs - this.speechStartedAt >= this.attackMs) {
        this.speaking = true
      }
    } else if (this.lastVoiceAt !== null && nowMs - this.lastVoiceAt > this.hangoverMs) {
      this.speaking = false
      this.speechStartedAt = null
    }

    return {
      rmsDb: Math.round(rmsDb * 10) / 10,
      noiseFloorDb: Math.round(this.noiseFloorDb * 10) / 10,
      voiceDetected,
      speaking: this.speaking,
    }
  }
}

export function int16ToFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) out[i] = Math.max(-1, Math.min(1, pcm[i] / 32768))
  return out
}

export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
  }
  return out
}
