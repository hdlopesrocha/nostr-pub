/**
 * Web Audio capture + playback pipeline for post audio conversations.
 *
 * Capture only starts after an explicit user gesture (enable microphone or
 * press-to-talk). Audio is resampled to 16 kHz mono Int16 PCM frames (~20 ms)
 * for application-level AES-GCM packet encryption. Playback schedules decrypted
 * PCM frames in a small jitter buffer per speaker.
 */
import { AUDIO_SAMPLE_RATE } from './audioPackets'
import { float32ToInt16, int16ToFloat32 } from './vad'

export type AudioCaptureFrameHandler = (pcm: Int16Array, float: Float32Array, rmsDb: number) => void

const CAPTURE_WORKLET = `
class NostrPubAudioCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const opts = (options && options.processorOptions) || {}
    this.targetSamples = opts.frameSamples || 320
    const ratio = Math.max(1, Math.round(sampleRate / 16000))
    this.ratio = ratio
    this.acc = []
    this.sum = 0
    this.count = 0
  }
  process(inputs) {
    const channel = inputs && inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i]
      this.count++
      if (this.count >= this.ratio) {
        const sample = this.sum / this.count
        this.sum = 0
        this.count = 0
        this.acc.push(sample)
        if (this.acc.length >= this.targetSamples) {
          const pcm = new Int16Array(this.acc.length)
          let sumSq = 0
          for (let j = 0; j < this.acc.length; j++) {
            const s = Math.max(-1, Math.min(1, this.acc[j]))
            pcm[j] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
            sumSq += s * s
          }
          const rms = Math.sqrt(sumSq / this.acc.length)
          const rmsDb = rms <= 1e-7 ? -100 : Math.max(-100, Math.min(0, 20 * Math.log10(rms)))
          this.port.postMessage({ pcm: pcm.buffer, rmsDb }, [pcm.buffer])
          this.acc = []
        }
      }
    }
    return true
  }
}
registerProcessor('nostr-pub-audio-capture', NostrPubAudioCaptureProcessor)
`

export function describeMicrophoneError(err: unknown): string {
  const rec = err as { name?: string; message?: string } | null
  const name = rec?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was denied. Allow microphone access in your browser/Android app settings, then try again.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect a microphone or headset and try again.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The microphone is busy or unavailable. Close other apps using it, then try again.'
  }
  if (name === 'OverconstrainedError') {
    return 'The microphone does not support the requested audio settings.'
  }
  return rec?.message || 'Could not start the microphone.'
}

export class AudioCapturePipeline {
  private stream: MediaStream | null = null
  private track: MediaStreamTrack | null = null
  private context: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private worklet: AudioWorkletNode | null = null
  private processor: ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private workletUrl: string | null = null
  private started = false

  constructor(private readonly onFrame: AudioCaptureFrameHandler) {}

  get active(): boolean {
    return this.started
  }

  async start(): Promise<void> {
    if (this.started) return
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access requires a secure context (HTTPS or localhost) and a browser with media devices.')
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      })
    } catch (err) {
      throw new Error(describeMicrophoneError(err))
    }
    const track = stream.getAudioTracks()[0]
    if (!track) {
      for (const t of stream.getTracks()) t.stop()
      throw new Error('No microphone audio track was returned by the device.')
    }
    this.stream = stream
    this.track = track
    track.addEventListener('ended', () => {
      // Device unplugged or OS revoked access: tear down so state cannot stay stuck.
      this.stop()
    })
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) throw new Error('Web Audio API is not supported by this browser.')
      const ctx = new Ctor({ latencyHint: 'interactive' })
      this.context = ctx
      if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined)
      const source = ctx.createMediaStreamSource(stream)
      this.source = source
      const sink = ctx.createGain()
      sink.gain.value = 0
      this.sink = sink
      sink.connect(ctx.destination)
      let attachedWorklet = false
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
          const blob = new Blob([CAPTURE_WORKLET], { type: 'application/javascript' })
          this.workletUrl = URL.createObjectURL(blob)
          await ctx.audioWorklet.addModule(this.workletUrl)
          const worklet = new AudioWorkletNode(ctx, 'nostr-pub-audio-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: 'explicit',
            processorOptions: { frameSamples: 320 },
          })
          worklet.port.onmessage = (ev: MessageEvent<{ pcm: ArrayBuffer; rmsDb: number }>) => {
            if (!this.started) return
            const pcm = new Int16Array(ev.data.pcm)
            const float = int16ToFloat32(pcm)
            this.onFrame(pcm, float, ev.data.rmsDb)
          }
          source.connect(worklet)
          worklet.connect(sink)
          this.worklet = worklet
          attachedWorklet = true
        } catch {
          attachedWorklet = false
        }
      }
      if (!attachedWorklet) {
        // Broad compatibility fallback (e.g. older WebViews without AudioWorklet).
        const processor = ctx.createScriptProcessor(2048, 1, 1)
        const ratio = Math.max(1, Math.round(ctx.sampleRate / AUDIO_SAMPLE_RATE))
        let carry: number[] = []
        processor.onaudioprocess = (ev) => {
          if (!this.started) return
          const input = ev.inputBuffer.getChannelData(0)
          const down: number[] = []
          for (let i = 0; i < input.length; i += ratio) {
            let sum = 0
            let count = 0
            for (let j = 0; j < ratio && i + j < input.length; j++) {
              sum += input[i + j]
              count++
            }
            down.push(count ? sum / count : 0)
          }
          carry.push(...down)
          while (carry.length >= 320) {
            const chunk = Float32Array.from(carry.splice(0, 320))
            const pcm = float32ToInt16(chunk)
            let sumSq = 0
            for (let i = 0; i < chunk.length; i++) sumSq += chunk[i] * chunk[i]
            const rms = Math.sqrt(sumSq / chunk.length)
            const rmsDb = rms <= 1e-7 ? -100 : Math.max(-100, Math.min(0, 20 * Math.log10(rms)))
            this.onFrame(pcm, chunk, rmsDb)
          }
        }
        source.connect(processor)
        processor.connect(sink)
        this.processor = processor
      }
      this.started = true
    } catch (err) {
      this.stop()
      throw err instanceof Error ? err : new Error('Could not start audio capture.')
    }
  }

  stop(): void {
    this.started = false
    try {
      this.worklet?.port.close()
    } catch {
      /* ignore */
    }
    try {
      this.worklet?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      this.processor?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      this.source?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      this.sink?.disconnect()
    } catch {
      /* ignore */
    }
    this.processor = null
    this.worklet = null
    this.source = null
    this.sink = null
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl)
      } catch {
        /* ignore */
      }
      this.workletUrl = null
    }
    try {
      this.track?.stop()
    } catch {
      /* ignore */
    }
    this.track = null
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try {
          t.stop()
        } catch {
          /* ignore */
        }
      }
      this.stream = null
    }
    if (this.context) {
      void this.context.close().catch(() => undefined)
      this.context = null
    }
  }
}

interface PlayoutState {
  nextTime: number
  sources: Set<AudioBufferSourceNode>
}

export class AudioPlaybackPipeline {
  private context: AudioContext | null = null
  private readonly streams = new Map<string, PlayoutState>()
  private stopped = false

  async ensure(): Promise<void> {
    if (this.stopped) return
    if (this.context) {
      if (this.context.state === 'suspended') await this.context.resume().catch(() => undefined)
      return
    }
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return
    try {
      this.context = new Ctor({ latencyHint: 'interactive' })
    } catch {
      this.context = new Ctor()
    }
    await this.context.resume().catch(() => undefined)
  }

  push(streamId: string, pcm: Int16Array, timestampMs: number): void {
    if (this.stopped || !pcm.length) return
    void this.ensure().then(() => {
      const ctx = this.context
      if (!ctx || this.stopped) return
      const key = streamId.toLowerCase()
      let state = this.streams.get(key)
      if (!state) {
        state = { nextTime: 0, sources: new Set() }
        this.streams.set(key, state)
      }
      const now = ctx.currentTime
      void timestampMs
      const buffer = ctx.createBuffer(1, pcm.length, AUDIO_SAMPLE_RATE)
      const channel = buffer.getChannelData(0)
      for (let i = 0; i < pcm.length; i++) channel[i] = Math.max(-1, Math.min(1, pcm[i] / 32768))
      const startAt = Math.max(now + 0.045, state.nextTime || 0)
      if (startAt > now + 0.6) {
        // Drop excess backlog rather than accumulating unplayable delay.
        state.nextTime = now + 0.06
      }
      const when = Math.max(now + 0.045, state.nextTime || 0)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      source.onended = () => {
        state?.sources.delete(source)
        try {
          source.disconnect()
        } catch {
          /* ignore */
        }
      }
      state.sources.add(source)
      state.nextTime = when + buffer.duration
      try {
        source.start(when)
      } catch {
        state.sources.delete(source)
      }
      if (state.sources.size > 40) {
        const oldest = state.sources.values().next().value
        if (oldest) {
          try {
            oldest.stop()
          } catch {
            /* ignore */
          }
          state.sources.delete(oldest)
        }
      }
    })
  }

  stopStream(streamId: string): void {
    const key = streamId.toLowerCase()
    const state = this.streams.get(key)
    if (!state) return
    for (const source of state.sources) {
      try {
        source.stop()
      } catch {
        /* ignore */
      }
    }
    state.sources.clear()
    this.streams.delete(key)
  }

  stop(): void {
    this.stopped = true
    for (const id of [...this.streams.keys()]) this.stopStream(id)
    this.streams.clear()
    if (this.context) {
      void this.context.close().catch(() => undefined)
      this.context = null
    }
  }
}
