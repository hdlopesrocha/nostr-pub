/**
 * Conversation recording pipeline (client-side, optional capability).
 *
 * - Mixes encrypted/decrypted conversation PCM frames (local + remote speakers)
 *   through a dedicated Web Audio graph with gain management + a dynamics
 *   compressor/limiter. It never taps or alters the live playback/transmission
 *   pipeline (no feedback loop: the recording bus only feeds a
 *   MediaStreamAudioDestinationNode plus a muted destination keep-alive).
 * - Draws a warm Nostr Pub participant composition on a 1280x720 canvas at
 *   15 fps and captures it with canvas.captureStream().
 * - Uses the browser's native MediaRecorder to produce a real MP4 container
 *   (H.264 + Opus where supported by Chromium/Android WebView; a generic
 *   video/mp4 fallback is attempted). The resulting blob header is validated
 *   for the ISO-BMFF ftyp box before the recording is reported as completed.
 *
 * Recording is intentionally client-side and optional: third-party clients can
 * participate in the conversation protocol without implementing this module.
 */
import { markRaw, reactive } from 'vue'
import { AUDIO_SAMPLE_RATE } from './audioPackets'
import type { AudioRole } from './audioProtocol'

export const MP4_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,opus',
  'video/mp4;codecs=avc1.42001E,opus',
  'video/mp4;codecs=vp09.00.10.08,opus',
  'video/mp4;codecs=av01.0.04M.08,opus',
  'video/mp4',
] as const

export const RECORDING_VIDEO_WIDTH = 1280
export const RECORDING_VIDEO_HEIGHT = 720
export const RECORDING_FPS = 15

export type RecordingLifecycleState =
  | 'idle'
  | 'requesting_permissions'
  | 'recording'
  | 'stopping'
  | 'processing'
  | 'completed'
  | 'failed'

export interface RecordingCompositionParticipant {
  pubkey: string
  name: string
  role: AudioRole
  self: boolean
  speaking: boolean
  micEnabled: boolean
  transmitting: boolean
  connection: 'local' | 'direct' | 'online'
  /** Latest decoded camera or shared-screen frame when available. */
  video?: { image: CanvasImageSource; width: number; height: number; kind: 'camera' | 'screen' } | null
}

export interface RecordingComposition {
  conversationId: string
  title: string
  hostName: string
  participants: RecordingCompositionParticipant[]
}

export interface RecordingResult {
  id: string
  name: string
  createdAt: number
  durationMs: number
  sizeBytes: number
  mimeType: string
  blob: Blob
  url: string
  roomTitle: string
  conversationId: string
  participants: { pubkey: string; name: string; role: AudioRole }[]
  appVersion: string
  /** Stored in the local browser recording history (IndexedDB). */
  persistedLocally?: boolean
}

export interface StoredRecordingRecord {
  id: string
  name: string
  createdAt: number
  durationMs: number
  sizeBytes: number
  mimeType: string
  blob: Blob
  roomTitle: string
  conversationId: string
  participants: { pubkey: string; name: string; role: AudioRole }[]
  appVersion: string
}

const RECORDING_DB_NAME = 'nostr-pub-recordings'
const RECORDING_STORE = 'recordings'
const MAX_LOCAL_HISTORY = 12

function openRecordingDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    const request = indexedDB.open(RECORDING_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(RECORDING_STORE)) {
        db.createObjectStore(RECORDING_STORE, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open recording history database'))
  })
}

async function saveStoredRecording(result: RecordingResult): Promise<boolean> {
  try {
    const db = await openRecordingDb()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(RECORDING_STORE, 'readwrite')
        const store = tx.objectStore(RECORDING_STORE)
        const record: StoredRecordingRecord = {
          id: result.id,
          name: result.name,
          createdAt: result.createdAt,
          durationMs: result.durationMs,
          sizeBytes: result.sizeBytes,
          mimeType: result.mimeType,
          blob: result.blob,
          roomTitle: result.roomTitle,
          conversationId: result.conversationId,
          participants: result.participants,
          appVersion: result.appVersion,
        }
        store.put(record)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('Could not save recording'))
        tx.onabort = () => reject(tx.error ?? new Error('Could not save recording'))
      })
      return true
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

async function loadStoredRecordings(): Promise<StoredRecordingRecord[]> {
  try {
    const db = await openRecordingDb()
    try {
      return await new Promise<StoredRecordingRecord[]>((resolve, reject) => {
        const tx = db.transaction(RECORDING_STORE, 'readonly')
        const request = tx.objectStore(RECORDING_STORE).getAll()
        request.onsuccess = () => {
          const rows = Array.isArray(request.result) ? (request.result as StoredRecordingRecord[]) : []
          resolve(rows.filter((row) => row && typeof row.id === 'string' && row.blob instanceof Blob))
        }
        request.onerror = () => reject(request.error ?? new Error('Could not read recording history'))
      })
    } finally {
      db.close()
    }
  } catch {
    return []
  }
}

async function deleteStoredRecording(id: string): Promise<void> {
  try {
    const db = await openRecordingDb()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(RECORDING_STORE, 'readwrite')
        tx.objectStore(RECORDING_STORE).delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('Could not delete recording'))
        tx.onabort = () => reject(tx.error ?? new Error('Could not delete recording'))
      })
    } finally {
      db.close()
    }
  } catch {
    /* history is best effort when storage is unavailable */
  }
}

async function pruneStoredRecordings(keepIds: string[]): Promise<void> {
  try {
    const db = await openRecordingDb()
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(RECORDING_STORE, 'readwrite')
        const store = tx.objectStore(RECORDING_STORE)
        const request = store.getAllKeys()
        request.onsuccess = () => {
          for (const key of request.result ?? []) {
            if (typeof key === 'string' && !keepIds.includes(key)) store.delete(key)
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      })
    } finally {
      db.close()
    }
  } catch {
    /* ignore */
  }
}

export interface RecordingInfo {
  recordingId: string
  startedAt: number
}

export interface RecorderUiState {
  status: RecordingLifecycleState
  recordingId: string | null
  startedAt: number | null
  durationMs: number
  error: string | null
  warning: string | null
  mimeType: string | null
  result: RecordingResult | null
  history: RecordingResult[]
}

interface StreamPlayout {
  gain: GainNode
  nextTime: number
  sources: Set<AudioBufferSourceNode>
}

function newRecordingId(): string {
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return `rec_${Date.now().toString(36)}_${hex}`
}

export function formatRecordingDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${h > 0 ? `${String(h).padStart(2, '0')}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function pickSupportedMp4MimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  for (const mime of MP4_MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime
    } catch {
      /* continue */
    }
  }
  return null
}

export async function isMp4FtypBlob(blob: Blob): Promise<boolean> {
  try {
    if (blob.size < 12) return false
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
    return (
      head[4] === 0x66 && // f
      head[5] === 0x74 && // t
      head[6] === 0x79 && // y
      head[7] === 0x70 // p
    )
  } catch {
    return false
  }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

function pubkeyHue(pubkey: string): number {
  let sum = 0
  for (let i = 0; i < pubkey.length; i++) sum = (sum * 31 + pubkey.charCodeAt(i)) % 360
  return sum
}

function initials(name: string): string {
  const clean = (name || '').trim()
  if (!clean) return '??'
  const words = clean.split(/\s+/).filter(Boolean)
  if (words.length >= 2) return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase()
  return clean.slice(0, 2).toUpperCase()
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let out = text
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1)
  return `${out}…`
}

function drawBrandMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const r = size * 0.24
  const grad = ctx.createLinearGradient(x, y, x + size, y + size)
  grad.addColorStop(0, '#2a1f18')
  grad.addColorStop(1, '#17120f')
  roundedRect(ctx, x, y, size, size, r)
  ctx.fillStyle = grad
  ctx.fill()
  // broadcast arcs
  ctx.strokeStyle = '#7fa8a0'
  ctx.lineWidth = Math.max(2, size * 0.04)
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(x + size * 0.37, y + size * 0.22)
  ctx.quadraticCurveTo(x + size * 0.5, y + size * 0.14, x + size * 0.63, y + size * 0.22)
  ctx.stroke()
  // beer mug body
  const mugX = x + size * 0.3
  const mugY = y + size * 0.37
  const mugW = size * 0.36
  const mugH = size * 0.36
  const amber = ctx.createLinearGradient(mugX, mugY, mugX + mugW, mugY + mugH)
  amber.addColorStop(0, '#f3d59f')
  amber.addColorStop(1, '#e0a34a')
  roundedRect(ctx, mugX, mugY, mugW, mugH, size * 0.07)
  ctx.fillStyle = amber
  ctx.fill()
  // foam
  ctx.fillStyle = '#fff7ed'
  roundedRect(ctx, mugX - size * 0.02, y + size * 0.31, mugW + size * 0.04, size * 0.1, size * 0.05)
  ctx.fill()
  // handle
  ctx.strokeStyle = '#e0a34a'
  ctx.lineWidth = Math.max(2, size * 0.055)
  ctx.beginPath()
  ctx.moveTo(mugX + mugW, y + size * 0.47)
  ctx.quadraticCurveTo(x + size * 0.78, y + size * 0.55, mugX + mugW, y + size * 0.63)
  ctx.stroke()
  // dots
  ctx.fillStyle = '#1a120c'
  for (const f of [0.36, 0.48, 0.6]) {
    ctx.beginPath()
    ctx.arc(x + size * f, y + size * 0.57, size * 0.025, 0, Math.PI * 2)
    ctx.fill()
  }
}

/**
 * Draw one frame of the conversation video composition. Exported for
 * conformance/visual tests; the recorder calls it on a 15 fps timer.
 */
export function drawCompositionFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  composition: RecordingComposition,
  startedAt: number,
  now: number,
): void {
  const elapsed = Math.max(0, now - startedAt)
  // Background: warm dark pub gradient + subtle wood lines.
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, '#1e1713')
  bg.addColorStop(0.55, '#17120f')
  bg.addColorStop(1, '#120e0b')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)
  ctx.save()
  ctx.globalAlpha = 0.18
  ctx.strokeStyle = '#3b2a1e'
  ctx.lineWidth = 1
  for (let y = 0; y < height; y += 46) {
    ctx.beginPath()
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(width, y + 0.5)
    ctx.stroke()
  }
  ctx.restore()
  const glow = ctx.createRadialGradient(width * 0.16, 0, 0, width * 0.16, 0, width * 0.7)
  glow.addColorStop(0, 'rgba(212,164,95,0.14)')
  glow.addColorStop(1, 'rgba(212,164,95,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, width, height)

  // Header
  drawBrandMark(ctx, 48, 36, 68)
  ctx.fillStyle = '#f4ead9'
  ctx.font = '700 34px Georgia, "Times New Roman", serif'
  ctx.textBaseline = 'middle'
  ctx.fillText('Nostr Pub', 132, 58)
  ctx.fillStyle = '#ac9a84'
  ctx.font = '500 16px Arial, sans-serif'
  ctx.fillText('Your place to meet, hang out and talk. Powered by Nostr.', 133, 86)

  const title = fitText(ctx, composition.title || 'Audio conversation', width * 0.5)
  ctx.fillStyle = '#f4ead9'
  ctx.font = '700 26px Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(title, width / 2, 56)

  // Recording indicator pill
  const recX = width - 248
  const recY = 28
  roundedRect(ctx, recX, recY, 200, 52, 26)
  ctx.fillStyle = 'rgba(217,122,108,0.16)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(217,122,108,0.55)'
  ctx.lineWidth = 1.5
  ctx.stroke()
  const pulse = 0.55 + 0.45 * Math.sin(elapsed / 420)
  ctx.fillStyle = `rgba(217,122,108,${pulse.toFixed(3)})`
  ctx.beginPath()
  ctx.arc(recX + 28, recY + 26, 7, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#f0c6bf'
  ctx.font = '700 17px Arial, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`REC ${formatRecordingDuration(elapsed)}`, recX + 46, recY + 27)
  ctx.textAlign = 'left'

  // Participants selection/layout (keep active speakers visible even in large rooms).
  const all = composition.participants ?? []
  const active = all.filter((p) => p.speaking)
  const selected: RecordingCompositionParticipant[] = []
  for (const p of [...active, ...all]) {
    if (selected.length >= 9) break
    if (!selected.some((s) => s.pubkey === p.pubkey)) selected.push(p)
  }
  const overflow = Math.max(0, all.length - selected.length)
  const areaX = 48
  const areaY = 132
  const areaW = width - 96
  const areaH = height - 194

  if (!selected.length) {
    roundedRect(ctx, areaX, areaY, areaW, areaH, 22)
    ctx.fillStyle = 'rgba(35,27,22,0.82)'
    ctx.fill()
    ctx.strokeStyle = 'rgba(235,213,186,0.16)'
    ctx.stroke()
    ctx.fillStyle = '#d8c9b8'
    ctx.font = '600 26px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('Waiting for participants to join…', width / 2, areaY + areaH / 2)
    ctx.textAlign = 'left'
  } else {
    const count = selected.length
    const cols = count === 1 ? 1 : count <= 4 ? 2 : 3
    const rows = Math.ceil(count / cols)
    const gap = 18
    const cardW = (areaW - gap * (cols - 1)) / cols
    const cardH = (areaH - gap * (rows - 1)) / rows
    selected.forEach((participant, index) => {
      const col = index % cols
      const row = Math.floor(index / cols)
      const x = areaX + col * (cardW + gap)
      const y = areaY + row * (cardH + gap)
      const speaking = participant.speaking
      roundedRect(ctx, x, y, cardW, cardH, 18)
      ctx.fillStyle = speaking ? 'rgba(52,39,29,0.96)' : 'rgba(35,27,22,0.90)'
      ctx.fill()
      ctx.lineWidth = speaking ? 4 : 1.5
      ctx.strokeStyle = speaking ? '#e0b36d' : 'rgba(235,213,186,0.16)'
      ctx.stroke()
      const media = participant.video
      const hasVideo = !!media && media.width > 0 && media.height > 0
      if (speaking && !hasVideo) {
        const halo = ctx.createRadialGradient(x + cardW / 2, y + cardH * 0.36, 0, x + cardW / 2, y + cardH * 0.36, cardW * 0.6)
        halo.addColorStop(0, 'rgba(224,179,109,0.18)')
        halo.addColorStop(1, 'rgba(224,179,109,0)')
        ctx.fillStyle = halo
        roundedRect(ctx, x, y, cardW, cardH, 18)
        ctx.fill()
      }
      const centerX = x + cardW / 2
      if (hasVideo && media) {
        ctx.save()
        roundedRect(ctx, x, y, cardW, cardH, 18)
        ctx.clip()
        ctx.fillStyle = '#120e0b'
        ctx.fillRect(x, y, cardW, cardH)
        const scale =
          media.kind === 'camera' ? Math.max(cardW / media.width, cardH / media.height) : Math.min(cardW / media.width, cardH / media.height)
        const drawW = media.width * scale
        const drawH = media.height * scale
        try {
          ctx.drawImage(media.image, x + (cardW - drawW) / 2, y + (cardH - drawH) / 2, drawW, drawH)
        } catch {
          /* image not ready yet */
        }
        const shade = ctx.createLinearGradient(0, y + cardH * 0.4, 0, y + cardH)
        shade.addColorStop(0, 'rgba(18,14,11,0)')
        shade.addColorStop(1, 'rgba(18,14,11,0.96)')
        ctx.fillStyle = shade
        ctx.fillRect(x, y, cardW, cardH)
        ctx.restore()
        roundedRect(ctx, x, y, cardW, cardH, 18)
        ctx.lineWidth = speaking ? 4 : 1.5
        ctx.strokeStyle = speaking ? '#e0b36d' : 'rgba(235,213,186,0.16)'
        ctx.stroke()
      } else {
        const avatarR = Math.max(26, Math.min(cardW, cardH) * 0.18)
        const centerY = y + cardH * 0.36
        const hue = pubkeyHue(participant.pubkey)
        ctx.fillStyle = `hsl(${hue} 34% 30%)`
        ctx.beginPath()
        ctx.arc(centerX, centerY, avatarR, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = speaking ? '#e0b36d' : 'rgba(244,234,217,0.22)'
        ctx.lineWidth = speaking ? 3 : 1.5
        ctx.stroke()
        ctx.fillStyle = '#f7e7cc'
        ctx.font = `800 ${Math.round(avatarR * 0.72)}px Arial, sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(initials(participant.name), centerX, centerY + 1)
      }
      const nameY = hasVideo
        ? y + cardH - 72
        : y + cardH * 0.36 + Math.max(26, Math.min(cardW, cardH) * 0.18) + Math.max(22, cardH * 0.1)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#f4ead9'
      ctx.font = `700 ${Math.max(15, Math.min(22, cardW * 0.065))}px Arial, sans-serif`
      ctx.fillText(fitText(ctx, participant.name || 'Guest', cardW - 28), centerX, nameY)

      const roleLabel =
        participant.role === 'creator'
          ? 'HOST'
          : participant.role === 'moderator'
            ? 'MODERATOR'
            : participant.role === 'speaker'
              ? 'SPEAKER'
              : 'LISTENER'
      const pillText = `${roleLabel}${participant.self ? ' · YOU' : ''}`
      ctx.font = '700 11px Arial, sans-serif'
      const pillW = Math.min(cardW - 36, ctx.measureText(pillText).width + 22)
      const pillY = hasVideo ? nameY + 24 : nameY + Math.max(20, cardH * 0.085)
      roundedRect(ctx, centerX - pillW / 2, pillY - 11, pillW, 22, 11)
      ctx.fillStyle =
        participant.role === 'creator'
          ? 'rgba(224,179,109,0.2)'
          : participant.role === 'moderator'
            ? 'rgba(127,168,160,0.2)'
            : participant.role === 'speaker'
              ? 'rgba(143,184,138,0.18)'
              : 'rgba(235,213,186,0.08)'
      ctx.fill()
      ctx.fillStyle = '#f6ead8'
      ctx.fillText(pillText, centerX, pillY + 1)

      const statusY = hasVideo ? Math.min(y + cardH - 18, pillY + 24) : pillY + Math.max(24, cardH * 0.09)
      ctx.font = '600 12px Arial, sans-serif'
      ctx.fillStyle = speaking ? '#e0b36d' : '#ac9a84'
      const status = speaking
        ? 'Speaking'
        : participant.micEnabled
          ? participant.transmitting
            ? 'Microphone active'
            : 'Mic on · not speaking'
          : 'Mic off'
      ctx.fillText(status, centerX, statusY + 1)
      if (speaking) {
        // subtle voice bars next to status
        const bars = 4
        const barGap = 5
        const barBase = statusY + 13
        for (let b = 0; b < bars; b++) {
          const wave = 0.55 + 0.45 * Math.sin(elapsed / 160 + b * 1.7 + index)
          const bh = 4 + wave * 10
          ctx.fillStyle = '#e0b36d'
          ctx.fillRect(centerX - ((bars * barGap) / 2) + b * barGap, barBase - bh, 3, bh)
        }
      }
    })
    if (overflow > 0) {
      ctx.fillStyle = '#ac9a84'
      ctx.font = '600 15px Arial, sans-serif'
      ctx.textAlign = 'right'
      ctx.fillText(`+${overflow} more participant${overflow === 1 ? '' : 's'}`, width - 56, height - 48)
      ctx.textAlign = 'left'
    }
  }

  // Footer
  ctx.fillStyle = '#7d6b59'
  ctx.font = '500 14px Arial, sans-serif'
  const listeners = all.filter((p) => p.role === 'listener').length
  const speakers = all.length - listeners
  const hostName = composition.hostName ? fitText(ctx, composition.hostName, 280) : ''
  ctx.fillText(
    `Host ${hostName || '—'} · ${speakers} speaker${speakers === 1 ? '' : 's'} · ${listeners} listener${listeners === 1 ? '' : 's'}`,
    52,
    height - 48,
  )
  ctx.textAlign = 'right'
  ctx.fillText(new Date(now).toLocaleString(), width - 52, height - 48)
  ctx.textAlign = 'left'
  // accent bottom hairline
  ctx.fillStyle = 'rgba(224,179,109,0.45)'
  ctx.fillRect(48, height - 22, width - 96, 2)
}

export class ConversationRecorder {
  readonly state: RecorderUiState

  private readonly getComposition: () => RecordingComposition
  private readonly appVersion: string
  private mediaRecorder: MediaRecorder | null = null
  private mediaStream: MediaStream | null = null
  private audioContext: AudioContext | null = null
  private mixInput: GainNode | null = null
  private compressor: DynamicsCompressorNode | null = null
  private limiter: DynamicsCompressorNode | null = null
  private destination: MediaStreamAudioDestinationNode | null = null
  private canvas: HTMLCanvasElement | null = null
  private canvasCtx: CanvasRenderingContext2D | null = null
  private videoTrack: MediaStreamTrack | null = null
  private audioTrack: MediaStreamTrack | null = null
  private chunks: Blob[] = []
  private streamPlayouts = new Map<string, StreamPlayout>()
  private drawTimer: ReturnType<typeof setInterval> | null = null
  private durationTimer: ReturnType<typeof setInterval> | null = null
  private stopPromise: Promise<RecordingResult | null> | null = null
  private resolveStop: ((result: RecordingResult | null) => void) | null = null
  private processing = false
  private historyLoaded = false
  private loadingHistory: Promise<void> | null = null

  constructor(getComposition: () => RecordingComposition, appVersion = '0.0.0') {
    this.getComposition = getComposition
    this.appVersion = appVersion
    this.state = reactive<RecorderUiState>({
      status: 'idle',
      recordingId: null,
      startedAt: null,
      durationMs: 0,
      error: null,
      warning: null,
      mimeType: null,
      result: null,
      history: [],
    })
  }

  get active(): boolean {
    return ['requesting_permissions', 'recording', 'stopping', 'processing'].includes(this.state.status)
  }

  /** Load previous local recordings (metadata + blob) from IndexedDB once. */
  async loadStoredHistory(): Promise<void> {
    if (this.historyLoaded) return
    if (this.loadingHistory) return this.loadingHistory
    this.loadingHistory = (async () => {
      const rows = await loadStoredRecordings()
      const existing = new Set<string>([
        ...(this.state.result ? [this.state.result.id] : []),
        ...this.state.history.map((r) => r.id),
      ])
      const hydrated: RecordingResult[] = []
      for (const row of rows) {
        if (existing.has(row.id)) continue
        let url = ''
        try {
          url = URL.createObjectURL(row.blob)
        } catch {
          continue
        }
        hydrated.push(
          markRaw({
            id: row.id,
            name: row.name,
            createdAt: row.createdAt,
            durationMs: row.durationMs,
            sizeBytes: row.sizeBytes,
            mimeType: row.mimeType,
            blob: row.blob,
            url,
            roomTitle: row.roomTitle,
            conversationId: row.conversationId,
            participants: row.participants,
            appVersion: row.appVersion,
            persistedLocally: true,
          }),
        )
      }
      const merged = [...this.state.history, ...hydrated]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_LOCAL_HISTORY)
      this.state.history.splice(0, this.state.history.length, ...merged)
      this.historyLoaded = true
    })().finally(() => {
      this.loadingHistory = null
    })
    return this.loadingHistory
  }

  async start(options: { recordingId?: string } = {}): Promise<string> {
    if (this.active) throw new Error('A recording is already active')
    await this.loadStoredHistory().catch(() => undefined)
    if (this.state.result) {
      this.state.history.unshift(this.state.result)
      this.state.result = null
    }
    this.state.error = null
    this.state.warning = null
    this.state.status = 'requesting_permissions'
    this.state.durationMs = 0
    this.state.startedAt = null
    const mimeType = pickSupportedMp4MimeType()
    if (!mimeType) {
      this.state.status = 'failed'
      this.state.error =
        'This browser cannot encode MP4 video (MediaRecorder MP4/H.264/Opus support is required). Try Chrome, Edge or the bundled Android app.'
      throw new Error(this.state.error)
    }
    this.state.mimeType = mimeType
    const recordingId = options.recordingId ?? newRecordingId()
    try {
      await this.setupPipeline(mimeType, recordingId)
      const stopPromise = new Promise<RecordingResult | null>((resolve) => {
        this.resolveStop = resolve
      })
      this.stopPromise = stopPromise
      this.state.recordingId = recordingId
      this.state.startedAt = Date.now()
      this.state.status = 'recording'
      this.mediaRecorder?.start(500)
      this.drawTimer = setInterval(() => this.drawNow(), Math.round(1000 / RECORDING_FPS))
      this.durationTimer = setInterval(() => {
        if (this.state.startedAt && this.state.status === 'recording') {
          this.state.durationMs = Date.now() - this.state.startedAt
        }
      }, 250)
      this.drawNow()
      return recordingId
    } catch (err) {
      this.fail(err instanceof Error ? err.message : 'Could not start recording')
      throw err
    }
  }

  private async setupPipeline(mimeType: string, _recordingId: string): Promise<void> {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) throw new Error('Web Audio API is unavailable — recording requires a modern browser')
    const ctx = new Ctor({ latencyHint: 'interactive' })
    this.audioContext = ctx
    if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined)
    this.mixInput = ctx.createGain()
    this.mixInput.gain.value = 0.85
    this.compressor = ctx.createDynamicsCompressor()
    this.compressor.threshold.value = -18
    this.compressor.knee.value = 24
    this.compressor.ratio.value = 6
    this.compressor.attack.value = 0.004
    this.compressor.release.value = 0.25
    this.mixInput.connect(this.compressor)
    // Final safety limiter keeps summed speakers from clipping.
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -3
    limiter.knee.value = 2
    limiter.ratio.value = 20
    limiter.attack.value = 0.001
    limiter.release.value = 0.08
    this.destination = ctx.createMediaStreamDestination()
    this.compressor.connect(limiter)
    limiter.connect(this.destination)
    // Silent keep-alive node so Web Audio keeps pulling the graph without any live feedback.
    const muted = ctx.createGain()
    muted.gain.value = 0
    limiter.connect(muted)
    muted.connect(ctx.destination)
    this.limiter = limiter

    const canvas = document.createElement('canvas')
    canvas.width = RECORDING_VIDEO_WIDTH
    canvas.height = RECORDING_VIDEO_HEIGHT
    const canvasCtx = canvas.getContext('2d')
    if (!canvasCtx) throw new Error('Canvas 2D is unavailable for recording composition')
    this.canvas = canvas
    this.canvasCtx = canvasCtx
    drawCompositionFrame(canvasCtx, canvas.width, canvas.height, this.getComposition(), Date.now(), Date.now())
    if (typeof canvas.captureStream !== 'function') {
      throw new Error('Canvas captureStream is unsupported by this browser')
    }
    const videoStream = canvas.captureStream(RECORDING_FPS)
    this.videoTrack = videoStream.getVideoTracks()[0] ?? null
    if (!this.videoTrack) throw new Error('Could not create recording video track')
    this.audioTrack = this.destination.stream.getAudioTracks()[0] ?? null
    if (!this.audioTrack) throw new Error('Could not create recording audio track')
    this.mediaStream = new MediaStream([this.videoTrack, this.audioTrack])
    this.chunks = []
    const recorder = new MediaRecorder(this.mediaStream, {
      mimeType,
      videoBitsPerSecond: 1_500_000,
      audioBitsPerSecond: 96_000,
    })
    this.mediaRecorder = recorder
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.chunks.push(ev.data)
    }
    recorder.onerror = (ev) => {
      const message =
        (ev as unknown as { error?: { message?: string } }).error?.message || 'MediaRecorder encoding failed'
      this.state.error = message
      if (!this.processing) this.fail(message)
    }
    recorder.onstop = () => {
      void this.finalizeRecording()
    }
  }

  private drawNow(): void {
    if (!this.canvasCtx || !this.canvas || !this.state.startedAt) return
    drawCompositionFrame(
      this.canvasCtx,
      this.canvas.width,
      this.canvas.height,
      this.getComposition(),
      this.state.startedAt,
      Date.now(),
    )
  }

  /** Feed a PCM frame from a participant (local or decrypted remote). */
  pushFrame(streamId: string, pcm: Int16Array): void {
    if (this.state.status !== 'recording') return
    const ctx = this.audioContext
    const mixInput = this.mixInput
    if (!ctx || !mixInput || !pcm.length) return
    const key = streamId.toLowerCase()
    let playout = this.streamPlayouts.get(key)
    if (!playout) {
      const gain = ctx.createGain()
      // Sensible per-participant headroom; compressor handles simultaneous speakers / clipping.
      gain.gain.value = 0.62
      gain.connect(mixInput)
      playout = { gain, nextTime: 0, sources: new Set() }
      this.streamPlayouts.set(key, playout)
    }
    const buffer = ctx.createBuffer(1, pcm.length, AUDIO_SAMPLE_RATE)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) channel[i] = Math.max(-1, Math.min(1, pcm[i] / 32768))
    const now = ctx.currentTime
    let startAt = playout.nextTime > 0 ? Math.max(playout.nextTime, now + 0.015) : now + 0.04
    if (startAt > now + 0.65) {
      // Drop excess backlog rather than accumulating unplayable delay.
      playout.nextTime = now + 0.04
      startAt = playout.nextTime
    }
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(playout.gain)
    const state = playout
    source.onended = () => {
      state.sources.delete(source)
      try {
        source.disconnect()
      } catch {
        /* ignore */
      }
    }
    state.sources.add(source)
    state.nextTime = startAt + buffer.duration
    try {
      source.start(startAt)
    } catch {
      state.sources.delete(source)
    }
    if (state.sources.size > 24) {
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
  }

  async stop(options: { warning?: string } = {}): Promise<RecordingResult | null> {
    if (this.state.status !== 'recording') {
      if (this.state.status === 'stopping' || this.state.status === 'processing') return this.stopPromise
      if (this.state.status === 'completed') return this.state.result
      throw new Error('No active recording to stop')
    }
    this.state.status = 'stopping'
    this.state.warning = options.warning ?? null
    if (this.state.startedAt) this.state.durationMs = Date.now() - this.state.startedAt
    this.stopTimers()
    const recorder = this.mediaRecorder
    if (!recorder || recorder.state === 'inactive') {
      this.fail('Recording encoder was not active')
      return null
    }
    try {
      recorder.stop()
    } catch (err) {
      this.fail(err instanceof Error ? err.message : 'Could not stop recording')
      return null
    }
    return await (this.stopPromise ?? Promise.resolve(null))
  }

  private async finalizeRecording(): Promise<void> {
    if (this.processing || this.state.status === 'failed') return
    this.processing = true
    this.state.status = 'processing'
    this.stopTimers()
    try {
      const chunks = this.chunks.slice()
      this.chunks = []
      if (!chunks.length) throw new Error('Recording produced no media data')
      const mimeType = this.state.mimeType ?? 'video/mp4'
      const blob = new Blob(chunks, { type: mimeType })
      const validMp4 = await isMp4FtypBlob(blob)
      if (!validMp4) throw new Error('Recorder output was not a valid MP4 container (missing ftyp header)')
      const createdAt = this.state.startedAt ?? Date.now()
      const durationMs = Math.max(0, (this.state.durationMs || Date.now() - createdAt))
      const composition = this.getComposition()
      const pad = (n: number) => String(n).padStart(2, '0')
      const date = new Date(createdAt)
      const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}`
      const safeTitle = (composition.title || 'conversation')
        .replace(/[^a-zA-Z0-9 _-]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60) || 'conversation'
      const result: RecordingResult = markRaw({
        id: this.state.recordingId ?? newRecordingId(),
        name: `Nostr Pub - ${safeTitle} - ${stamp}.mp4`,
        createdAt,
        durationMs,
        sizeBytes: blob.size,
        mimeType: blob.type || mimeType,
        blob,
        url: URL.createObjectURL(blob),
        roomTitle: composition.title || 'Audio conversation',
        conversationId: composition.conversationId,
        participants: composition.participants.map((p) => ({ pubkey: p.pubkey, name: p.name, role: p.role })),
        appVersion: this.appVersion,
        persistedLocally: false,
      })
      this.cleanupPipeline()
      this.state.result = result
      this.state.status = 'completed'
      this.state.durationMs = durationMs
      this.resolveStop?.(result)
      this.resolveStop = null
      // Persist the real MP4 blob in local IndexedDB history (best effort if quota/storage is unavailable).
      void saveStoredRecording(result).then((saved) => {
        result.persistedLocally = saved
        if (saved) {
          void pruneStoredRecordings([
            result.id,
            ...this.state.history.slice(0, MAX_LOCAL_HISTORY - 1).map((r) => r.id),
          ].slice(0, MAX_LOCAL_HISTORY))
        }
      })
    } catch (err) {
      this.fail(err instanceof Error ? err.message : 'MP4 export failed')
    } finally {
      this.processing = false
    }
  }

  private stopTimers(): void {
    if (this.drawTimer) clearInterval(this.drawTimer)
    if (this.durationTimer) clearInterval(this.durationTimer)
    this.drawTimer = null
    this.durationTimer = null
  }

  private cleanupPipeline(): void {
    this.stopTimers()
    for (const playout of this.streamPlayouts.values()) {
      for (const source of playout.sources) {
        try {
          source.stop()
        } catch {
          /* ignore */
        }
      }
      try {
        playout.gain.disconnect()
      } catch {
        /* ignore */
      }
    }
    this.streamPlayouts.clear()
    try {
      this.videoTrack?.stop()
    } catch {
      /* ignore */
    }
    try {
      this.audioTrack?.stop()
    } catch {
      /* ignore */
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop()
        } catch {
          /* ignore */
        }
      }
    }
    this.videoTrack = null
    this.audioTrack = null
    this.mediaStream = null
    this.mediaRecorder = null
    try {
      this.mixInput?.disconnect()
    } catch {
      /* ignore */
    }
    try {
      this.compressor?.disconnect()
    } catch {
      /* ignore */
    }
    this.mixInput = null
    try {
      this.limiter?.disconnect()
    } catch {
      /* ignore */
    }
    this.compressor = null
    this.limiter = null
    this.destination = null
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined)
      this.audioContext = null
    }
    this.canvas = null
    this.canvasCtx = null
  }

  private fail(message: string): void {
    this.state.error = message
    this.state.status = 'failed'
    this.state.warning = null
    this.cleanupPipeline()
    this.resolveStop?.(null)
    this.resolveStop = null
  }

  /** Reset a failed/completed state for a retry while keeping previous result history. */
  resetForRetry(): void {
    if (this.active) return
    if (this.state.result) {
      this.state.history.unshift(this.state.result)
      this.state.result = null
    }
    this.state.status = 'idle'
    this.state.error = null
    this.state.warning = null
    this.state.recordingId = null
    this.state.startedAt = null
    this.state.durationMs = 0
  }

  deleteRecording(id: string): boolean {
    void deleteStoredRecording(id)
    if (this.state.result?.id === id) {
      URL.revokeObjectURL(this.state.result.url)
      this.state.result = null
      if (this.state.status === 'completed') this.state.status = 'idle'
      this.state.durationMs = 0
      return true
    }
    const idx = this.state.history.findIndex((r) => r.id === id)
    if (idx < 0) return false
    URL.revokeObjectURL(this.state.history[idx].url)
    this.state.history.splice(idx, 1)
    return true
  }

  /** Archive the currently shown completed result into history (keeps its blob + URL). */
  archiveResult(): void {
    if (!this.state.result || this.active) return
    if (!this.state.history.some((r) => r.id === this.state.result?.id)) {
      this.state.history.unshift(this.state.result)
      if (this.state.history.length > MAX_LOCAL_HISTORY) this.state.history.splice(MAX_LOCAL_HISTORY)
    }
    this.state.result = null
    if (this.state.status === 'completed') this.state.status = 'idle'
    this.state.durationMs = 0
    this.state.warning = null
  }

  async share(result: RecordingResult): Promise<boolean> {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false
    const file = new File([result.blob], result.name, { type: result.mimeType || 'video/mp4' })
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) return false
    await navigator.share({ files: [file], title: result.name, text: `Nostr Pub conversation: ${result.roomTitle}` })
    return true
  }

  /** Discard an in-progress recording and clean up resources. */
  abort(): void {
    if (this.state.result && this.active) {
      // keep previous archived results only
    }
    this.stopTimers()
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.onstop = null
        this.mediaRecorder.stop()
      } catch {
        /* ignore */
      }
    }
    this.resolveStop?.(null)
    this.resolveStop = null
    this.stopPromise = null
    this.chunks = []
    this.cleanupPipeline()
    if (this.active || this.state.status === 'failed') {
      this.state.status = this.state.history.length || this.state.result ? 'completed' : 'idle'
    }
  }

  dispose(): void {
    this.abort()
    if (this.state.result) URL.revokeObjectURL(this.state.result.url)
    for (const item of this.state.history) URL.revokeObjectURL(item.url)
    this.state.result = null
    this.state.history.splice(0)
    this.state.status = 'idle'
    this.state.recordingId = null
    this.state.startedAt = null
    this.state.durationMs = 0
    this.state.error = null
    this.state.warning = null
  }
}
