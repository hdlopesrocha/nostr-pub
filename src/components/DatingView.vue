<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  Clock,
  EyeOff,
  Flag,
  Heart,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  LockKeyhole,
  MapPin,
  MessageSquare,
  RefreshCw,
  Repeat,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  TriangleExclamationPoint,
  UserMinus,
  UserRound,
  Users,
  X,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import ProfileAvatar from './ProfileAvatar.vue'
import DatingModerationPanel from './DatingModerationPanel.vue'
import DatingProfileEditor from './DatingProfileEditor.vue'
import DatingReportModal from './DatingReportModal.vue'
import { datingService, type DatingDiscoveryItem, type DatingMatchView, type DatingMessage } from '../lib/datingService'
import {
  DATING_INBOX_LABELS,
  DATING_LIMITS,
  DATING_REPORT_STATUS_LABELS,
  DATING_VISIBILITY_LABELS,
  DATING_PHOTO_VISIBILITY_LABELS,
  compatibilitySummary,
  computeDatingCompatibility,
  defaultDatingPreferences,
  type DatingDiscoverableCard,
  type DatingInboxVisibility,
  type DatingInterestMode,
  type DatingPhotoEntry,
  type DatingReportCategory,
  type DatingSettings,
} from '../lib/datingProtocol'
import type { DatingEnforcementDecision } from '../lib/datingGovernance'
import { nostr } from '../lib/nostr'
import { profileService } from '../lib/profileService'
import { navigateToProfile, profileHref } from '../lib/profileNavigation'
import { npubEncode } from 'nostr-tools/nip19'
import { describeError, toast } from '../lib/ui'

type Tab = 'discover' | 'likes' | 'loves' | 'matches' | 'messages' | 'profile' | 'settings' | 'moderation'

const service = datingService
const activeTab = ref<Tab>('discover')
const actionError = ref('')
const actionBusy = ref('')

const profile = computed(() => service.profile.value)
const isModerator = computed(() => service.isModerator.value)
const loading = computed(() => service.loading.value)
const settings = computed(() => service.settings.value)

function shortHex(pk: string | null | undefined): string {
  if (!pk) return '—'
  return pk.length > 16 ? `${pk.slice(0, 8)}…${pk.slice(-4)}` : pk
}

function shortNpubHex(pk: string | null | undefined): string {
  if (!pk) return '—'
  try {
    const npub = npubEncode(pk)
    return npub.length > 18 ? `${npub.slice(0, 12)}…${npub.slice(-5)}` : npub
  } catch {
    return shortHex(pk)
  }
}

function formatWhen(ts: number | null | undefined): string {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function formatDate(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })
  } catch {
    return ''
  }
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function joinList(list: string[] | undefined): string {
  return (list ?? []).join(', ')
}

// ---------------------------------------------------------------------------
// Discovery & filters
// ---------------------------------------------------------------------------

const discoverQuery = ref('')
const discoverLimit = ref(12)
const showFilters = ref(false)

const filterDraft = reactive({
  ageMin: 18,
  ageMax: 99,
  maxDistanceKm: '' as string | number,
  locationQuery: '',
  languages: '',
  interests: '',
  hobbies: '',
  lifestyle: '',
  interestMode: 'any' as DatingInterestMode,
  minSharedInterests: 1,
  useGeo: false,
})

function loadFilterDraft(): void {
  const p = service.preferences.value
  filterDraft.ageMin = p.ageMin
  filterDraft.ageMax = p.ageMax
  filterDraft.maxDistanceKm = p.maxDistanceKm ?? ''
  filterDraft.locationQuery = p.locationQuery
  filterDraft.languages = joinList(p.languages)
  filterDraft.interests = joinList(p.interests)
  filterDraft.hobbies = joinList(p.hobbies)
  filterDraft.lifestyle = joinList(p.lifestyle)
  filterDraft.interestMode = p.interestMode
  filterDraft.minSharedInterests = p.minSharedInterests
  filterDraft.useGeo = p.useGeo
}

async function applyFilters(): Promise<void> {
  actionError.value = ''
  const ageMin = Math.max(18, Math.min(120, Math.floor(Number(filterDraft.ageMin) || 18)))
  const ageMax = Math.max(ageMin, Math.min(120, Math.floor(Number(filterDraft.ageMax) || 99)))
  let maxDistanceKm: number | null = null
  if (filterDraft.maxDistanceKm !== '' && filterDraft.maxDistanceKm !== null) {
    const parsed = Number(filterDraft.maxDistanceKm)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      actionError.value = 'Maximum distance must be a positive number of kilometres.'
      return
    }
    maxDistanceKm = Math.round(parsed)
  }
  try {
    await service.updatePreferences({
      ageMin,
      ageMax,
      maxDistanceKm,
      locationQuery: filterDraft.locationQuery.trim(),
      languages: splitList(filterDraft.languages),
      interests: splitList(filterDraft.interests),
      hobbies: splitList(filterDraft.hobbies),
      lifestyle: splitList(filterDraft.lifestyle),
      interestMode: filterDraft.interestMode,
      minSharedInterests: Math.max(1, Math.floor(Number(filterDraft.minSharedInterests) || 1)),
      useGeo: filterDraft.useGeo,
    })
    discoverLimit.value = 12
    loadFilterDraft()
    showFilters.value = false
    toast('Discovery filters saved to your self-encrypted Dating preferences.', 'success')
  } catch (err) {
    actionError.value = describeError(err)
  }
}

async function resetFilters(): Promise<void> {
  actionError.value = ''
  try {
    await service.updatePreferences(defaultDatingPreferences())
    discoverQuery.value = ''
    discoverLimit.value = 12
    loadFilterDraft()
    toast('Discovery filters reset.', 'info')
  } catch (err) {
    actionError.value = describeError(err)
  }
}

const activeFilterCount = computed(() => {
  const p = service.preferences.value
  let count = 0
  if (p.ageMin > 18 || p.ageMax < 99) count++
  if (p.maxDistanceKm !== null) count++
  if (p.locationQuery) count++
  if (p.languages.length) count++
  if (p.interests.length) count++
  if (p.hobbies.length) count++
  if (p.lifestyle.length) count++
  if (p.useGeo) count++
  return count
})

const discoverResult = computed(() => {
  void service.clock.value
  void service.cards.value
  void service.privateState.value
  void service.moderationState.value
  return service.discover({ query: discoverQuery.value, limit: discoverLimit.value, offset: 0 })
})

watch(discoverQuery, () => {
  discoverLimit.value = 12
})

// ---------------------------------------------------------------------------
// Photo caches (thumbnails / previews decrypted through the service)
// ---------------------------------------------------------------------------

const thumbCache = reactive<Record<string, string>>({})
const thumbLoading = reactive<Record<string, boolean>>({})
const previewCache = reactive<Record<string, string>>({})
const previewLoading = reactive<Record<string, boolean>>({})

function photoOfCard(card: DatingDiscoverableCard | null | undefined): DatingPhotoEntry | null {
  if (!card || !card.photos.length) return null
  const sorted = [...card.photos].sort((a, b) => a.order - b.order)
  return sorted.find((p) => p.main) ?? sorted[0] ?? null
}

function thumbKey(card: DatingDiscoverableCard, photo: DatingPhotoEntry): string {
  return `${card.pubkey}:${photo.id}`
}

function ensureThumb(card: DatingDiscoverableCard | null | undefined): void {
  if (!card) return
  const photo = photoOfCard(card)
  if (!photo) return
  const key = thumbKey(card, photo)
  if (thumbCache[key] || thumbLoading[key]) return
  thumbLoading[key] = true
  void service
    .getPhotoDataUrl(photo, 'thumb')
    .then((url) => {
      thumbCache[key] = url
    })
    .catch(() => undefined)
    .finally(() => {
      thumbLoading[key] = false
    })
}

function cardThumb(card: DatingDiscoverableCard | null | undefined): string {
  if (!card) return ''
  const photo = photoOfCard(card)
  return photo ? thumbCache[thumbKey(card, photo)] ?? '' : ''
}

function ensurePreview(card: DatingDiscoverableCard, photo: DatingPhotoEntry): void {
  const key = thumbKey(card, photo)
  if (previewCache[key] || previewLoading[key]) return
  previewLoading[key] = true
  void service
    .getPhotoDataUrl(photo, 'preview')
    .then((url) => {
      previewCache[key] = url
    })
    .catch(() => undefined)
    .finally(() => {
      previewLoading[key] = false
    })
}

watch(
  () => discoverResult.value.items.map((i) => `${i.card.pubkey}|${i.card.updatedAt}|${i.card.photos.length}`).join(','),
  () => {
    for (const item of discoverResult.value.items) ensureThumb(item.card)
  },
)

const discoveryItems = computed<DatingDiscoveryItem[]>(() => discoverResult.value.items)

// ---------------------------------------------------------------------------
// Profile detail modal
// ---------------------------------------------------------------------------

const detailPubkey = ref<string | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailPhotoIndex = ref(0)

const detailCard = computed(() => (detailPubkey.value ? service.getCard(detailPubkey.value) : null))
const detailPhotos = computed(() => {
  const card = detailCard.value
  if (!card) return []
  return [...card.photos].sort((a, b) => a.order - b.order)
})
const detailPhoto = computed(() => detailPhotos.value[detailPhotoIndex.value] ?? detailPhotos.value[0] ?? null)

watch(
  () => [detailCard.value, detailPhoto.value?.id] as const,
  () => {
    const card = detailCard.value
    const photo = detailPhoto.value
    if (card) ensureThumb(card)
    if (card && photo) ensurePreview(card, photo)
  },
)

const detailCompatibility = computed(() => {
  const card = detailCard.value
  if (!card) return null
  void service.privateState.value
  void service.preferences.value
  const result = computeDatingCompatibility({ profile: service.profile.value, preferences: service.preferences.value }, card)
  return { compatibility: result, compatibilitySummary: compatibilitySummary(result) }
})

function openPublicProfile(pubkey: string): void {
  navigateToProfile(pubkey)
}

async function openProfile(pubkey: string): Promise<void> {
  detailError.value = ''
  detailPhotoIndex.value = 0
  detailPubkey.value = pubkey.toLowerCase()
  const existing = service.getCard(pubkey)
  if (!existing) {
    detailLoading.value = true
    try {
      await service.fetchProfileCard(pubkey)
    } catch (err) {
      detailError.value = describeError(err)
    } finally {
      detailLoading.value = false
    }
  }
  if (!service.getCard(pubkey)) {
    detailError.value = detailError.value || 'This profile is hidden, unavailable or not published yet.'
  }
}

function closeDetail(): void {
  detailPubkey.value = null
  detailError.value = ''
}

async function likePubkey(pubkey: string): Promise<void> {
  actionError.value = ''
  actionBusy.value = `like:${pubkey}`
  try {
    const res = await service.like(pubkey)
    if (res.matched && res.match) {
      toast('It’s a mutual match! Encrypted match chat is ready.', 'success')
      closeDetail()
      selectedMatchId.value = res.match.matchId
      activeTab.value = 'messages'
      await service.markMatchRead(res.match.matchId)
    } else {
      toast('Love sent privately (NIP-44 encrypted).', 'success')
    }
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

async function passPubkey(pubkey: string): Promise<void> {
  actionError.value = ''
  actionBusy.value = `pass:${pubkey}`
  try {
    await service.pass(pubkey)
    if (detailPubkey.value === pubkey) closeDetail()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

async function blockPubkey(pubkey: string): Promise<void> {
  actionError.value = ''
  actionBusy.value = `block:${pubkey}`
  try {
    await service.block(pubkey)
    toast('Member blocked. They are removed from discovery and messaging.', 'success')
    if (detailPubkey.value === pubkey) closeDetail()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

// ---------------------------------------------------------------------------
// Received Loves (incoming)
// ---------------------------------------------------------------------------

const incomingLikesView = computed(() => {
  void service.clock.value
  void service.privateState.value
  void service.cards.value
  void service.moderationState.value
  return service.receivedLoves()
})

const incomingLikeCount = computed(() => {
  void service.clock.value
  void service.privateState.value
  void service.cards.value
  void service.moderationState.value
  return service.receivedLovesCount()
})

watch(
  () => incomingLikesView.value.map((l) => `${l.fromPubkey}|${l.card?.updatedAt ?? 0}|${l.matched}`).join(','),
  () => {
    for (const item of incomingLikesView.value) {
      if (item.card) ensureThumb(item.card)
      else if (!actionBusy.value) void service.fetchProfileCard(item.fromPubkey).catch(() => undefined)
    }
  },
  { immediate: true },
)

async function likeIncoming(pubkey: string): Promise<void> {
  await likePubkey(pubkey)
}

async function dismissIncoming(pubkey: string): Promise<void> {
  actionError.value = ''
  actionBusy.value = `dismiss:${pubkey}`
  try {
    await service.dismissIncomingLike(pubkey)
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

// ---------------------------------------------------------------------------
// My Loves (outgoing)
// ---------------------------------------------------------------------------

const lovesQuery = ref('')
const lovesSort = ref<'recent' | 'oldest'>('recent')
const lovesFilter = ref<'all' | 'matched' | 'unmatched'>('all')
const lovesLimit = ref(12)
const confirmRemoveLove = ref('')
let confirmRemoveLoveTimer: ReturnType<typeof setTimeout> | null = null

const outgoingLovesAll = computed(() => {
  void service.clock.value
  void service.privateState.value
  void service.cards.value
  void service.matches.value
  return service.outgoingLoves().map((item) => ({
    ...item,
    name: item.card?.displayName ?? profileService.displayName(item.peerPubkey, shortNpubHex(item.peerPubkey)),
    bio: item.card?.bio ?? '',
  }))
})

const outgoingLovesFiltered = computed(() => {
  const q = lovesQuery.value.trim().toLowerCase()
  let list = outgoingLovesAll.value.filter((item) => {
    if (lovesFilter.value === 'matched' && !item.matched) return false
    if (lovesFilter.value === 'unmatched' && item.matched) return false
    if (!q) return true
    return (
      item.name.toLowerCase().includes(q) ||
      item.bio.toLowerCase().includes(q) ||
      item.peerPubkey.toLowerCase().includes(q) ||
      shortNpubHex(item.peerPubkey).toLowerCase().includes(q)
    )
  })
  list = [...list].sort((a, b) =>
    lovesSort.value === 'recent'
      ? b.sentAt - a.sentAt || a.peerPubkey.localeCompare(b.peerPubkey)
      : a.sentAt - b.sentAt || a.peerPubkey.localeCompare(b.peerPubkey),
  )
  return list
})

const outgoingLovesView = computed(() => outgoingLovesFiltered.value.slice(0, lovesLimit.value))
const outgoingLovesHasMore = computed(() => outgoingLovesFiltered.value.length > outgoingLovesView.value.length)

watch(
  () => outgoingLovesAll.value.map((l) => `${l.peerPubkey}|${l.card?.updatedAt ?? 0}`).join(','),
  () => {
    const pks = outgoingLovesAll.value.map((l) => l.peerPubkey)
    if (pks.length) profileService.ensureProfiles(pks)
    for (const item of outgoingLovesAll.value) {
      if (item.card) ensureThumb(item.card)
      else void service.fetchProfileCard(item.peerPubkey).catch(() => undefined)
    }
  },
  { immediate: true },
)

watch([lovesQuery, lovesSort, lovesFilter], () => {
  lovesLimit.value = 12
})

async function removeOutgoingLove(pubkey: string): Promise<void> {
  if (confirmRemoveLove.value !== pubkey) {
    confirmRemoveLove.value = pubkey
    if (confirmRemoveLoveTimer) clearTimeout(confirmRemoveLoveTimer)
    confirmRemoveLoveTimer = setTimeout(() => {
      confirmRemoveLove.value = ''
      confirmRemoveLoveTimer = null
    }, 4500)
    return
  }
  confirmRemoveLove.value = ''
  if (confirmRemoveLoveTimer) clearTimeout(confirmRemoveLoveTimer)
  confirmRemoveLoveTimer = null
  actionError.value = ''
  actionBusy.value = `unlove:${pubkey}`
  try {
    const res = await service.unlike(pubkey)
    if (res.withdrawn) toast('Love removed. Existing matches and conversations were kept.', 'success')
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

// ---------------------------------------------------------------------------
// Matches & messages
// ---------------------------------------------------------------------------

const selectedMatchId = ref('')
const confirmAction = ref('')
const chatScroll = ref<HTMLElement | null>(null)
const messageText = ref('')
const messageAttachment = ref<{ name: string; mime: string; dataUrl: string; width?: number; height?: number } | null>(null)
const attachmentPreparing = ref(false)
const sendingMessage = ref(false)

const activeMatches = computed(() => {
  void service.clock.value
  void service.privateState.value
  void service.messages.value
  void service.moderationState.value
  void service.cards.value
  return service.matches.value
    .filter((m) => m.status === 'active')
    .map((m) => ({
      match: m,
      peerCard: m.peerCard ?? service.getCard(m.peerPubkey) ?? null,
      view: service.matchView(m.matchId),
    }))
})

const unmatchedMatches = computed(() => {
  void service.privateState.value
  return service.matches.value.filter((m) => m.status === 'unmatched')
})

const totalUnread = computed(() => {
  void service.messages.value
  void service.privateState.value
  let total = 0
  for (const m of service.matches.value) {
    if (m.status !== 'active') continue
    const view = service.matchView(m.matchId)
    if (view) total += view.unread
  }
  return total
})

watch(
  () => activeMatches.value.map((m) => `${m.match.peerPubkey}|${m.peerCard?.updatedAt ?? 0}`).join(','),
  () => {
    for (const item of activeMatches.value) {
      if (item.peerCard) ensureThumb(item.peerCard)
    }
  },
  { immediate: true },
)

const selectedMatchView = computed<DatingMatchView | null>(() => {
  void service.clock.value
  void service.messages.value
  void service.privateState.value
  void service.moderationState.value
  if (!selectedMatchId.value) return null
  return service.matchView(selectedMatchId.value)
})

const selectedMatchPeer = computed(() => {
  const view = selectedMatchView.value
  if (!view) return null
  return view.peerCard ?? service.getCard(view.match.peerPubkey) ?? null
})

const chatBlockedReason = computed(() => {
  const view = selectedMatchView.value
  if (!view) return ''
  if (view.blocked) return 'You blocked this member. Unblock them in Settings to communicate again.'
  if (view.enforcement?.removed) return 'This member’s Dating profile was removed by moderation.'
  if (view.enforcement?.suspended) return 'This member is temporarily suspended from Dating.'
  if (view.enforcement?.restricted) return 'This member is restricted by Dating moderation.'
  if (view.match.status !== 'active') return 'This match is no longer active.'
  const mine = service.myEnforcement()
  if (mine.removed || mine.suspended || mine.restricted) return `Your Dating account is restricted: ${mine.blockingReason}.`
  return ''
})

watch(
  () => [activeTab.value, activeMatches.value.map((m) => m.match.matchId).join(',')].join('|'),
  () => {
    if (activeTab.value !== 'messages') return
    const activeIds = service.matches.value.filter((m) => m.status === 'active').map((m) => m.matchId)
    if (!selectedMatchId.value || !activeIds.includes(selectedMatchId.value)) {
      selectedMatchId.value = activeIds[0] ?? ''
    }
    if (selectedMatchId.value) void service.markMatchRead(selectedMatchId.value).catch(() => undefined)
  },
  { immediate: true },
)

watch(
  () => selectedMatchView.value?.messages.map((m) => `${m.id}:${m.status}`).join(','),
  async () => {
    await nextTick()
    if (chatScroll.value) chatScroll.value.scrollTop = chatScroll.value.scrollHeight
  },
)

async function openChat(matchId: string): Promise<void> {
  selectedMatchId.value = matchId
  activeTab.value = 'messages'
  await service.markMatchRead(matchId).catch(() => undefined)
}

async function rotateKey(matchId: string): Promise<void> {
  actionError.value = ''
  actionBusy.value = `rotate:${matchId}`
  try {
    const epoch = await service.rotateMatchKey(matchId)
    toast(`Match key rotated to epoch ${epoch}. Future messages use the new key.`, 'success')
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

async function unmatch(matchId: string): Promise<void> {
  if (confirmAction.value !== `unmatch:${matchId}`) {
    confirmAction.value = `unmatch:${matchId}`
    return
  }
  confirmAction.value = ''
  actionError.value = ''
  actionBusy.value = `unmatch:${matchId}`
  try {
    await service.unmatch(matchId)
    toast('Unmatched. New messages are disabled for both participants.', 'success')
    if (selectedMatchId.value === matchId) selectedMatchId.value = ''
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = ''
  }
}

async function blockMatch(view: DatingMatchView): Promise<void> {
  const key = `block:${view.match.peerPubkey}`
  if (confirmAction.value !== key) {
    confirmAction.value = key
    return
  }
  confirmAction.value = ''
  await blockPubkey(view.match.peerPubkey)
}

async function attachMessageImage(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  actionError.value = ''
  attachmentPreparing.value = true
  try {
    messageAttachment.value = await service.prepareMessageImage(file)
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    attachmentPreparing.value = false
  }
}

async function sendChat(): Promise<void> {
  const view = selectedMatchView.value
  if (!view) return
  const text = messageText.value.trim()
  if (!text && !messageAttachment.value) return
  if (chatBlockedReason.value) {
    actionError.value = chatBlockedReason.value
    return
  }
  actionError.value = ''
  sendingMessage.value = true
  try {
    await service.sendMessage(view.match.matchId, text, messageAttachment.value ?? undefined)
    messageText.value = ''
    messageAttachment.value = null
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    sendingMessage.value = false
  }
}

function onChatKeydown(ev: KeyboardEvent): void {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault()
    void sendChat()
  }
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const reportTarget = ref<{
  pubkey: string
  name: string
  matchId?: string | null
  messages?: DatingMessage[]
} | null>(null)

function openReport(pubkey: string, name: string, matchId?: string | null, messages?: DatingMessage[]): void {
  reportTarget.value = { pubkey, name, matchId: matchId ?? null, messages: messages ?? [] }
  closeDetail()
}

// ---------------------------------------------------------------------------
// Settings, blocked, reports, appeals, trust configuration
// ---------------------------------------------------------------------------

const myEnforcement = computed(() => {
  void service.clock.value
  void service.moderationState.value
  return service.myEnforcement()
})

const myDecisions = computed(() => {
  void service.clock.value
  void service.moderationState.value
  return service.myModerationDecisions()
})

const myReports = computed(() => {
  void service.privateState.value
  void service.moderationState.value
  return service.myReports()
})

const myAppeals = computed(() => {
  void service.privateState.value
  void service.moderationState.value
  return service.myAppeals()
})

const blockedList = computed(() => {
  void service.privateState.value
  void service.cards.value
  return service.blocked.value.map((pk) => ({
    pubkey: pk,
    name: service.getCard(pk)?.displayName ?? shortNpubHex(pk),
  }))
})

watch(
  () => blockedList.value.map((b) => b.pubkey).join(','),
  () => {
    for (const b of blockedList.value) {
      const card = service.getCard(b.pubkey)
      if (card) ensureThumb(card)
    }
  },
  { immediate: true },
)

const appealDecisionId = ref('')
const appealText = ref('')
const appealEvidence = ref<Array<{ name: string; mime: string; dataUrl: string; kind: 'image' }>>([])
const appealBusy = ref(false)
const appealPreparing = ref(false)
const appealError = ref('')
const appealSuccess = ref('')

function startAppeal(decision: DatingEnforcementDecision): void {
  appealDecisionId.value = decision.eventId
  appealText.value = ''
  appealEvidence.value = []
  appealError.value = ''
  appealSuccess.value = ''
}

async function appealEvidencePicked(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (!files.length) return
  if (appealEvidence.value.length + files.length > DATING_LIMITS.maxEvidenceFiles) {
    appealError.value = `At most ${DATING_LIMITS.maxEvidenceFiles} appeal evidence images can be attached.`
    return
  }
  appealPreparing.value = true
  appealError.value = ''
  try {
    for (const file of files) {
      appealEvidence.value = [...appealEvidence.value, await service.prepareEvidenceUpload(file)]
    }
  } catch (err) {
    appealError.value = describeError(err)
  } finally {
    appealPreparing.value = false
  }
}

async function submitAppeal(): Promise<void> {
  if (!appealDecisionId.value || !appealText.value.trim()) {
    appealError.value = 'Explain why you are appealing this decision.'
    return
  }
  appealError.value = ''
  appealSuccess.value = ''
  appealBusy.value = true
  try {
    const result = await service.submitAppeal({
      targetDecisionEventId: appealDecisionId.value,
      explanation: appealText.value,
      evidenceFiles: appealEvidence.value,
    })
    appealSuccess.value = `Appeal ${result.appealId} submitted to active moderators.`
    appealText.value = ''
    appealEvidence.value = []
    appealDecisionId.value = ''
    toast('Appeal submitted confidentially to Dating moderators.', 'success')
  } catch (err) {
    appealError.value = describeError(err)
  } finally {
    appealBusy.value = false
  }
}

async function saveSetting<K extends keyof DatingSettings>(key: K, value: DatingSettings[K]): Promise<void> {
  actionError.value = ''
  try {
    await service.updateSettings({ [key]: value } as Partial<DatingSettings>)
    toast('Dating setting saved.', 'success')
  } catch (err) {
    actionError.value = describeError(err)
  }
}

async function unblock(pubkey: string): Promise<void> {
  actionError.value = ''
  try {
    await service.unblock(pubkey)
    toast('Unblocked.', 'success')
  } catch (err) {
    actionError.value = describeError(err)
  }
}

const rootsDraft = ref('')
const issuersDraft = ref('')
const trustError = ref('')
const trustSuccess = ref('')
const savingTrust = ref(false)

function loadTrustDrafts(): void {
  rootsDraft.value = service.trustedRoots.value.join('\n')
  issuersDraft.value = service.trustedAgeIssuers.value.join('\n')
}

async function saveRoots(): Promise<void> {
  trustError.value = ''
  trustSuccess.value = ''
  savingTrust.value = true
  try {
    const list = rootsDraft.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
    const roots = service.configureGovernanceRoots(list)
    trustSuccess.value = `Governance roots configured (${roots.length}). Moderator access re-evaluated.`
    loadTrustDrafts()
    toast('Dating governance roots updated locally.', 'success')
  } catch (err) {
    trustError.value = describeError(err)
  } finally {
    savingTrust.value = false
  }
}

function saveAgeIssuers(): void {
  trustError.value = ''
  trustSuccess.value = ''
  try {
    const list = issuersDraft.value.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    const issuers = service.configureAgeIssuers(list)
    trustSuccess.value = `Trusted age issuers configured (${issuers.length}). Profiles without a valid issuer credential will be rejected.`
    loadTrustDrafts()
    toast('Trusted age issuers updated locally.', 'success')
  } catch (err) {
    trustError.value = describeError(err)
  }
}

function setSettingsTabVisibility<K extends keyof DatingSettings>(key: K, ev: Event): void {
  const target = ev.target as HTMLInputElement | HTMLSelectElement
  if (target instanceof HTMLInputElement && target.type === 'checkbox') {
    void saveSetting(key, target.checked as DatingSettings[K])
  } else {
    void saveSetting(key, target.value as DatingSettings[K])
  }
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

const tabs = computed(() => {
  const list: Array<{ id: Tab; label: string; icon: unknown; badge?: number }> = [
    { id: 'discover', label: 'Discover', icon: Sparkles },
    { id: 'likes', label: 'Received Loves', icon: Heart, badge: incomingLikeCount.value || undefined },
    { id: 'loves', label: 'My Loves', icon: Heart, badge: outgoingLovesAll.value.length || undefined },
    { id: 'matches', label: 'Matches', icon: Users, badge: activeMatches.value.length || undefined },
    { id: 'messages', label: 'Messages', icon: MessageSquare, badge: totalUnread.value || undefined },
    { id: 'profile', label: 'My Profile', icon: UserRound },
    { id: 'settings', label: 'Settings', icon: Settings },
  ]
  if (isModerator.value) list.push({ id: 'moderation', label: 'Moderation', icon: ShieldCheck })
  return list
})

function selectTab(tab: Tab): void {
  actionError.value = ''
  activeTab.value = tab
}

watch(
  () => service.profile.value,
  (p, prev) => {
    if (!p && prev && activeTab.value !== 'settings' && activeTab.value !== 'profile') {
      activeTab.value = 'profile'
    }
  },
)

function parseDatingLocation(): void {
  try {
    const hash = location.hash
    if (!hash.startsWith('#/dating')) return
    const q = hash.indexOf('?')
    if (q < 0) return
    const params = new URLSearchParams(hash.slice(q + 1))
    const tabParam = params.get('tab')
    const valid: Tab[] = ['discover', 'likes', 'loves', 'matches', 'messages', 'profile', 'settings', 'moderation']
    if (tabParam && (valid as string[]).includes(tabParam) && (tabParam !== 'moderation' || isModerator.value)) {
      activeTab.value = tabParam as Tab
    }
    const matchParam = params.get('match')
    if (matchParam) {
      selectedMatchId.value = matchParam
      activeTab.value = 'messages'
    }
  } catch {
    /* ignore malformed hash */
  }
}

onMounted(() => {
  loadFilterDraft()
  loadTrustDrafts()
  parseDatingLocation()
  window.addEventListener('hashchange', parseDatingLocation)
  if (!service.profile.value) activeTab.value = 'profile'
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', parseDatingLocation)
  if (confirmRemoveLoveTimer) clearTimeout(confirmRemoveLoveTimer)
})

watch(isModerator, (value) => {
  if (!value && activeTab.value === 'moderation') {
    // Keep the moderation panel mounted so it renders the immediate access-denied state.
  }
})
</script>

<template>
  <div class="dating-view">
    <section class="dating-hero container">
      <div class="dating-hero-copy">
        <span class="eyebrow"><Heart :size="13" /> Privacy-first Dating on Nostr</span>
        <h1>Nostr Pub <span class="grad-text">Dating</span></h1>
        <p class="dating-lead">
          Meet people using your existing Nostr identity. Encrypted profiles, private likes, mutual matches,
          end-to-end match messages, and sealed reports handled by signed moderation governance — no central server
          and no separate account.
        </p>
        <div class="dating-trust-chips">
          <span class="badge badge-violet"><LockKeyhole :size="12" /> 18+ ZK age proof</span>
          <span class="badge badge-green"><MessageSquare :size="12" /> E2E match messages</span>
          <span class="badge badge-cyan"><Users :size="12" /> Serverless Nostr relays</span>
          <span class="badge badge-amber"><ShieldCheck :size="12" /> Signed moderation audit</span>
        </div>
      </div>
      <aside class="dating-hero-card panel">
        <div class="dating-hero-row">
          <span class="row-icon"><UserRound :size="16" /></span>
          <div>
            <strong>{{ profile ? profile.displayName : 'No Dating profile yet' }}</strong>
            <span v-if="profile">
              {{ DATING_VISIBILITY_LABELS[profile.visibility] }} · {{ profile.photos.length }} photo{{ profile.photos.length === 1 ? '' : 's' }}
            </span>
            <span v-else>Create a profile to start discovering and matching.</span>
          </div>
        </div>
        <div class="dating-hero-row">
          <span class="row-icon"><Heart :size="16" /></span>
          <div>
            <strong>{{ incomingLikeCount }} incoming like{{ incomingLikeCount === 1 ? '' : 's' }}</strong>
            <span>{{ activeMatches.length }} active match{{ activeMatches.length === 1 ? '' : 'es' }} · {{ totalUnread }} unread message{{ totalUnread === 1 ? '' : 's' }}</span>
          </div>
        </div>
        <div class="dating-hero-row">
          <span class="row-icon"><ShieldCheck :size="16" /></span>
          <div>
            <strong>{{ isModerator ? 'You are an active Dating moderator' : 'Member moderation' }}</strong>
            <span>
              {{ service.trustedRoots.value.length }} governance root{{ service.trustedRoots.value.length === 1 ? '' : 's' }} ·
              {{ service.trustedAgeIssuers.value.length ? `${service.trustedAgeIssuers.value.length} trusted age issuer(s)` : 'self-attested age proofs' }}
            </span>
          </div>
        </div>
        <div class="dating-hero-identity mono">{{ shortNpubHex(nostr.pubkey.value) }}</div>
      </aside>
    </section>

    <div class="container dating-shell">
      <div v-if="myEnforcement.removed || myEnforcement.suspended || myEnforcement.restricted" class="enforcement-banner" data-testid="dating-enforcement-banner">
        <TriangleExclamationPoint :size="18" />
        <div>
          <strong>{{ myEnforcement.blockingReason }}</strong>
          <p>
            <template v-if="myEnforcement.suspensionExpiresAt">Suspension ends {{ formatWhen(myEnforcement.suspensionExpiresAt) }}. </template>
            <template v-if="myEnforcement.restrictionExpiresAt">Restriction ends {{ formatWhen(myEnforcement.restrictionExpiresAt) }}. </template>
            <template v-if="!myEnforcement.restrictionExpiresAt && myEnforcement.restricted">Restriction has no expiry until reviewed. </template>
            Open Settings → Reports &amp; appeals to review the decision and appeal.
          </p>
        </div>
        <button type="button" class="btn btn-soft btn-sm" @click="selectTab('settings')">Open Settings</button>
      </div>

      <div v-if="actionError" class="dating-error" data-testid="dating-error">
        <TriangleExclamationPoint :size="16" />
        <span>{{ actionError }}</span>
        <button type="button" class="icon-btn" aria-label="Dismiss error" @click="actionError = ''"><X :size="14" /></button>
      </div>

      <nav class="dating-tabs" aria-label="Dating sections">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          class="dating-tab"
          :class="{ active: activeTab === tab.id }"
          :data-testid="`dating-tab-${tab.id}`"
          @click="selectTab(tab.id)"
        >
          <component :is="tab.icon" :size="15" />
          {{ tab.label }}
          <span v-if="tab.badge" class="tab-count">{{ tab.badge }}</span>
        </button>
        <span v-if="loading" class="dating-loading"><LoaderCircle :size="14" class="spin" /> Syncing signed Dating events…</span>
      </nav>

      <!-- Discover -->
      <section v-if="activeTab === 'discover'" class="dating-section" data-testid="dating-discover">
        <div v-if="!profile" class="panel onboarding-card">
          <Heart :size="24" />
          <h2>Meet someone new on Nostr</h2>
          <p>
            Browse encrypted Dating profiles with your existing Nostr identity, or create your own profile first to
            like, match and message. Your date of birth never leaves your self-encrypted state.
          </p>
          <button type="button" class="btn btn-primary" data-testid="dating-onboarding-create" @click="selectTab('profile')">
            <UserRound :size="15" /> Create your Dating profile
          </button>
        </div>

        <div class="discover-toolbar panel">
          <div class="search-box">
            <Search :size="16" />
            <input
              v-model="discoverQuery"
              class="input search-input"
              placeholder="Search interests, bio, location, occupation…"
              data-testid="dating-discover-search"
            />
            <button v-if="discoverQuery" type="button" class="icon-btn" aria-label="Clear search" @click="discoverQuery = ''">
              <X :size="14" />
            </button>
          </div>
          <button
            type="button"
            class="btn btn-outline btn-sm"
            :class="{ 'is-on': showFilters || activeFilterCount > 0 }"
            data-testid="dating-filters-toggle"
            @click="showFilters = !showFilters"
          >
            Filters
            <span v-if="activeFilterCount" class="filter-count">{{ activeFilterCount }}</span>
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="service.refresh()">
            <RefreshCw :size="14" :class="{ spin: loading }" /> Refresh
          </button>
        </div>

        <div v-if="showFilters" class="panel filter-panel" data-testid="dating-filter-panel">
          <div class="filter-grid">
            <div class="field">
              <label class="field-label" for="df-age-min">Minimum age</label>
              <input id="df-age-min" v-model.number="filterDraft.ageMin" class="input" type="number" min="18" max="99" />
            </div>
            <div class="field">
              <label class="field-label" for="df-age-max">Maximum age</label>
              <input id="df-age-max" v-model.number="filterDraft.ageMax" class="input" type="number" min="18" max="120" />
            </div>
            <div class="field">
              <label class="field-label" for="df-location">Location contains</label>
              <input id="df-location" v-model="filterDraft.locationQuery" class="input" placeholder="e.g. Lisbon" data-testid="dating-filter-location" />
            </div>
            <div class="field">
              <label class="field-label" for="df-max-distance">Max distance (km)</label>
              <input
                id="df-max-distance"
                v-model="filterDraft.maxDistanceKm"
                class="input"
                type="number"
                min="1"
                placeholder="Any distance"
                :disabled="!filterDraft.useGeo"
              />
            </div>
            <div class="field">
              <label class="field-label" for="df-languages">Languages (comma separated)</label>
              <input id="df-languages" v-model="filterDraft.languages" class="input" placeholder="English, Portuguese" />
            </div>
            <div class="field">
              <label class="field-label" for="df-interests">Interests (comma separated)</label>
              <input id="df-interests" v-model="filterDraft.interests" class="input" placeholder="music, hiking" data-testid="dating-filter-interests" />
            </div>
            <div class="field">
              <label class="field-label" for="df-hobbies">Hobbies (comma separated)</label>
              <input id="df-hobbies" v-model="filterDraft.hobbies" class="input" placeholder="photography, chess" />
            </div>
            <div class="field">
              <label class="field-label" for="df-lifestyle">Lifestyle (comma separated)</label>
              <input id="df-lifestyle" v-model="filterDraft.lifestyle" class="input" placeholder="non-smoker, active" />
            </div>
            <div class="field">
              <label class="field-label" for="df-interest-mode">Interest match mode</label>
              <select id="df-interest-mode" v-model="filterDraft.interestMode" class="select">
                <option value="any">Any shared interest</option>
                <option value="all">All selected interests</option>
                <option value="atLeast">At least a number of interests</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="df-min-shared">Minimum shared interests</label>
              <input
                id="df-min-shared"
                v-model.number="filterDraft.minSharedInterests"
                class="input"
                type="number"
                min="1"
                :disabled="filterDraft.interestMode !== 'atLeast'"
              />
            </div>
          </div>
          <label class="check-line">
            <input v-model="filterDraft.useGeo" type="checkbox" />
            Use my coarse approximate location for distance filtering (requires max distance and profile location)
          </label>
          <div class="filter-actions">
            <button type="button" class="btn btn-primary btn-sm" data-testid="dating-filter-apply" @click="applyFilters">
              <Check :size="14" /> Apply filters
            </button>
            <button type="button" class="btn btn-outline btn-sm" @click="resetFilters">Reset</button>
            <button type="button" class="btn btn-ghost btn-sm" @click="showFilters = false">Close</button>
          </div>
        </div>

        <div v-if="discoverResult.total > 0" class="discover-summary">
          <span>{{ discoverResult.total }} profile{{ discoverResult.total === 1 ? '' : 's' }} match your filters</span>
          <span class="muted small">Sorted by a simple shared-trait compatibility indicator — not a psychological assessment.</span>
        </div>

        <div v-if="discoveryItems.length" class="discover-grid" data-testid="dating-discover-grid">
          <article v-for="item in discoveryItems" :key="item.card.pubkey" class="dating-card panel" data-testid="dating-discover-card">
            <button type="button" class="card-photo-btn" :title="`Open ${item.card.displayName}'s public profile`" @click="openPublicProfile(item.card.pubkey)">
              <img v-if="cardThumb(item.card)" :src="cardThumb(item.card)" :alt="item.card.displayName" class="card-photo" />
              <span v-else class="card-photo placeholder"><UserRound :size="42" /></span>
              <span class="compat-badge">{{ item.compatibility.score }}% match</span>
            </button>
            <div class="card-body">
              <div class="card-title-row">
                <h3>{{ item.card.displayName }}<span v-if="item.card.age">, {{ item.card.age }}</span></h3>
                <span class="badge badge-green"><LockKeyhole :size="11" /> 18+ verified</span>
              </div>
              <span v-if="item.card.locationLabel || item.distanceKm !== null" class="card-meta">
                <MapPin :size="12" />
                {{ item.card.locationLabel || 'Approximate location' }}
                <template v-if="item.distanceKm !== null"> · ~{{ Math.round(item.distanceKm) }} km</template>
              </span>
              <p v-if="item.card.bio" class="card-bio">{{ item.card.bio.slice(0, 170) }}{{ item.card.bio.length > 170 ? '…' : '' }}</p>
              <div v-if="item.card.interests.length" class="card-tags">
                <span v-for="tag in item.card.interests.slice(0, 5)" :key="tag" class="tag">{{ tag }}</span>
              </div>
              <div v-if="item.compatibility.sharedInterests.length" class="shared-line">
                Shared interests: {{ item.compatibility.sharedInterests.slice(0, 4).join(', ') }}
              </div>
              <div class="card-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  :disabled="actionBusy === `like:${item.card.pubkey}` || !profile"
                  data-testid="dating-like-btn"
                  @click="likePubkey(item.card.pubkey)"
                >
                  <Heart :size="14" /> Love
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-sm"
                  :disabled="actionBusy === `pass:${item.card.pubkey}`"
                  data-testid="dating-pass-btn"
                  @click="passPubkey(item.card.pubkey)"
                >
                  Pass
                </button>
                <button type="button" class="btn btn-ghost btn-sm" @click="openProfile(item.card.pubkey)">View</button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm card-report-btn"
                  title="Report profile"
                  aria-label="Report profile"
                  @click="openReport(item.card.pubkey, item.card.displayName)"
                >
                  <Flag :size="13" />
                </button>
              </div>
            </div>
          </article>
        </div>
        <div v-else-if="loading" class="empty-state panel">
          <LoaderCircle :size="22" class="spin" /> Loading encrypted Dating profiles from relays…
        </div>
        <div v-else class="empty-state panel">
          <Users :size="22" />
          <div>
            <strong>No profiles to show yet</strong>
            <p>
              {{ activeFilterCount ? 'Try relaxing your filters or search.' : 'No discoverable Dating profiles were found on this hashtag yet.' }}
            </p>
          </div>
          <button v-if="activeFilterCount" type="button" class="btn btn-soft btn-sm" @click="resetFilters">Reset filters</button>
        </div>

        <div v-if="discoverResult.hasMore" class="load-more-row">
          <button type="button" class="btn btn-outline" data-testid="dating-load-more" @click="discoverLimit += 12">
            Load more profiles ({{ discoverResult.items.length }} of {{ discoverResult.total }})
          </button>
        </div>
      </section>

      <!-- Received Loves -->
      <section v-if="activeTab === 'likes'" class="dating-section" data-testid="dating-likes">
        <div v-if="settings.showIncomingLikes === 'hidden'" class="empty-state panel">
          <EyeOff :size="22" />
          <div>
            <strong>Incoming Loves are hidden</strong>
            <p>Your Dating settings hide received Loves. Change this under Settings → Inbox privacy.</p>
          </div>
          <button type="button" class="btn btn-soft btn-sm" @click="selectTab('settings')">Open Settings</button>
        </div>
        <div v-else-if="settings.showIncomingLikes === 'count-only'" class="empty-state panel">
          <Heart :size="22" />
          <div>
            <strong>{{ incomingLikeCount }} received Love{{ incomingLikeCount === 1 ? '' : 's' }}</strong>
            <p>You chose to show only the count of received Loves. Change this under Settings → Inbox privacy to see who sent Love.</p>
          </div>
          <button type="button" class="btn btn-soft btn-sm" @click="selectTab('settings')">Change privacy</button>
        </div>
        <template v-else>
          <div class="section-intro">
            <h2>Received Loves</h2>
            <p class="muted">
              Loves arrive as NIP-44 encrypted letters. Send Love back to create a mutual Match, dismiss unwanted
              attention, block or report the sender, or open their public profile.
            </p>
          </div>
          <div v-if="incomingLikesView.length" class="discover-grid" data-testid="dating-incoming-likes">
            <article v-for="item in incomingLikesView" :key="item.likeId" class="dating-card panel" data-testid="dating-discover-card" :data-like-id="item.likeId" :data-matched="item.matched ? 'true' : 'false'">
              <button type="button" class="card-photo-btn" :title="`Open ${item.card?.displayName ?? 'sender'}'s public profile`" @click="openPublicProfile(item.fromPubkey)">
                <img v-if="cardThumb(item.card)" :src="cardThumb(item.card)" :alt="item.card?.displayName || 'Profile'" class="card-photo" />
                <span v-else class="card-photo placeholder"><UserRound :size="42" /></span>
              </button>
              <div class="card-body">
                <div class="card-title-row">
                  <h3>{{ item.card?.displayName ?? shortNpubHex(item.fromPubkey) }}<span v-if="item.card?.age">, {{ item.card.age }}</span></h3>
                  <span v-if="item.matched" class="badge badge-green">Matched</span>
                </div>
                <span class="card-meta"><Clock :size="12" /> Sent Love {{ formatWhen(item.createdAt) }}</span>
                <p v-if="item.card?.bio" class="card-bio">{{ item.card.bio.slice(0, 140) }}{{ item.card.bio.length > 140 ? '…' : '' }}</p>
                <p v-else-if="!item.card" class="muted small">Profile card not loaded yet — hidden profiles cannot be displayed.</p>
                <div class="card-actions">
                  <button
                    v-if="!item.matched"
                    type="button"
                    class="btn btn-primary btn-sm"
                    :disabled="actionBusy === `like:${item.fromPubkey}` || !profile"
                    data-testid="dating-like-back"
                    @click="likeIncoming(item.fromPubkey)"
                  >
                    <Heart :size="14" /> Send Love back
                  </button>
                  <button
                    v-if="item.matched && item.matchId"
                    type="button"
                    class="btn btn-primary btn-sm"
                    data-testid="dating-received-open-chat"
                    @click="openChat(item.matchId)"
                  >
                    <MessageSquare :size="14" /> Open chat
                  </button>
                  <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    :disabled="actionBusy === `dismiss:${item.fromPubkey}`"
                    data-testid="dating-dismiss-love"
                    @click="dismissIncoming(item.fromPubkey)"
                  >
                    Dismiss
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" data-testid="dating-received-public-profile" @click="openPublicProfile(item.fromPubkey)">Public profile</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-testid="dating-received-detail" @click="openProfile(item.fromPubkey)">Dating details</button>
                  <button type="button" class="btn btn-ghost btn-sm" :disabled="actionBusy === `block:${item.fromPubkey}`" data-testid="dating-received-block" @click="blockPubkey(item.fromPubkey)">Block</button>
                  <button type="button" class="btn btn-ghost btn-sm card-report-btn" title="Report sender" aria-label="Report sender" data-testid="dating-received-report" @click="openReport(item.fromPubkey, item.card?.displayName ?? shortNpubHex(item.fromPubkey))">
                    <Flag :size="13" />
                  </button>
                </div>
              </div>
            </article>
          </div>
          <div v-else class="empty-state panel">
            <Heart :size="22" />
            <div>
              <strong>No received Loves right now</strong>
              <p>When someone sends you Love, their encrypted letter appears here according to your inbox privacy.</p>
            </div>
            <button type="button" class="btn btn-soft btn-sm" @click="selectTab('discover')">Go to Discover</button>
          </div>
        </template>
      </section>

      <!-- My Loves (outgoing, private) -->
      <section v-if="activeTab === 'loves'" class="dating-section" data-testid="dating-loves">
        <div class="section-intro">
          <h2>My Loves</h2>
          <p class="muted">
            Private list of users to whom you currently have an active outgoing Love. Only you can see this list;
            it is stored in your NIP-44 self-encrypted Dating state and never published publicly.
          </p>
        </div>
        <div class="panel loves-toolbar">
          <label class="field">
            <span class="field-label">Search outgoing Loves</span>
            <input v-model="lovesQuery" class="input" type="search" placeholder="Name, bio or npub…" data-testid="dating-loves-search" />
          </label>
          <label class="field">
            <span class="field-label">Sort</span>
            <select v-model="lovesSort" class="select" data-testid="dating-loves-sort">
              <option value="recent">Most recent first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Match status</span>
            <select v-model="lovesFilter" class="select" data-testid="dating-loves-filter">
              <option value="all">All active Loves</option>
              <option value="matched">Matched only</option>
              <option value="unmatched">Not yet matched</option>
            </select>
          </label>
          <span class="muted small loves-count" data-testid="dating-loves-count">{{ outgoingLovesFiltered.length }} active Love{{ outgoingLovesFiltered.length === 1 ? '' : 's' }}</span>
        </div>
        <div v-if="outgoingLovesView.length" class="loves-list" data-testid="dating-loves-list">
          <article v-for="item in outgoingLovesView" :key="item.likeId" class="love-row panel" :data-pubkey="item.peerPubkey" :data-match-id="item.matchId || ''">
            <button type="button" class="love-avatar-btn" :title="`Open ${item.name}'s public profile`" @click="openPublicProfile(item.peerPubkey)">
              <img v-if="cardThumb(item.card)" :src="cardThumb(item.card)" :alt="item.name" />
              <ProfileAvatar v-else :pubkey="item.peerPubkey" :name="item.name" size="md" :link="false" />
            </button>
            <div class="love-copy">
              <div class="love-title-row">
                <strong>{{ item.name }}</strong>
                <span v-if="item.matched" class="badge badge-green">Matched</span>
                <span v-else class="badge">Love sent</span>
              </div>
              <span class="muted small mono">{{ shortNpubHex(item.peerPubkey) }}</span>
              <p v-if="item.bio" class="muted small love-bio">{{ item.bio.slice(0, 180) }}{{ item.bio.length > 180 ? '…' : '' }}</p>
              <span class="muted small">Love sent {{ formatWhen(item.sentAt) }}</span>
            </div>
            <div class="love-actions">
              <button type="button" class="btn btn-outline btn-sm" data-testid="dating-love-public-profile" @click="openPublicProfile(item.peerPubkey)">Public profile</button>
              <button type="button" class="btn btn-outline btn-sm" data-testid="dating-love-dating-profile" @click="openProfile(item.peerPubkey)">Dating profile</button>
              <button v-if="item.matched && item.matchId" type="button" class="btn btn-primary btn-sm" data-testid="dating-love-open-chat" @click="openChat(item.matchId)">Open chat</button>
              <button
                type="button"
                class="btn btn-ghost btn-sm love-remove"
                :disabled="actionBusy === `unlove:${item.peerPubkey}`"
                data-testid="dating-love-remove"
                @click="removeOutgoingLove(item.peerPubkey)"
              >
                <Heart :size="13" /> {{ confirmRemoveLove === item.peerPubkey ? 'Confirm Remove Love' : 'Remove Love' }}
              </button>
            </div>
          </article>
          <div v-if="outgoingLovesHasMore" class="load-more-row">
            <button type="button" class="btn btn-outline" data-testid="dating-loves-load-more" @click="lovesLimit += 12">
              Load more Loves ({{ outgoingLovesView.length }} of {{ outgoingLovesFiltered.length }})
            </button>
          </div>
        </div>
        <div v-else class="empty-state panel" data-testid="dating-loves-empty">
          <Heart :size="22" />
          <div>
            <strong>{{ outgoingLovesAll.length ? 'No outgoing Loves match these filters' : 'No active outgoing Loves' }}</strong>
            <p>Send Love from any public profile or Dating discovery card. Withdrawing Love removes it from this list without deleting existing Matches or conversations.</p>
          </div>
          <button type="button" class="btn btn-soft btn-sm" @click="selectTab('discover')">Discover profiles</button>
        </div>
      </section>

      <!-- Matches -->
      <section v-if="activeTab === 'matches'" class="dating-section" data-testid="dating-matches">
        <div class="section-intro">
          <h2>Matches</h2>
          <p class="muted">
            Mutual likes create a match with a deterministic match ID. Messages are encrypted with a derived match key
            and wrapped in NIP-44 envelopes — relays and moderators cannot decrypt them.
          </p>
        </div>
        <div v-if="activeMatches.length" class="match-grid" data-testid="dating-match-grid">
          <article v-for="item in activeMatches" :key="item.match.matchId" class="match-card panel">
            <button type="button" class="card-photo-btn match-photo-btn" :title="`Open ${item.peerCard?.displayName ?? 'match'}'s public profile`" @click="openPublicProfile(item.match.peerPubkey)">
              <img v-if="cardThumb(item.peerCard)" :src="cardThumb(item.peerCard)" :alt="item.peerCard?.displayName || 'Match'" class="card-photo" />
              <span v-else class="card-photo placeholder"><Heart :size="34" /></span>
              <span v-if="item.view && item.view.unread > 0" class="unread-badge">{{ item.view.unread }}</span>
            </button>
            <div class="card-body">
              <div class="card-title-row">
                <h3>{{ item.peerCard?.displayName ?? shortNpubHex(item.match.peerPubkey) }}<span v-if="item.peerCard?.age">, {{ item.peerCard.age }}</span></h3>
                <span class="badge badge-green"><LockKeyhole :size="11" /> E2E</span>
              </div>
              <span class="card-meta">
                Matched {{ formatWhen(item.match.matchedAt) }} · key epoch {{ item.match.keyEpoch }}
              </span>
              <p v-if="item.view?.messages.length" class="last-message">
                <strong>Last:</strong>
                {{ item.view.messages[item.view.messages.length - 1].text.slice(0, 110) || '[image]' }}
              </p>
              <p v-else class="muted small">No messages yet — say hello privately.</p>
              <div class="card-actions">
                <button type="button" class="btn btn-primary btn-sm" data-testid="dating-open-chat" @click="openChat(item.match.matchId)">
                  <MessageSquare :size="14" /> Message
                </button>
                <button type="button" class="btn btn-outline btn-sm" @click="openPublicProfile(item.match.peerPubkey)">Profile</button>
                <button type="button" class="btn btn-ghost btn-sm" :disabled="actionBusy === `rotate:${item.match.matchId}`" @click="rotateKey(item.match.matchId)">
                  <Repeat :size="13" /> Rotate key
                </button>
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  :disabled="actionBusy === `unmatch:${item.match.matchId}`"
                  @click="unmatch(item.match.matchId)"
                >
                  {{ confirmAction === `unmatch:${item.match.matchId}` ? 'Confirm unmatch' : 'Unmatch' }}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  :disabled="actionBusy === `block:${item.match.peerPubkey}`"
                  @click="blockMatch(item.view!)"
                >
                  {{ confirmAction === `block:${item.match.peerPubkey}` ? 'Confirm block' : 'Block' }}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="openReport(item.match.peerPubkey, item.peerCard?.displayName ?? shortNpubHex(item.match.peerPubkey), item.match.matchId, item.view?.messages ?? [])"
                >
                  <Flag :size="13" /> Report
                </button>
              </div>
            </div>
          </article>
        </div>
        <div v-else class="empty-state panel">
          <Heart :size="22" />
          <div>
            <strong>No matches yet</strong>
            <p>Like profiles in Discover. When someone likes you back, you match and can message privately.</p>
          </div>
          <button type="button" class="btn btn-soft btn-sm" @click="selectTab('discover')">Find people</button>
        </div>

        <div v-if="unmatchedMatches.length" class="unmatched-panel panel">
          <h3>Ended matches</h3>
          <p class="muted small">Unmatched conversations are read-only and new messages are disabled for both sides.</p>
          <ul class="unmatched-list">
            <li v-for="m in unmatchedMatches" :key="m.matchId">
              <span>{{ service.getCard(m.peerPubkey)?.displayName ?? shortNpubHex(m.peerPubkey) }}</span>
              <span class="muted small">
                ended {{ formatWhen(m.unmatchedAt) }} · {{ m.unmatchedBy === nostr.pubkey.value.toLowerCase() ? 'by you' : 'by them' }}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <!-- Messages -->
      <section v-if="activeTab === 'messages'" class="dating-section" data-testid="dating-messages">
        <div v-if="activeMatches.length" class="messages-layout panel">
          <aside class="conversation-list">
            <div class="conversation-list-head">
              <h3>Conversations</h3>
              <span class="muted small">{{ activeMatches.length }} active</span>
            </div>
            <button
              v-for="item in activeMatches"
              :key="item.match.matchId"
              type="button"
              class="conversation-item"
              :class="{ active: selectedMatchId === item.match.matchId }"
              :data-testid="`dating-conversation-${item.match.peerPubkey.slice(0, 8)}`"
              @click="openChat(item.match.matchId)"
            >
              <span class="conversation-avatar">
                <img v-if="cardThumb(item.peerCard)" :src="cardThumb(item.peerCard)" alt="" />
                <UserRound v-else :size="18" />
              </span>
              <span class="conversation-copy">
                <strong>{{ item.peerCard?.displayName ?? shortNpubHex(item.match.peerPubkey) }}</strong>
                <span class="truncate">
                  {{ item.view?.messages.length ? item.view.messages[item.view.messages.length - 1].text || '[image]' : 'No messages yet' }}
                </span>
              </span>
              <span v-if="item.view && item.view.unread > 0" class="unread-badge small">{{ item.view.unread }}</span>
            </button>
          </aside>

          <div v-if="selectedMatchView" class="chat-pane">
            <header class="chat-head">
              <div class="chat-peer">
                <span class="conversation-avatar">
                  <img v-if="cardThumb(selectedMatchPeer)" :src="cardThumb(selectedMatchPeer)" alt="" />
                  <UserRound v-else :size="18" />
                </span>
                <div>
                  <strong>{{ selectedMatchPeer?.displayName ?? shortNpubHex(selectedMatchView.match.peerPubkey) }}</strong>
                  <span class="muted small">
                    key epoch {{ selectedMatchView.match.keyEpoch }} · E2E encrypted · match {{ selectedMatchView.match.matchId.slice(0, 14) }}…
                  </span>
                </div>
              </div>
              <div class="chat-head-actions">
                <button type="button" class="btn btn-ghost btn-sm" @click="openPublicProfile(selectedMatchView.match.peerPubkey)">Profile</button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  :disabled="actionBusy === `rotate:${selectedMatchView.match.matchId}`"
                  title="Rotate the derived match key for future messages"
                  @click="rotateKey(selectedMatchView.match.matchId)"
                >
                  <Repeat :size="13" /> Rotate key
                </button>
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  :disabled="actionBusy === `unmatch:${selectedMatchView.match.matchId}`"
                  @click="unmatch(selectedMatchView.match.matchId)"
                >
                  {{ confirmAction === `unmatch:${selectedMatchView.match.matchId}` ? 'Confirm unmatch' : 'Unmatch' }}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="openReport(selectedMatchView.match.peerPubkey, selectedMatchPeer?.displayName ?? shortNpubHex(selectedMatchView.match.peerPubkey), selectedMatchView.match.matchId, selectedMatchView.messages)"
                >
                  <Flag :size="13" /> Report
                </button>
              </div>
            </header>

            <div v-if="chatBlockedReason" class="chat-blocked" data-testid="dating-chat-blocked">
              <TriangleExclamationPoint :size="15" /> {{ chatBlockedReason }}
            </div>

            <div ref="chatScroll" class="chat-messages" data-testid="dating-chat-messages">
              <div v-if="!selectedMatchView.messages.length" class="chat-empty">
                <LockKeyhole :size="20" />
                <p>No messages yet. Only you and this match hold the derived key to decrypt messages.</p>
              </div>
              <div
                v-for="msg in selectedMatchView.messages"
                :key="msg.id"
                class="chat-message"
                :class="{ mine: msg.fromMe }"
                :data-testid="`dating-message-${msg.id}`"
              >
                <div class="chat-bubble">
                  <img v-if="msg.attachment" :src="msg.attachment.dataUrl" :alt="msg.attachment.name" class="chat-attachment" />
                  <p v-if="msg.text">{{ msg.text }}</p>
                  <span class="chat-meta">
                    {{ formatWhen(msg.createdAt) }}
                    <template v-if="msg.fromMe"> · {{ msg.status }}</template>
                  </span>
                </div>
              </div>
            </div>

            <div v-if="messageAttachment" class="attachment-preview">
              <img :src="messageAttachment.dataUrl" alt="Attachment preview" />
              <div>
                <strong>{{ messageAttachment.name }}</strong>
                <span class="muted small">Image re-encoded, metadata stripped · sent inside match encryption</span>
              </div>
              <button type="button" class="icon-btn" aria-label="Remove attachment" @click="messageAttachment = null">
                <X :size="15" />
              </button>
            </div>

            <div class="chat-composer">
              <textarea
                v-model="messageText"
                class="textarea chat-input"
                rows="1"
                :maxlength="DATING_LIMITS.text"
                :disabled="!!chatBlockedReason || sendingMessage"
                placeholder="Write a private message… (Enter to send, Shift+Enter for new line)"
                data-testid="dating-chat-input"
                @keydown="onChatKeydown"
              ></textarea>
              <label class="icon-btn chat-attach-btn" :class="{ disabled: !!chatBlockedReason || attachmentPreparing }" title="Attach image">
                <LoaderCircle v-if="attachmentPreparing" :size="16" class="spin" />
                <ImageIcon v-else :size="16" />
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  hidden
                  :disabled="!!chatBlockedReason || attachmentPreparing"
                  data-testid="dating-chat-attach"
                  @change="attachMessageImage"
                />
              </label>
              <button
                type="button"
                class="btn btn-primary chat-send-btn"
                :disabled="!!chatBlockedReason || sendingMessage || (!messageText.trim() && !messageAttachment)"
                data-testid="dating-chat-send"
                @click="sendChat"
              >
                <LoaderCircle v-if="sendingMessage" :size="15" class="spin" />
                <Send v-else :size="15" />
                Send
              </button>
            </div>
          </div>
          <div v-else class="chat-placeholder">
            <MessageSquare :size="24" />
            <p>Select a match to open its end-to-end encrypted conversation.</p>
          </div>
        </div>
        <div v-else class="empty-state panel">
          <MessageSquare :size="22" />
          <div>
            <strong>No conversations yet</strong>
            <p>Create a mutual match first, then message each other privately with end-to-end encryption.</p>
          </div>
          <button type="button" class="btn btn-soft btn-sm" @click="selectTab('discover')">Discover profiles</button>
        </div>
      </section>

      <!-- Profile -->
      <section v-if="activeTab === 'profile'" class="dating-section" data-testid="dating-profile-tab">
        <DatingProfileEditor @saved="selectTab('discover')" />
      </section>

      <!-- Settings -->
      <section v-if="activeTab === 'settings'" class="dating-section settings-layout" data-testid="dating-settings">
        <div v-if="actionError" class="dating-error"><TriangleExclamationPoint :size="15" /> {{ actionError }}</div>

        <div class="panel settings-card">
          <h2><Settings :size="17" /> Preferences &amp; discovery filters</h2>
          <div class="filter-grid">
            <div class="field">
              <label class="field-label" for="st-age-min">Minimum age</label>
              <input id="st-age-min" v-model.number="filterDraft.ageMin" class="input" type="number" min="18" max="99" />
            </div>
            <div class="field">
              <label class="field-label" for="st-age-max">Maximum age</label>
              <input id="st-age-max" v-model.number="filterDraft.ageMax" class="input" type="number" min="18" max="120" />
            </div>
            <div class="field">
              <label class="field-label" for="st-location">Location contains</label>
              <input id="st-location" v-model="filterDraft.locationQuery" class="input" placeholder="e.g. Lisbon" />
            </div>
            <div class="field">
              <label class="field-label" for="st-max-distance">Max distance (km)</label>
              <input id="st-max-distance" v-model="filterDraft.maxDistanceKm" class="input" type="number" min="1" :disabled="!filterDraft.useGeo" />
            </div>
            <div class="field">
              <label class="field-label" for="st-languages">Languages</label>
              <input id="st-languages" v-model="filterDraft.languages" class="input" placeholder="English, Portuguese" />
            </div>
            <div class="field">
              <label class="field-label" for="st-interests">Interests</label>
              <input id="st-interests" v-model="filterDraft.interests" class="input" placeholder="music, hiking" />
            </div>
            <div class="field">
              <label class="field-label" for="st-hobbies">Hobbies</label>
              <input id="st-hobbies" v-model="filterDraft.hobbies" class="input" placeholder="photography, chess" />
            </div>
            <div class="field">
              <label class="field-label" for="st-lifestyle">Lifestyle</label>
              <input id="st-lifestyle" v-model="filterDraft.lifestyle" class="input" placeholder="non-smoker, active" />
            </div>
            <div class="field">
              <label class="field-label" for="st-interest-mode">Interest match mode</label>
              <select id="st-interest-mode" v-model="filterDraft.interestMode" class="select">
                <option value="any">Any shared interest</option>
                <option value="all">All selected interests</option>
                <option value="atLeast">At least a number of interests</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="st-min-shared">Minimum shared interests</label>
              <input id="st-min-shared" v-model.number="filterDraft.minSharedInterests" class="input" type="number" min="1" :disabled="filterDraft.interestMode !== 'atLeast'" />
            </div>
          </div>
          <label class="check-line">
            <input v-model="filterDraft.useGeo" type="checkbox" />
            Use coarse approximate location for distance filtering
          </label>
          <div class="filter-actions">
            <button type="button" class="btn btn-primary btn-sm" data-testid="dating-settings-save-prefs" @click="applyFilters">
              <Check :size="14" /> Save preferences
            </button>
            <button type="button" class="btn btn-outline btn-sm" @click="resetFilters">Reset defaults</button>
          </div>
        </div>

        <div class="panel settings-card">
          <h2><ShieldCheck :size="17" /> Privacy &amp; notifications</h2>
          <div class="field">
            <label class="field-label" for="st-inbox-visibility">Incoming likes visibility</label>
            <select
              id="st-inbox-visibility"
              class="select"
              :value="settings.showIncomingLikes"
              data-testid="dating-setting-inbox"
              @change="setSettingsTabVisibility('showIncomingLikes', $event)"
            >
              <option v-for="(label, value) in DATING_INBOX_LABELS" :key="value" :value="value">{{ label }}</option>
            </select>
            <span class="field-hint">Controls how incoming likes are displayed in the Likes tab.</span>
          </div>
          <div class="setting-toggles">
            <label class="switch-row">
              <span>Notify me about new matches</span>
              <input type="checkbox" :checked="settings.notifyMatches" @change="setSettingsTabVisibility('notifyMatches', $event)" />
            </label>
            <label class="switch-row">
              <span>Notify me about new dating messages</span>
              <input type="checkbox" :checked="settings.notifyMessages" @change="setSettingsTabVisibility('notifyMessages', $event)" />
            </label>
            <label class="switch-row">
              <span>Notify me about moderation decisions &amp; appeals</span>
              <input type="checkbox" :checked="settings.notifyModeration" @change="setSettingsTabVisibility('notifyModeration', $event)" />
            </label>
            <label class="switch-row">
              <span>Notify me when my report is submitted</span>
              <input type="checkbox" :checked="settings.notifyReports" @change="setSettingsTabVisibility('notifyReports', $event)" />
            </label>
          </div>
        </div>

        <div class="panel settings-card">
          <h2><UserMinus :size="17" /> Blocked members ({{ blockedList.length }})</h2>
          <div v-if="blockedList.length" class="blocked-list">
            <div v-for="b in blockedList" :key="b.pubkey" class="blocked-row">
              <span class="blocked-avatar">
                <img v-if="cardThumb(service.getCard(b.pubkey))" :src="cardThumb(service.getCard(b.pubkey))" alt="" />
                <UserRound v-else :size="16" />
              </span>
              <div class="blocked-copy">
                <strong>{{ b.name }}</strong>
                <span class="muted small mono">{{ shortNpubHex(b.pubkey) }}</span>
              </div>
              <button type="button" class="btn btn-outline btn-sm" data-testid="dating-unblock" @click="unblock(b.pubkey)">Unblock</button>
            </div>
          </div>
          <p v-else class="muted small">You have not blocked anyone. Blocking removes a member from discovery and disables their messages to you.</p>
        </div>

        <div class="panel settings-card settings-wide">
          <h2><Flag :size="17" /> My reports, moderation decisions &amp; appeals</h2>
          <div class="status-grid">
            <div class="status-box">
              <strong>Moderation status</strong>
              <span v-if="myEnforcement.removed" class="badge badge-red">Profile removed permanently</span>
              <span v-else-if="myEnforcement.suspended" class="badge badge-red">Temporarily suspended</span>
              <span v-else-if="myEnforcement.restricted" class="badge badge-red">Restricted from publishing</span>
              <span v-else class="badge badge-green">In good standing</span>
              <span class="muted small">Warnings: {{ myEnforcement.warningCount }}</span>
            </div>
            <div class="status-box">
              <strong>Submitted reports</strong>
              <span class="muted small">{{ myReports.length }} report{{ myReports.length === 1 ? '' : 's' }}</span>
              <span class="muted small">Reporters are never disclosed to reported members; moderators keep reports sealed.</span>
            </div>
          </div>

          <h3 class="sub-heading">Moderation decisions affecting you</h3>
          <div v-if="myDecisions.length" class="decisions-list">
            <div v-for="decision in myDecisions" :key="decision.eventId" class="decision-card" data-testid="dating-my-decision">
              <div class="decision-head">
                <span class="badge" :class="decision.action === 'warning' ? 'badge-amber' : 'badge-red'">{{ decision.action }}</span>
                <span class="muted small">{{ formatWhen(decision.createdAt) }} · moderator {{ shortHex(decision.actorPubkey) }}</span>
                <span v-if="decision.overturnedBy" class="badge badge-green">Overturned by appeal</span>
              </div>
              <p class="decision-reason">{{ decision.reason }}</p>
              <span class="muted small">
                Policy: {{ decision.policy }}
                <template v-if="decision.action === 'suspend'">
                  · expires {{ formatWhen(decision.modifiedExpiresAt ?? decision.expiresAt) }}
                </template>
                <template v-if="decision.action === 'restrict'">
                  · expires {{ decision.modifiedExpiresAt ?? decision.expiresAt ? formatWhen(decision.modifiedExpiresAt ?? decision.expiresAt) : 'no expiry until reviewed' }}
                </template>
              </span>
              <div class="decision-actions">
                <button
                  v-if="!decision.overturnedBy"
                  type="button"
                  class="btn btn-outline btn-sm"
                  data-testid="dating-start-appeal"
                  @click="startAppeal(decision)"
                >
                  Appeal this decision
                </button>
              </div>
            </div>
          </div>
          <p v-else class="muted small">No moderation decisions have been issued against your profile.</p>

          <div v-if="appealDecisionId" class="appeal-form" data-testid="dating-appeal-form">
            <h3 class="sub-heading">Submit appeal for decision {{ shortHex(appealDecisionId) }}</h3>
            <div class="field">
              <label class="field-label" for="dating-appeal-text">Your explanation</label>
              <textarea
                id="dating-appeal-text"
                v-model="appealText"
                class="textarea"
                rows="3"
                maxlength="3000"
                placeholder="Explain why the decision should be reviewed, overturned or modified."
                data-testid="dating-appeal-explanation"
              ></textarea>
            </div>
            <div class="field">
              <span class="field-label">Optional evidence images (max {{ DATING_LIMITS.maxEvidenceFiles }})</span>
              <div class="appeal-evidence-row">
                <label class="btn btn-outline btn-sm evidence-pick">
                  {{ appealPreparing ? 'Preparing…' : 'Add screenshot' }}
                  <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden @change="appealEvidencePicked" />
                </label>
                <span class="muted small">{{ appealEvidence.length }} attached</span>
              </div>
              <div v-if="appealEvidence.length" class="appeal-evidence-previews">
                <div v-for="(file, idx) in appealEvidence" :key="idx" class="appeal-evidence-item">
                  <img :src="file.dataUrl" :alt="file.name" />
                  <button type="button" class="icon-btn" aria-label="Remove" @click="appealEvidence.splice(idx, 1)"><X :size="12" /></button>
                </div>
              </div>
            </div>
            <div v-if="appealError" class="dating-error" data-testid="dating-appeal-error"><TriangleExclamationPoint :size="14" /> {{ appealError }}</div>
            <div class="filter-actions">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                :disabled="appealBusy || !appealText.trim()"
                data-testid="dating-submit-appeal"
                @click="submitAppeal"
              >
                {{ appealBusy ? 'Sealing & publishing…' : 'Submit confidential appeal' }}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" @click="appealDecisionId = ''">Cancel</button>
            </div>
            <p class="field-hint">
              Appeals are encrypted to active Dating moderators only. Where another moderator is available, the
              original moderator cannot decide the appeal.
            </p>
          </div>

          <div v-if="appealSuccess" class="dating-success" data-testid="dating-appeal-success"><Check :size="14" /> {{ appealSuccess }}</div>

          <h3 class="sub-heading">Your reports</h3>
          <div v-if="myReports.length" class="reports-list">
            <div v-for="report in myReports" :key="report.reportId" class="report-row" data-testid="dating-my-report">
              <div>
                <strong>{{ report.categoryLabel }}</strong>
                <span class="muted small"> · target {{ shortHex(report.targetPubkey) }} · {{ formatWhen(report.createdAt) }}</span>
                <p v-if="report.decisionReason" class="muted small">Moderator reason: {{ report.decisionReason }}</p>
              </div>
              <span class="badge" :class="report.status.startsWith('resolved_') ? 'badge-green' : 'badge-amber'">
                {{ report.statusLabel }}
              </span>
            </div>
          </div>
          <p v-else class="muted small">You have not submitted any reports.</p>

          <h3 class="sub-heading">Your appeals</h3>
          <div v-if="myAppeals.length" class="reports-list">
            <div v-for="appeal in myAppeals" :key="appeal.appealId" class="report-row" data-testid="dating-my-appeal">
              <div>
                <strong>Appeal {{ appeal.appealId }}</strong>
                <span class="muted small"> · filed {{ formatWhen(appeal.createdAt) }} · decision {{ shortHex(appeal.targetDecisionEventId) }}</span>
                <p v-if="appeal.reason" class="muted small">Reviewer reason: {{ appeal.reason }}</p>
              </div>
              <span class="badge" :class="appeal.status === 'decided' ? (appeal.outcome === 'overturned' ? 'badge-green' : 'badge-amber') : 'badge-amber'">
                {{ appeal.status === 'decided' ? `${appeal.outcome ?? 'decided'} · ${appeal.status}` : appeal.status }}
              </span>
            </div>
          </div>
          <p v-else class="muted small">You have not filed any appeals.</p>
        </div>

        <div class="panel settings-card settings-wide">
          <h2><LockKeyhole :size="17" /> Deployment trust configuration (advanced)</h2>
          <p class="field-hint">
            Governance roots authorise Dating moderators through signed kind-30095 events. Age issuers are optional
            trusted authorities that sign credentials binding age verification to a pubkey and proof commitment. These
            lists are configured locally; changing them here only affects this client until the deployment default/env
            is updated. Configure roots out-of-band from a trusted source.
          </p>
          <div class="trust-grid">
            <div class="field">
              <label class="field-label" for="trust-roots">Governance root public keys (64-hex, one per line)</label>
              <textarea id="trust-roots" v-model="rootsDraft" class="textarea mono" rows="3" data-testid="dating-trust-roots"></textarea>
              <button type="button" class="btn btn-outline btn-sm" :disabled="savingTrust" data-testid="dating-trust-roots-save" @click="saveRoots">
                Save governance roots
              </button>
            </div>
            <div class="field">
              <label class="field-label" for="trust-issuers">Trusted age issuer keys (33-byte compressed secp256k1, one per line)</label>
              <textarea id="trust-issuers" v-model="issuersDraft" class="textarea mono" rows="3" data-testid="dating-trust-issuers"></textarea>
              <button type="button" class="btn btn-outline btn-sm" data-testid="dating-trust-issuers-save" @click="saveAgeIssuers">
                Save trusted age issuers
              </button>
            </div>
          </div>
          <div v-if="trustError" class="dating-error"><TriangleExclamationPoint :size="14" /> {{ trustError }}</div>
          <div v-if="trustSuccess" class="dating-success"><Check :size="14" /> {{ trustSuccess }}</div>
        </div>
      </section>

      <!-- Moderation -->
      <section v-if="activeTab === 'moderation'" class="dating-section" data-testid="dating-moderation">
        <div class="unified-moderation-note panel" data-testid="dating-unified-moderation-note">
          <ShieldCheck :size="17" />
          <div>
            <strong>Unified platform moderation &amp; governance</strong>
            <p class="muted small">
              Dating moderation shares the single signed governance registry and audit trail with posts, stores,
              products and profiles. Ordinary Dating decisions remain <strong>1-of-N</strong> (one active Dating
              moderator with the dating scope finalizes a decision); escrow and dispute decisions require a separate
              <strong>ceil(N/2)</strong> quorum. Manage roots, scoped roles, demotions and audit history from the
              unified Moderation page.
            </p>
            <a class="btn btn-outline btn-sm" href="#/moderation" data-testid="dating-open-unified-moderation">
              <ShieldCheck :size="14" /> Open unified Moderation &amp; Governance
            </a>
          </div>
        </div>
        <DatingModerationPanel />
      </section>
    </div>

    <!-- Profile detail modal -->
    <BaseModal
      v-if="detailPubkey"
      :title="detailCard ? `${detailCard.displayName}${detailCard.age ? `, ${detailCard.age}` : ''}` : 'Dating profile'"
      :subtitle="detailCard?.locationLabel ? `${detailCard.locationLabel} · approximate location` : 'Profile details are decrypted locally from their Dating card.'"
      size="xl"
      @close="closeDetail"
    >
      <div v-if="detailLoading" class="detail-loading"><LoaderCircle :size="20" class="spin" /> Loading encrypted profile card…</div>
      <template v-else-if="detailCard">
        <div class="detail-layout">
          <div class="detail-gallery">
            <div class="detail-main-photo">
              <img
                v-if="detailPhoto && previewCache[thumbKey(detailCard, detailPhoto)]"
                :src="previewCache[thumbKey(detailCard, detailPhoto)]"
                :alt="detailCard.displayName"
              />
              <div v-else class="detail-photo-placeholder">
                <LoaderCircle v-if="detailPhoto" :size="20" class="spin" />
                <UserRound v-else :size="42" />
                <span v-if="!detailPhoto" class="muted small">No photos shared</span>
              </div>
            </div>
            <div v-if="detailPhotos.length > 1" class="detail-thumbs">
              <button
                v-for="(photo, idx) in detailPhotos"
                :key="photo.id"
                type="button"
                class="detail-thumb"
                :class="{ active: idx === detailPhotoIndex }"
                @click="detailPhotoIndex = idx"
              >
                <img v-if="thumbCache[thumbKey(detailCard, photo)]" :src="thumbCache[thumbKey(detailCard, photo)]" alt="" />
                <span v-else>{{ idx + 1 }}</span>
              </button>
            </div>
            <span v-if="detailPhoto" class="muted small">
              Photo visibility: {{ DATING_PHOTO_VISIBILITY_LABELS[detailPhoto.visibility] }}
            </span>
          </div>

          <div class="detail-info">
            <div class="detail-chips">
              <span class="badge badge-green"><LockKeyhole :size="11" /> 18+ ZK proof</span>
              <span v-if="detailCard.ageCredential" class="badge badge-cyan">Issuer credential attached</span>
              <span v-else class="badge badge-amber">Self-attested proof</span>
              <span v-if="detailCard.locationLabel" class="badge"><MapPin :size="11" /> {{ detailCard.locationLabel }}</span>
            </div>
            <p v-if="detailCard.bio" class="detail-bio">{{ detailCard.bio }}</p>
            <div v-if="detailCard.interests.length" class="detail-tags">
              <strong>Interests</strong>
              <div class="card-tags"><span v-for="tag in detailCard.interests" :key="tag" class="tag">{{ tag }}</span></div>
            </div>
            <div v-if="detailCard.hobbies.length" class="detail-tags">
              <strong>Hobbies</strong>
              <div class="card-tags"><span v-for="tag in detailCard.hobbies" :key="tag" class="tag">{{ tag }}</span></div>
            </div>
            <div v-if="detailCard.lifestyle.length" class="detail-tags">
              <strong>Lifestyle</strong>
              <div class="card-tags"><span v-for="tag in detailCard.lifestyle" :key="tag" class="tag">{{ tag }}</span></div>
            </div>
            <div v-if="detailCard.languages.length" class="detail-tags">
              <strong>Languages</strong>
              <div class="card-tags"><span v-for="tag in detailCard.languages" :key="tag" class="tag">{{ tag }}</span></div>
            </div>
            <p v-if="detailCard.occupation" class="muted small"><strong>Occupation:</strong> {{ detailCard.occupation }}</p>
            <p v-if="detailCard.personalInfo" class="detail-bio">{{ detailCard.personalInfo }}</p>

            <div v-if="detailCompatibility" class="compat-box">
              <div class="compat-head">
                <strong>Shared-trait compatibility</strong>
                <span class="compat-score">{{ detailCompatibility.compatibility.score }}%</span>
              </div>
              <div class="compat-bar"><span :style="{ width: `${detailCompatibility.compatibility.score}%` }"></span></div>
              <ul class="compat-factors">
                <li v-for="factor in detailCompatibility.compatibility.factors" :key="factor.key">
                  <span>{{ factor.label }}: {{ factor.detail }}</span>
                  <strong>{{ factor.points }}/{{ factor.maxPoints }}</strong>
                </li>
              </ul>
              <p class="muted small">{{ detailCompatibility.compatibilitySummary }}</p>
            </div>
          </div>
        </div>

        <div class="detail-note">
          <Info :size="14" />
          Dating compatibility is computed locally from shared profile traits. Age proof binding is verified locally;
          a self-attested proof only shows a claimed date is in range, not that the date was document-verified.
        </div>
      </template>
      <div v-else class="empty-state">
        <EyeOff :size="22" />
        <div>
          <strong>Profile unavailable</strong>
          <p>{{ detailError || 'This member has hidden their profile or no longer publishes a Dating card.' }}</p>
        </div>
      </div>

      <template #footer>
        <template v-if="detailCard">
          <button
            type="button"
            class="btn btn-outline btn-sm"
            @click="openReport(detailCard.pubkey, detailCard.displayName)"
          >
            <Flag :size="14" /> Report
          </button>
          <button
            type="button"
            class="btn btn-danger btn-sm"
            :disabled="actionBusy === `block:${detailCard.pubkey}`"
            @click="blockPubkey(detailCard.pubkey)"
          >
            Block
          </button>
          <a class="btn btn-outline btn-sm" :href="profileHref(detailCard.pubkey)" data-testid="dating-detail-public-profile">Public profile</a>
          <button
            type="button"
            class="btn btn-outline"
            :disabled="actionBusy === `pass:${detailCard.pubkey}`"
            data-testid="dating-detail-pass"
            @click="passPubkey(detailCard.pubkey)"
          >
            Pass
          </button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="actionBusy === `like:${detailCard.pubkey}` || !profile"
            data-testid="dating-detail-like"
            @click="likePubkey(detailCard.pubkey)"
          >
            <Heart :size="15" /> Like
          </button>
        </template>
        <template v-else>
          <button type="button" class="btn btn-danger btn-sm" @click="openReport(detailPubkey!, shortNpubHex(detailPubkey))">
            <Flag :size="14" /> Report profile
          </button>
          <button type="button" class="btn btn-outline btn-sm" @click="blockPubkey(detailPubkey!)">Block</button>
          <button type="button" class="btn btn-ghost" @click="closeDetail">Close</button>
        </template>
      </template>
    </BaseModal>

    <DatingReportModal
      v-if="reportTarget"
      :target-pubkey="reportTarget.pubkey"
      :target-name="reportTarget.name"
      :match-id="reportTarget.matchId"
      :messages="reportTarget.messages"
      @close="reportTarget = null"
      @submitted="reportTarget = null"
    />
  </div>
</template>

<style scoped>
.dating-view {
  padding-bottom: 24px;
}
.dating-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(280px, 0.8fr);
  gap: 22px;
  padding-top: 28px;
  padding-bottom: 22px;
  align-items: center;
}
.dating-hero h1 {
  font-size: clamp(30px, 4.2vw, 44px);
  line-height: 1.08;
  margin: 6px 0 10px;
}
.grad-text { color: var(--text); }
.dating-lead {
  max-width: 680px;
  color: var(--text-soft);
  font-size: 15px;
  line-height: 1.6;
}
.dating-trust-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 14px;
}
.dating-hero-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 18px;
  border: 1px solid var(--border);
  background: var(--panel);
  box-shadow: var(--shadow-lg);
}
.dating-hero-row {
  display: flex;
  gap: 11px;
  align-items: flex-start;
}
.dating-hero-row .row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(255,255,255, 0.13);
  border: 1px solid rgba(255,255,255, 0.26);
  color: #f4f4f5;
  flex: none;
}
.dating-hero-row div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dating-hero-row strong {
  font-size: 13.5px;
}
.dating-hero-row span {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.45;
}
.dating-hero-identity {
  font-size: 11.5px;
  color: var(--faint);
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.dating-shell {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.enforcement-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 13px;
  border: 1px solid rgba(248,113,113, 0.42);
  background: var(--red-soft);
  color: #fecaca;
  font-size: 13px;
  flex-wrap: wrap;
}
.enforcement-banner div {
  flex: 1;
  min-width: 220px;
}
.enforcement-banner p {
  color: #fca5a5;
  font-size: 12.5px;
  margin-top: 2px;
}
.dating-error,
.dating-success {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 11px;
  font-size: 13px;
}
.dating-error {
  border: 1px solid rgba(248,113,113, 0.4);
  background: var(--red-soft);
  color: #fca5a5;
}
.dating-success {
  border: 1px solid rgba(134,239,172, 0.4);
  background: var(--green-soft);
  color: #dcfce7;
}
.dating-error .icon-btn {
  margin-left: auto;
  width: 24px;
  height: 24px;
}
.dating-tabs {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding: 6px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255,255,255, 0.04);
}
.dating-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 13px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.dating-tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
.dating-tab.active {
  background: rgba(255,255,255, 0.17);
  border-color: rgba(255,255,255, 0.32);
  color: #fafafa;
}
.tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--accent-grad);
  color: #0c0c0f;
  font-size: 10px;
  font-weight: 800;
}
.dating-loading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding-right: 8px;
  color: var(--muted);
  font-size: 11.5px;
}
.dating-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.onboarding-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 9px;
  padding: 22px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--panel);
}
.onboarding-card h2 {
  font-size: 22px;
}
.onboarding-card p {
  max-width: 640px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.55;
}
.discover-toolbar {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--panel);
  flex-wrap: wrap;
}
.search-box {
  position: relative;
  flex: 1;
  min-width: 200px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.search-box > svg {
  color: var(--muted);
  flex: none;
}
.search-input {
  border: 0;
  background: transparent;
  padding: 7px 4px;
  box-shadow: none;
}
.search-input:focus {
  border: 0;
  box-shadow: none;
  background: transparent;
}
.search-box .icon-btn {
  width: 28px;
  height: 28px;
}
.filter-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 99px;
  background: var(--accent);
  color: #0c0c0f;
  font-size: 10px;
  font-weight: 800;
}
.filter-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
}
.filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 11px;
}
.check-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-soft);
  cursor: pointer;
}
.check-line input {
  accent-color: var(--accent);
}
.filter-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.discover-summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--text-soft);
  padding: 0 2px;
}
.discover-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 16px;
}
.dating-card {
  border-radius: 17px;
  border: 1px solid var(--border);
  background: var(--panel);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.card-photo-btn {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 4 / 4.2;
  border: 0;
  padding: 0;
  background: rgba(9,9,11, 0.55);
  overflow: hidden;
}
.card-photo {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--faint);
}
.card-photo.placeholder {
  background:
    radial-gradient(280px 180px at 30% 20%, rgba(255,255,255, 0.16), transparent 70%),
    rgba(9,9,11, 0.55);
}
.compat-badge {
  position: absolute;
  bottom: 8px;
  left: 8px;
  padding: 3px 8px;
  border-radius: 99px;
  background: rgba(9,9,11, 0.78);
  border: 1px solid rgba(255,255,255, 0.4);
  color: #f4f4f5;
  font-size: 10.5px;
  font-weight: 700;
}
.card-body {
  padding: 12px 13px 13px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 1;
}
.card-title-row {
  display: flex;
  justify-content: space-between;
  gap: 7px;
  align-items: flex-start;
}
.card-title-row h3 {
  font-size: 18px;
  line-height: 1.2;
}
.card-title-row .badge {
  height: 21px;
  font-size: 10px;
  padding: 0 6px;
}
.card-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--muted);
  flex-wrap: wrap;
}
.card-bio {
  font-size: 13px;
  color: var(--text-soft);
  line-height: 1.5;
  white-space: pre-wrap;
}
.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.tag {
  padding: 2px 8px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--text-soft);
  font-size: 11px;
}
.shared-line {
  font-size: 11.5px;
  color: var(--cyan);
}
.card-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: auto;
  padding-top: 4px;
}
.card-report-btn {
  margin-left: auto;
  width: 30px;
  height: 30px;
  padding: 0;
}
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 34px 22px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--muted);
  font-size: 13px;
}
.empty-state strong {
  color: var(--text);
  font-size: 15px;
}
.empty-state p {
  margin-top: 3px;
  max-width: 520px;
}
.load-more-row {
  display: flex;
  justify-content: center;
}
.section-intro h2 {
  font-size: 22px;
  margin-bottom: 5px;
}
.section-intro p {
  max-width: 720px;
  font-size: 13px;
  line-height: 1.55;
}
.match-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 16px;
}
.match-card {
  border-radius: 17px;
  border: 1px solid var(--border);
  background: var(--panel);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.match-photo-btn {
  aspect-ratio: 16 / 9;
}
.unread-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 99px;
  background: var(--accent-grad);
  color: #0c0c0f;
  font-size: 11px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.unread-badge.small {
  position: static;
  margin-left: auto;
  flex: none;
}
.last-message {
  font-size: 12.5px;
  color: var(--text-soft);
  line-height: 1.45;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.unmatched-panel {
  padding: 16px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.unmatched-panel h3 {
  font-size: 16px;
}
.unmatched-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.unmatched-list li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  font-size: 12.5px;
}
.messages-layout {
  display: grid;
  grid-template-columns: 290px minmax(0, 1fr);
  min-height: 560px;
  border-radius: 17px;
  border: 1px solid var(--border);
  background: var(--panel);
  overflow: hidden;
}
.conversation-list {
  border-right: 1px solid var(--border);
  background: rgba(9,9,11, 0.28);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  max-height: 680px;
}
.conversation-list-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 2px 4px 7px;
}
.conversation-list-head h3 {
  font-size: 15px;
}
.conversation-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 9px;
  border-radius: 11px;
  border: 1px solid transparent;
  background: transparent;
  text-align: left;
  color: var(--text);
  width: 100%;
}
.conversation-item:hover {
  background: rgba(255, 255, 255, 0.04);
}
.conversation-item.active {
  background: rgba(255,255,255, 0.14);
  border-color: rgba(255,255,255, 0.34);
}
.conversation-avatar {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  overflow: hidden;
  background: rgba(255,255,255, 0.14);
  border: 1px solid var(--border);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  flex: none;
}
.conversation-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.conversation-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
  font-size: 12px;
}
.conversation-copy strong {
  font-size: 13px;
}
.conversation-copy .truncate {
  color: var(--muted);
}
.chat-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: 680px;
}
.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--border);
  flex-wrap: wrap;
}
.chat-peer {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.chat-peer > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.chat-peer strong {
  font-size: 14px;
}
.chat-head-actions {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  align-items: center;
}
.chat-blocked {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 9px 14px;
  background: var(--red-soft);
  border-bottom: 1px solid rgba(248,113,113, 0.3);
  color: #fca5a5;
  font-size: 12.5px;
}
.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: rgba(9,9,11, 0.26);
  min-height: 260px;
}
.chat-empty {
  margin: auto;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  max-width: 320px;
}
.chat-message {
  display: flex;
  justify-content: flex-start;
}
.chat-message.mine {
  justify-content: flex-end;
}
.chat-bubble {
  max-width: min(78%, 520px);
  padding: 8px 11px;
  border-radius: 14px 14px 14px 4px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.chat-message.mine .chat-bubble {
  border-radius: 14px 14px 4px 14px;
  background: rgba(255,255,255, 0.16);
  border-color: rgba(255,255,255, 0.32);
}
.chat-bubble p {
  font-size: 13.5px;
  line-height: 1.48;
  white-space: pre-wrap;
  word-break: break-word;
}
.chat-attachment {
  max-width: 100%;
  max-height: 260px;
  border-radius: 9px;
  object-fit: contain;
  display: block;
}
.chat-meta {
  font-size: 10.5px;
  color: var(--muted);
  align-self: flex-end;
}
.attachment-preview {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.attachment-preview img {
  width: 46px;
  height: 46px;
  border-radius: 8px;
  object-fit: cover;
}
.attachment-preview div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
  font-size: 12px;
}
.chat-composer {
  display: flex;
  gap: 8px;
  align-items: flex-end;
  padding: 10px 12px;
  border-top: 1px solid var(--border);
  background: rgba(9,9,11, 0.55);
}
.chat-input {
  flex: 1;
  min-height: 42px;
  max-height: 130px;
  resize: none;
  padding: 9px 11px;
}
.chat-attach-btn {
  width: 40px;
  height: 40px;
  border: 1px solid var(--border-strong);
  cursor: pointer;
  flex: none;
}
.chat-attach-btn.disabled {
  opacity: 0.4;
  pointer-events: none;
}
.chat-send-btn {
  height: 40px;
  flex: none;
}
.chat-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--muted);
  font-size: 13px;
  padding: 24px;
  text-align: center;
}
.settings-layout {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}
.settings-card {
  padding: 18px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.settings-wide {
  grid-column: 1 / -1;
}
.settings-card h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 18px;
}
.sub-heading {
  font-size: 14.5px;
  margin-top: 4px;
}
.setting-toggles {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  font-size: 12.5px;
  color: var(--text-soft);
  cursor: pointer;
}
.switch-row input {
  accent-color: var(--accent);
}
.blocked-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.blocked-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
}
.blocked-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.05);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.blocked-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.blocked-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
  font-size: 12.5px;
}
.status-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}
.status-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 11px 12px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  font-size: 12.5px;
}
.decisions-list,
.reports-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.decision-card,
.report-row {
  padding: 11px 12px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
}
.report-row {
  flex-direction: row;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}
.decision-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.decision-reason {
  color: var(--text-soft);
  white-space: pre-wrap;
  word-break: break-word;
}
.decision-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.appeal-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px;
  border-radius: 12px;
  border: 1px solid rgba(255,255,255, 0.35);
  background: rgba(255,255,255, 0.07);
}
.appeal-evidence-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.evidence-pick {
  cursor: pointer;
}
.appeal-evidence-previews {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.appeal-evidence-item {
  position: relative;
  width: 64px;
  height: 64px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
}
.appeal-evidence-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.appeal-evidence-item .icon-btn {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 20px;
  height: 20px;
  background: rgba(9,9,11, 0.8);
}
.trust-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.detail-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 30px;
  justify-content: center;
  color: var(--muted);
}
.detail-layout {
  display: grid;
  grid-template-columns: minmax(240px, 0.85fr) minmax(0, 1.15fr);
  gap: 18px;
}
.detail-gallery {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.detail-main-photo {
  width: 100%;
  aspect-ratio: 4 / 4.8;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(9,9,11, 0.5);
}
.detail-main-photo img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.detail-photo-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--faint);
}
.detail-thumbs {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.detail-thumb {
  width: 52px;
  height: 52px;
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  padding: 0;
  color: var(--muted);
  font-size: 12px;
}
.detail-thumb.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(255,255,255, 0.25);
}
.detail-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.detail-info {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.detail-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.detail-bio {
  font-size: 13.5px;
  line-height: 1.58;
  color: var(--text-soft);
  white-space: pre-wrap;
  word-break: break-word;
}
.detail-tags {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12.5px;
}
.compat-box {
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.compat-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
}
.compat-score {
  font-size: 18px;
  font-weight: 800;
  color: #f4f4f5;
}
.compat-bar {
  height: 7px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}
.compat-bar span {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent-grad);
}
.compat-factors {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.compat-factors li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  color: var(--text-soft);
}
.detail-note {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(103,232,249, 0.28);
  background: rgba(103,232,249, 0.08);
  color: #cffafe;
  font-size: 12px;
  line-height: 1.5;
}
.detail-note svg {
  flex: none;
  margin-top: 2px;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
@media (max-width: 980px) {
  .dating-hero {
    grid-template-columns: 1fr;
  }
  .settings-layout {
    grid-template-columns: 1fr;
  }
  .messages-layout {
    grid-template-columns: 240px minmax(0, 1fr);
  }
}
@media (max-width: 760px) {
  .messages-layout {
    grid-template-columns: 1fr;
  }
  .conversation-list {
    border-right: 0;
    border-bottom: 1px solid var(--border);
    max-height: 220px;
  }
  .chat-pane {
    max-height: none;
  }
  .detail-layout {
    grid-template-columns: 1fr;
  }
  .trust-grid {
    grid-template-columns: 1fr;
  }
  .chat-head-actions {
    width: 100%;
  }
  .dating-tabs {
    overflow-x: auto;
    flex-wrap: nowrap;
    scrollbar-width: none;
  }
  .dating-tabs::-webkit-scrollbar {
    display: none;
  }
  .dating-tab {
    flex: none;
  }
  .dating-loading {
    display: none;
  }
}
@media (max-width: 540px) {
  .discover-grid {
    grid-template-columns: 1fr;
  }
  .match-grid {
    grid-template-columns: 1fr;
  }
  .chat-composer {
    flex-wrap: wrap;
  }
  .chat-input {
    min-width: 100%;
    order: 3;
  }
  .chat-send-btn {
    margin-left: auto;
  }
  .card-actions .btn {
    flex: 1;
  }
}
.unified-moderation-note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 13px 15px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: var(--panel);
  margin-bottom: 12px;
}
.unified-moderation-note > div {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
}
.unified-moderation-note p {
  margin: 0;
  line-height: 1.5;
}

.loves-toolbar {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) 170px 180px auto;
  gap: 10px;
  align-items: end;
  padding: 12px;
}
.loves-toolbar .field { margin: 0; }
.loves-count { align-self: center; justify-self: end; }
.loves-list { display: flex; flex-direction: column; gap: 8px; }
.love-row { display: flex; align-items: center; gap: 11px; padding: 11px; flex-wrap: wrap; }
.love-avatar-btn { width: 56px; height: 56px; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.04); padding: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex: none; }
.love-avatar-btn img { width: 100%; height: 100%; object-fit: cover; display: block; }
.love-copy { flex: 1; min-width: 190px; display: flex; flex-direction: column; gap: 2px; }
.love-title-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.love-title-row strong { font-size: 14px; }
.love-bio { margin: 2px 0; line-height: 1.45; }
.love-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.love-remove { color: var(--red); }
@media (max-width: 820px) {
  .loves-toolbar { grid-template-columns: 1fr 1fr; }
  .loves-count { justify-self: start; }
}
@media (max-width: 540px) {
  .loves-toolbar { grid-template-columns: 1fr; }
  .love-actions .btn { flex: 1; }
}
</style>
