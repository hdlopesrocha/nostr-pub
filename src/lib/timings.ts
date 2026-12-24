/**
 * Protocol timings. Defaults are tuned for production; they can be overridden
 * through URL query parameters for testing/demos, e.g.
 *   ?renewMs=4000&offerTtl=20&answerTtl=12&iceMs=800&renegMs=6000
 */
function paramNum(name: string, fallback: number): number {
  if (typeof location === 'undefined') return fallback
  try {
    const raw = new URLSearchParams(location.search).get(name)
    if (!raw) return fallback
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : fallback
  } catch {
    return fallback
  }
}

function paramNonNegative(name: string, fallback: number): number {
  if (typeof location === 'undefined') return fallback
  try {
    const raw = new URLSearchParams(location.search).get(name)
    if (raw === null || raw === '') return fallback
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : fallback
  } catch {
    return fallback
  }
}

const offerTtlSec = Math.max(5, Math.floor(paramNum('offerTtl', 150)))
const answerTtlSec = Math.max(5, Math.floor(paramNum('answerTtl', 120)))

export const TIMINGS = {
  /** Lifetime advertised in the NIP-40 `expiration` tag of every open offer (seconds). */
  offerTtlSec,
  /** Lifetime of an answer event before relays/pruning may drop it (seconds). */
  answerTtlSec,
  /** How often the host republishes every open offer with a fresh expiration. */
  renewMs: paramNum('renewMs', 45_000),
  /** Maximum time to wait for ICE gathering before publishing SDP anyway. */
  iceGatherMs: paramNum('iceMs', 3000),
  /** How long a guest waits for the host to consume its answer (ms). */
  answerWaitMs: paramNum('answerWaitMs', Math.max(5000, Math.min(75_000, answerTtlSec * 750))),
  /** Maximum time to wait for a renegotiation answer before retrying/failing. */
  renegTimeoutMs: paramNum('renegMs', 10_000),
  /** Retry schedule (fractions of renegTimeoutMs) for renegotiation offers. */
  renegRetryFractions: [0.18, 0.4, 0.62],
  /** How long a disconnected peer gets to recover before being dropped. */
  disconnectGraceMs: 6000,
  /** How long a closing page waits for deletion requests (ms). */
  feedPruneMs: 1000,
  /** Optional delay between file chunks (ms) — 0 in production; handy for demos/tests of progress & cancel. */
  fileChunkDelayMs: paramNonNegative('fileChunkMs', 0),
  /**
   * Grace period (ms) after consuming a slot before the host starts ICE/DTLS for it.
   * Lets a competing guest that answered the same slot receive its rejection and
   * close its peer connection first (overlapping attempts on one offer can stall DTLS).
   */
  collisionGraceMs: paramNonNegative('collisionMs', 400),
  /** How long a 1:1 call rings before timing out (outgoing cancel / incoming screen dismiss). */
  callRingTimeoutMs: paramNum('callRingMs', 45_000),
  /** Minimum interval between live-location DM updates while sharing (ms). */
  locationIntervalMs: Math.max(250, paramNum('locMs', 5000)),
  /** Unique reporters needed to hide a store/product listing (override ?reportThreshold=). */
  reportThreshold: Math.max(1, Math.floor(paramNum('reportThreshold', 2))),
  /** Days without a store update before a single seller_inactive report hides it (?staleDays=). */
  reportStaleDays: paramNonNegative('staleDays', 30),
  /** Audio conversation presence heartbeat interval. */
  audioHeartbeatMs: Math.max(1000, paramNum('audioHeartbeatMs', 10_000)),
  /** Audio presence records older than this are considered offline. */
  audioPresenceTtlMs: Math.max(3000, paramNum('audioPresenceTtlMs', 32_000)),
  /** Time to allow a WebRTC audio-tree connection to establish before retrying/failing over. */
  audioConnectTimeoutMs: Math.max(2000, paramNum('audioConnectTimeoutMs', 12_000)),
  /** Maintenance interval for presence pruning, failover and reconnect checks. */
  audioMaintenanceMs: Math.max(500, paramNum('audioMaintenanceMs', 2500)),
  /** Per-packet forwarding TTL across the audio relay tree. */
  audioPacketTtl: Math.max(2, Math.min(16, Math.floor(paramNum('audioTtl', 8)))),
  /** Minimum time between Dating reports from one identity (override ?datingReportCooldownMs=). */
  datingReportCooldownMs: paramNonNegative('datingReportCooldownMs', 5000),
  /** Minimum time between Dating profile refreshes / discovery resyncs. */
  datingRefreshMs: paramNum('datingRefreshMs', 10_000),
}

export const LIMITS = {
  maxPoolSize: 6,
  defaultPoolSize: 3,
  maxChatLength: 4000,
  maxMessages: 300,
  maxEventIdsPerSlot: 8,
  maxHandledRenegs: 64,
  maxNameLength: 32,
}
