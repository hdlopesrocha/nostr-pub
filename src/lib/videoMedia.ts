/**
 * Camera and screen-share capture for post conversations.
 *
 * Frames are encoded as compact JPEG images on a canvas and handed to the
 * session, which chunks/encrypts them with the conversation media key and
 * forwards them over the P2P relay tree. Capture only starts after an explicit
 * user action and speaking permission check.
 */
import type { VideoKind } from './videoFrames'

export interface VideoCaptureFrame {
  bytes: Uint8Array
  width: number
  height: number
}

export interface VideoCaptureOptions {
  kind: VideoKind
  onFrame: (frame: VideoCaptureFrame) => void | Promise<void>
  /** Called when the user stops sharing from the browser/OS UI or the device ends. */
  onEnded?: () => void
  fps?: number
  width?: number
  height?: number
  quality?: number
}

export function describeVideoError(err: unknown, kind: VideoKind): string {
  const rec = err as { name?: string; message?: string } | null
  const name = rec?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return kind === 'screen'
      ? 'Screen sharing permission was denied. Allow screen capture when prompted (requires HTTPS or localhost).'
      : 'Camera permission was denied. Allow camera access in your browser/Android app settings, then try again.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return kind === 'screen'
      ? 'No screen or window is available to capture.'
      : 'No camera was found. Connect a camera and try again.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return kind === 'screen'
      ? 'Screen capture was cancelled or is unavailable.'
      : 'The camera is busy or unavailable. Close other apps using it, then try again.'
  }
  if (name === 'OverconstrainedError' || name === 'TypeError' || name === 'NotSupportedError') {
    return kind === 'screen'
      ? 'Screen sharing is not supported by this browser or WebView.'
      : 'The camera does not support the requested video settings.'
  }
  return rec?.message || (kind === 'screen' ? 'Could not start screen sharing.' : 'Could not start the camera.')
}

function waitForVideoReady(video: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      video.removeEventListener('loadeddata', finish)
      video.removeEventListener('playing', finish)
      video.removeEventListener('resize', finish)
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, timeoutMs)
    video.addEventListener('loadeddata', finish)
    video.addEventListener('playing', finish)
    video.addEventListener('resize', finish)
  })
}

function drawVideoFrame(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  kind: VideoKind,
): void {
  const sw = video.videoWidth
  const sh = video.videoHeight
  const w = canvas.width
  const h = canvas.height
  ctx.fillStyle = '#120e0b'
  ctx.fillRect(0, 0, w, h)
  if (kind === 'camera') {
    // Cover crop to 16:9 for a clean camera tile.
    const target = w / h
    let sx = 0
    let sy = 0
    let cw = sw
    let ch = sh
    if (sw / sh > target) {
      cw = sh * target
      sx = (sw - cw) / 2
    } else {
      ch = sw / target
      sy = (sh - ch) / 2
    }
    ctx.drawImage(video, sx, sy, cw, ch, 0, 0, w, h)
  } else {
    // Letterbox the whole shared screen so no content is cropped.
    const scale = Math.min(w / sw, h / sh)
    const dw = sw * scale
    const dh = sh * scale
    const dx = (w - dw) / 2
    const dy = (h - dh) / 2
    ctx.drawImage(video, dx, dy, dw, dh)
  }
}

export class VideoCapturePipeline {
  readonly kind: VideoKind
  private readonly options: VideoCaptureOptions
  private stream: MediaStream | null = null
  private track: MediaStreamTrack | null = null
  private video: HTMLVideoElement | null = null
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private timer: number | null = null
  private stopped = false
  private ticking = false

  constructor(options: VideoCaptureOptions) {
    this.options = options
    this.kind = options.kind
  }

  get active(): boolean {
    return !this.stopped && !!this.stream
  }

  /** Local MediaStream for live self-preview (never sent over the network directly). */
  get previewStream(): MediaStream | null {
    return this.stream
  }

  async start(): Promise<void> {
    if (this.stream) return
    this.stopped = false
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      throw new Error('Camera and screen capture require a secure context (HTTPS or localhost) and a browser with media devices.')
    }
    let stream: MediaStream
    if (this.kind === 'camera') {
      if (!navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera capture is not supported by this browser or WebView.')
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } },
      })
    } else {
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error('Screen sharing is not supported by this browser or WebView.')
      }
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 10 }, width: { max: 1280 }, height: { max: 720 } },
        audio: false,
      })
    }
    const track = stream.getVideoTracks()[0]
    if (!track) {
      for (const t of stream.getTracks()) t.stop()
      throw new Error(this.kind === 'screen' ? 'No screen video track was returned.' : 'No camera video track was returned.')
    }
    for (const t of stream.getTracks()) {
      if (t !== track) t.stop()
    }
    this.stream = stream
    this.track = track
    track.addEventListener('ended', () => {
      if (this.stopped) return
      this.stop()
      this.options.onEnded?.()
    })
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.autoplay = true
    video.srcObject = stream
    video.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none'
    document.body.appendChild(video)
    this.video = video
    try {
      await video.play()
    } catch {
      /* autoplay may resolve after metadata; waitForVideoReady below */
    }
    await waitForVideoReady(video)
    const width = this.options.width ?? (this.kind === 'screen' ? 640 : 480)
    const height = this.options.height ?? (this.kind === 'screen' ? 360 : 270)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      this.stop()
      throw new Error('Canvas 2D is unavailable for camera/screen capture.')
    }
    this.canvas = canvas
    this.ctx = ctx
    this.schedule()
  }

  private schedule(): void {
    if (this.stopped) return
    const fps = Math.max(0.5, Math.min(10, this.options.fps ?? (this.kind === 'screen' ? 2 : 3)))
    this.timer = window.setTimeout(() => {
      void this.tick()
    }, Math.max(100, Math.round(1000 / fps)))
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.ticking) return
    const video = this.video
    const canvas = this.canvas
    const ctx = this.ctx
    if (!video || !canvas || !ctx || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      this.schedule()
      return
    }
    this.ticking = true
    try {
      drawVideoFrame(ctx, canvas, video, this.kind)
      const quality = this.options.quality ?? (this.kind === 'screen' ? 0.58 : 0.56)
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((result) => resolve(result), 'image/jpeg', quality)
      })
      if (blob && !this.stopped) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        if (!this.stopped) {
          try {
            await this.options.onFrame({ bytes, width: canvas.width, height: canvas.height })
          } catch {
            /* a failed frame must not stop the capture loop */
          }
        }
      }
    } catch {
      /* draw/toBlob failure: retry on the next tick */
    } finally {
      this.ticking = false
      this.schedule()
    }
  }

  stop(): void {
    if (this.stopped && !this.stream && !this.video && !this.timer) return
    this.stopped = true
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    const video = this.video
    this.video = null
    if (video) {
      try {
        video.pause()
      } catch {
        /* ignore */
      }
      video.srcObject = null
      video.remove()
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
    this.canvas = null
    this.ctx = null
  }
}
