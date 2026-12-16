import type { SlotName } from './types'

/** Resolve once ICE gathering completes or the timeout elapses (non-trickle ICE). */
export function completeIce(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>((resolve) => {
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      pc.removeEventListener('icegatheringstatechange', onStateChange)
      pc.removeEventListener('icecandidate', onCandidate)
      clearTimeout(timer)
      resolve()
    }
    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') finish()
    }
    const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
      if (!ev.candidate) finish()
    }
    const timer = window.setTimeout(finish, timeoutMs)
    pc.addEventListener('icegatheringstatechange', onStateChange)
    pc.addEventListener('icecandidate', onCandidate)
    if (pc.iceGatheringState === 'complete') finish()
  })
}

export function makePeerConnection(iceServers: RTCIceServer[]): RTCPeerConnection {
  const config: RTCConfiguration = {
    iceServers: iceServers.map((s) => ({ ...s })),
    bundlePolicy: 'max-bundle',
  }
  return new RTCPeerConnection(config)
}

function requireMediaDevices(): MediaDevices {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    throw new Error('Media devices require a secure context (HTTPS or localhost)')
  }
  return navigator.mediaDevices
}

/** Acquire a single local media track for one of the fixed slots. */
export async function acquireTrack(slot: SlotName): Promise<MediaStreamTrack> {
  const md = requireMediaDevices()
  let stream: MediaStream
  if (slot === 'mic') {
    stream = await md.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
  } else if (slot === 'cam') {
    stream = await md.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    })
  } else {
    stream = await md.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false })
  }
  const wantedKind = slot === 'mic' ? 'audio' : 'video'
  const tracks = wantedKind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks()
  const track = tracks[0]
  if (!track) {
    for (const t of stream.getTracks()) t.stop()
    throw new Error(`No ${wantedKind} track was returned by the device`)
  }
  // Stop any extra tracks the browser included (e.g. display audio).
  for (const t of stream.getTracks()) {
    if (t !== track) t.stop()
  }
  return track
}

export function stopTrack(track: MediaStreamTrack | null | undefined): void {
  if (!track) return
  try {
    track.stop()
  } catch {
    /* already stopped */
  }
}

export function safeStream(tracks: MediaStreamTrack[]): MediaStream {
  return new MediaStream(tracks)
}

/** Parse a TURN/STUN URL list typed by a user into RTCIceServer entries. */
export function parseIceServerLines(text: string): RTCIceServer[] {
  const out: RTCIceServer[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    // Allows: stun:host:port  |  turn:host:port|username|credential
    const [urlPart, username, ...rest] = line.split('|')
    const urls = urlPart
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean)
    if (!urls.length) continue
    const entry: RTCIceServer = { urls: urls.length === 1 ? urls[0] : urls }
    if (username) entry.username = username
    if (rest.length) entry.credential = rest.join('|')
    out.push(entry)
  }
  return out
}

export function iceServersToLines(servers: RTCIceServer[]): string {
  return servers
    .map((s) => {
      const urls = Array.isArray(s.urls) ? s.urls.join(',') : s.urls
      if (s.username || s.credential) return `${urls}|${s.username ?? ''}|${s.credential ?? ''}`
      return urls
    })
    .join('\n')
}
