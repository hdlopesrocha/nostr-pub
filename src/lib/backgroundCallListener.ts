/**
 * Lightweight headless mode for the Android foreground CallListenerService.
 *
 * Loaded with `?callListener=1` inside a hidden WebView. It starts only the
 * Nostr identity + NIP-04 messenger subscription (no Vue UI, stores, catalog or
 * escrow feeds), watches for fresh incoming call invitations, and forwards them
 * to the native Android ringtone/full-screen notification bridge. When the
 * caller cancels or the ring timeout elapses it cancels the native alert.
 */
import { watch } from 'vue'
import { nostr } from './nostr'
import { messengerService } from './messengerService'
import { TIMINGS } from './timings'

export function startBackgroundCallListener(): void {
  if (typeof window === 'undefined') return
  nostr.init()
  messengerService.start()

  const bridge = window.NostrHallAndroid
  const handledInvites = new Set<string>()
  let activeCallId = ''
  let activePeer = ''
  let cancelTimer: number | null = null

  const clearCancelTimer = (): void => {
    if (cancelTimer !== null) {
      window.clearTimeout(cancelTimer)
      cancelTimer = null
    }
  }

  const cancelAlert = (): void => {
    clearCancelTimer()
    if (!activeCallId) return
    const id = activeCallId
    activeCallId = ''
    activePeer = ''
    try {
      bridge?.cancelIncomingCall?.(id)
    } catch {
      /* native bridge unavailable */
    }
  }

  const scanIncomingCalls = (): void => {
    for (const message of messengerService.messages.value) {
      if (message.fromMe || message.kind !== 'invite' || !message.invite) continue
      const invite = message.invite
      if (invite.purpose !== 'call') continue
      if (handledInvites.has(message.id)) continue
      handledInvites.add(message.id)
      const created = invite.createdAt || message.ts
      if (Date.now() - created > TIMINGS.callRingTimeoutMs) continue
      const cancelled = messengerService.callSignals.value.some(
        (signal) =>
          !signal.fromMe &&
          signal.peerPubkey === invite.hostPubkey &&
          signal.signal.roomId === invite.roomId &&
          (signal.signal.status === 'cancelled' || signal.signal.status === 'ended'),
      )
      if (cancelled) continue
      if (activeCallId) {
        // Already ringing another call — tell this caller we are busy.
        void messengerService
          .sendCallSignal(invite.hostPubkey, {
            v: 1,
            type: 'call-signal',
            callId: invite.roomId,
            roomId: invite.roomId,
            status: 'busy',
            createdAt: Date.now(),
          })
          .catch(() => undefined)
        continue
      }
      const callerName =
        messengerService.contactFor(invite.hostPubkey)?.name || invite.hostName || 'Contact'
      const media = invite.media === 'audio' ? 'audio' : 'video'
      activeCallId = invite.roomId
      activePeer = invite.hostPubkey
      try {
        bridge?.showIncomingCall?.(activeCallId, callerName, media)
      } catch {
        /* native bridge unavailable */
      }
      const remaining = Math.max(500, created + TIMINGS.callRingTimeoutMs - Date.now())
      cancelTimer = window.setTimeout(() => {
        cancelTimer = null
        cancelAlert()
      }, remaining)
      break
    }
  }

  const scanCallSignals = (): void => {
    if (!activeCallId) return
    const ended = messengerService.callSignals.value.some(
      (signal) =>
        !signal.fromMe &&
        signal.peerPubkey === activePeer &&
        (signal.signal.roomId === activeCallId || signal.signal.callId === activeCallId) &&
        (signal.signal.status === 'cancelled' ||
          signal.signal.status === 'ended' ||
          signal.signal.status === 'declined' ||
          signal.signal.status === 'busy'),
    )
    if (ended) cancelAlert()
  }

  watch(() => messengerService.messages.value.length, scanIncomingCalls, { immediate: true })
  watch(() => messengerService.callSignals.value.length, scanCallSignals, { immediate: true })

  // Keep the background listener in sync if the user edits identity/relays/hashtag in the app.
  const readStorage = (key: string): string | null => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  let currentSecret = readStorage('nw.v1.secretKey') ?? ''
  let relaysRaw = readStorage('nw.v1.relays')
  let hashtagRaw = readStorage('nw.v1.hashtag')
  window.setInterval(() => {
    const secret = readStorage('nw.v1.secretKey') ?? ''
    if (secret && /^[0-9a-f]{64}$/.test(secret) && secret !== currentSecret) {
      currentSecret = secret
      cancelAlert()
      handledInvites.clear()
      try {
        nostr.importIdentity(secret)
      } catch {
        /* ignore invalid key */
      }
    }
    const nextRelaysRaw = readStorage('nw.v1.relays')
    if (nextRelaysRaw && nextRelaysRaw !== relaysRaw) {
      relaysRaw = nextRelaysRaw
      try {
        const parsed = JSON.parse(nextRelaysRaw)
        if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')) {
          nostr.setRelays(parsed)
          relaysRaw = readStorage('nw.v1.relays') ?? relaysRaw
        }
      } catch {
        /* ignore malformed localStorage while user edits settings */
      }
    }
    const nextHashtagRaw = readStorage('nw.v1.hashtag')
    if (nextHashtagRaw !== null && nextHashtagRaw !== hashtagRaw) {
      hashtagRaw = nextHashtagRaw
      try {
        const parsed = JSON.parse(nextHashtagRaw)
        if (typeof parsed === 'string') {
          nostr.setHashtag(parsed)
          hashtagRaw = readStorage('nw.v1.hashtag') ?? hashtagRaw
        }
      } catch {
        /* ignore malformed localStorage while user edits settings */
      }
    }
  }, 3000)

  window.__nostrHallBackgroundListener = true
}
