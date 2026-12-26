<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  Check,
  Copy,
  Flag,
  Gamepad2,
  Heart,
  Link2,
  LoaderCircle,
  MessageSquare,
  Settings,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  VolumeX,
  Zap,
} from '@lucide/vue'
import ArticleModal from './ArticleModal.vue'
import DatingProfileCard from './DatingProfileCard.vue'
import DatingProfileEditor from './DatingProfileEditor.vue'
import PlatformReportModal from './PlatformReportModal.vue'
import NostrText from './NostrText.vue'
import ProfileAvatar from './ProfileAvatar.vue'
import ProfileUserIdentity from './ProfileUserIdentity.vue'
import StandardMediaAttachment from './StandardMediaAttachment.vue'
import ZapDialog from './ZapDialog.vue'
import { nostr } from '../lib/nostr'
import { profileService } from '../lib/profileService'
import { nip05Service } from '../lib/nip05Service'
import { socialGraphService } from '../lib/socialGraphService'
import { listService } from '../lib/listService'
import { socialInteractionService } from '../lib/socialInteractionService'
import { articleService, type ArticleRecord } from '../lib/articleService'
import { gamesService } from '../lib/gamesService'
import { datingService } from '../lib/datingService'
import { parseSocialPostEvent, type SocialPostRecord } from '../lib/socialProtocol'
import { verifySignedEvent, KINDS, shortNpub } from '../lib/protocol'
import { nip19 } from 'nostr-tools'
import { describeError, toast } from '../lib/ui'
import { navigateToProfile, profileHref, shareProfileUri } from '../lib/profileNavigation'

const props = defineProps<{ pubkey: string; initialTab?: string }>()

const PROFILE_TABS = ['posts', 'replies', 'reposts', 'articles', 'pinned', 'following', 'followers'] as const
type Tab = (typeof PROFILE_TABS)[number]
const tab = ref<Tab>('posts')
const loading = ref(true)
const busy = ref('')
const error = ref('')
const me = computed(() => nostr.pubkey.value?.toLowerCase() ?? '')
const target = computed(() => props.pubkey.toLowerCase())
const profile = computed(() => profileService.get(target.value))
const isMe = computed(() => target.value === me.value)
const graphState = computed(() => socialGraphService.profileGraphStateFor(target.value))
const counts = computed(() => graphState.value.counts)
const following = computed(() => graphState.value.following)
const followers = computed(() => graphState.value.followers)
const followingLoading = computed(() => graphState.value.loading)
const followingError = computed(() => graphState.value.error)
const followingHasEvent = computed(() => graphState.value.hasEvent)
const followingLimit = ref(24)
const followingVisible = computed(() => following.value.slice(0, followingLimit.value))
const hasMoreFollowing = computed(() => following.value.length > followingVisible.value.length)
const followingBusy = ref<Record<string, boolean>>({})
const followingActionError = ref('')
const isFollowing = computed(() => socialGraphService.isFollowing(target.value))
const mutual = computed(() => socialGraphService.mutualFollows(target.value))
const muted = computed(() => listService.isPubkeyMuted(target.value))
const datingSection = ref<HTMLElement | null>(null)
let profileGraphWatchStop: (() => void) | null = null
const activeGames = computed(() => {
  void gamesService.revision.value
  return gamesService
    .listGames({ view: 'global' })
    .filter((g) => (g.creator === target.value || g.participants.some((p) => p.pubkey === target.value)) && ['waiting', 'ready', 'active', 'final'].includes(g.status))
    .slice(0, 4)
})

const posts = ref<SocialPostRecord[]>([])
const articles = ref<ArticleRecord[]>([])
const pinned = ref<SocialPostRecord[]>([])
const repostedPosts = ref<SocialPostRecord[]>([])
const nip05Status = computed(() => (profile.value?.nip05 ? nip05Service.peek(profile.value.nip05, target.value) : null))
const nip05Verified = computed(() => !!profile.value?.nip05 && nip05Service.isVerified(profile.value.nip05, target.value))
const nip05Checking = ref(false)
const showZap = ref(false)
const articleModal = ref<ArticleRecord | null>(null)
const nip56Type = ref<'spam' | 'impersonation' | 'profanity' | 'other'>('other')
const copied = ref(false)
const reportNotice = ref('')
const platformReportOpen = ref(false)

// Dating integration state
const datingCard = computed(() => (isMe.value ? null : datingService.getCard(target.value)))
const datingProfile = computed(() => (isMe.value ? datingService.profile.value : null))
const loveState = computed(() => {
  void datingService.privateState.value
  void datingService.cards.value
  void datingService.clock.value
  void datingService.moderationState.value
  return datingService.loveState(target.value)
})
const loveBusy = ref(false)
const loveError = ref('')
const confirmBlock = ref(false)
let confirmBlockTimer: number | null = null
const blocked = computed(() => {
  void datingService.privateState.value
  return datingService.blocked.value.includes(target.value)
})

const rootPosts = computed(() => posts.value.filter((p) => !p.payload.replyTo && listService.isContentMuted({ eventId: p.eventId, authorPubkey: p.payload.authorPubkey, hashtags: p.payload.hashtags, text: `${p.payload.title}\n${p.payload.body}` }) === false && !listService.isDeleted(p.eventId, p.payload.authorPubkey)))
const replyPosts = computed(() => posts.value.filter((p) => !!p.payload.replyTo && !listService.isDeleted(p.eventId, p.payload.authorPubkey)))

function parseEvents(events: any[], author: string): SocialPostRecord[] {
  const out: SocialPostRecord[] = []
  for (const event of events) {
    if (event.kind !== KINDS.NOTE || event.pubkey.toLowerCase() !== author) continue
    try {
      if (!verifySignedEvent(event)) continue
      const payload = parseSocialPostEvent(event)
      out.push({ id: event.id, eventId: event.id, event, payload })
    } catch {
      /* skip malformed note */
    }
  }
  return out.sort((a, b) => b.payload.createdAt - a.payload.createdAt)
}

watch(
  () => followingVisible.value.map((c) => c.pubkey).join(','),
  () => {
    const pubkeys = followingVisible.value.map((c) => c.pubkey)
    if (pubkeys.length) profileService.ensureProfiles(pubkeys)
  },
  { immediate: true },
)

function normalizeProfileTab(value: string | null | undefined): Tab | null {
  return value && (PROFILE_TABS as readonly string[]).includes(value) ? (value as Tab) : null
}

function selectTab(next: Tab): void {
  tab.value = next
  followingActionError.value = ''
  if (typeof window === 'undefined' || typeof location === 'undefined') return
  if (!location.hash.startsWith('#/profile')) return
  const nextHash = profileHref(target.value, next === 'posts' ? undefined : next)
  if (location.hash !== nextHash) {
    try {
      window.history.replaceState(null, '', nextHash)
    } catch {
      /* ignore history errors */
    }
  }
}

let loadSeq = 0

async function load(): Promise<void> {
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  const pk = target.value
  profileService.ensureProfiles([pk])
  profileGraphWatchStop?.()
  profileGraphWatchStop = socialGraphService.watchProfile(pk)
  try {
    const [events, kind0, pinnedList, art] = await Promise.all([
      nostr.fetchEvents({ kinds: [KINDS.NOTE], authors: [pk], limit: 50 }, { timeoutMs: 4500 }).catch(() => []),
      nostr.fetchEvents({ kinds: [0], authors: [pk], limit: 2 }, { timeoutMs: 3000 }).catch(() => []),
      nostr.fetchEvents({ kinds: [KINDS.PINNED_NOTES], authors: [pk], limit: 1 }, { timeoutMs: 3000 }).catch(() => []),
      articleService.listAuthorArticles(pk).catch(() => []),
    ])
    for (const event of kind0) {
      try {
        if (verifySignedEvent(event)) profileService.ingestEvent(event)
      } catch {
        /* ignore */
      }
    }
    if (seq !== loadSeq || target.value !== pk) return
    posts.value = parseEvents(events, pk)
    articles.value = art
    const pinnedIds = pinnedList[0] && verifySignedEvent(pinnedList[0])
      ? pinnedList[0].tags.filter((t: string[]) => t[0] === 'e' && /^[0-9a-f]{64}$/i.test(t[1] ?? '')).map((t: string[]) => t[1].toLowerCase())
      : isMe.value
        ? [...listService.pinnedEventIds.value]
        : []
    if (pinnedIds.length) {
      const pinnedEvents = await nostr.fetchEvents({ ids: pinnedIds.slice(0, 20), limit: 20 }, { timeoutMs: 3000 }).catch(() => [])
      if (seq !== loadSeq || target.value !== pk) return
      pinned.value = parseEvents(pinnedEvents, pk)
    } else {
      pinned.value = []
    }
    const repostRecords = socialInteractionService.repostsForAuthor(pk)
    const repostIds = [...new Set(repostRecords.map((r) => r.targetId))].slice(0, 20)
    if (repostIds.length) {
      const repostEvents = await nostr.fetchEvents({ ids: repostIds, limit: 40 }, { timeoutMs: 3500 }).catch(() => [])
      const parsed: SocialPostRecord[] = []
      for (const event of repostEvents) {
        if (event.kind !== KINDS.NOTE) continue
        try {
          if (!verifySignedEvent(event)) continue
          parsed.push({ id: event.id, eventId: event.id, event, payload: parseSocialPostEvent(event) })
        } catch {
          /* skip */
        }
      }
      if (seq !== loadSeq || target.value !== pk) return
      repostedPosts.value = parsed
    } else {
      repostedPosts.value = []
    }
    await socialGraphService.loadProfileGraph(pk, { force: true }).catch(() => null)
    if (seq !== loadSeq || target.value !== pk) return
    if (!isMe.value) {
      void datingService.fetchProfileCard(pk).catch(() => null)
    }
    const prof = profile.value
    if (prof?.nip05) {
      nip05Checking.value = true
      void nip05Service.verify(prof.nip05, pk).finally(() => {
        nip05Checking.value = false
      })
    }
  } catch (err) {
    error.value = describeError(err)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.pubkey,
  () => {
    tab.value = normalizeProfileTab(props.initialTab) ?? 'posts'
    followingLimit.value = 24
    followingBusy.value = {}
    followingActionError.value = ''
    confirmBlock.value = false
    loveError.value = ''
    error.value = ''
    platformReportOpen.value = false
    void load()
  },
  { immediate: true },
)

watch(
  () => props.initialTab,
  async (value) => {
    const next = normalizeProfileTab(value)
    if (next) tab.value = next
    if (value === 'dating' && isMe.value) {
      await nextTick()
      datingSection.value?.scrollIntoView({ block: 'start' })
    }
  },
  { immediate: true },
)

function reloadFollowing(): void {
  followingActionError.value = ''
  void socialGraphService.loadProfileGraph(target.value, { force: true })
}

async function unfollowContact(contact: { pubkey: string; npub?: string; name?: string }): Promise<void> {
  const pk = contact.pubkey
  if (followingBusy.value[pk]) return
  followingBusy.value = { ...followingBusy.value, [pk]: true }
  followingActionError.value = ''
  try {
    await socialGraphService.unfollow(pk)
    const label = profileService.displayName(pk, contact.name || contact.npub || shortNpub(pk, 12, 4))
    toast(`Unfollowed ${label}`, 'success')
  } catch (err) {
    const message = describeError(err)
    followingActionError.value = message
    error.value = message
    toast(message, 'error')
  } finally {
    const next = { ...followingBusy.value }
    delete next[pk]
    followingBusy.value = next
  }
}

async function toggleFollow(): Promise<void> {
  if (busy.value || isMe.value) return
  busy.value = 'follow'
  error.value = ''
  try {
    if (isFollowing.value) {
      await socialGraphService.unfollow(target.value)
      toast('Unfollowed', 'success')
    } else {
      await socialGraphService.follow(target.value, profile.value?.displayName ?? '')
      toast('Following — Kind 3 contact list updated', 'success')
    }
  } catch (err) {
    const message = describeError(err)
    error.value = message
    toast(message, 'error')
  } finally {
    busy.value = ''
  }
}

async function toggleMute(): Promise<void> {
  if (busy.value) return
  busy.value = 'mute'
  error.value = ''
  try {
    if (muted.value) await listService.unmutePubkey(target.value)
    else await listService.mutePubkey(target.value)
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = ''
  }
}

async function toggleBlock(): Promise<void> {
  if (busy.value || isMe.value) return
  if (!blocked.value && !confirmBlock.value) {
    confirmBlock.value = true
    if (confirmBlockTimer) clearTimeout(confirmBlockTimer)
    confirmBlockTimer = window.setTimeout(() => {
      confirmBlock.value = false
      confirmBlockTimer = null
    }, 4500)
    return
  }
  if (confirmBlockTimer) clearTimeout(confirmBlockTimer)
  confirmBlockTimer = null
  confirmBlock.value = false
  busy.value = 'block'
  error.value = ''
  try {
    if (blocked.value) {
      await datingService.unblock(target.value)
      toast('Member unblocked.', 'success')
    } else {
      await datingService.block(target.value)
      toast('Member blocked. They cannot interact with your Dating profile.', 'success')
    }
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = ''
  }
}

async function copyText(text: string, message: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    toast(message, 'success')
    setTimeout(() => {
      copied.value = false
    }, 1600)
  } catch {
    toast(text, 'info')
  }
}

async function copyPublicId(): Promise<void> {
  await copyText(nostrValue(), 'Public identifier copied')
}

function nostrValue(): string {
  return `nostr:${nip19.npubEncode(target.value)}`
}

async function shareProfile(): Promise<void> {
  const uri = shareProfileUri(target.value)
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ title: profile.value?.displayName || profile.value?.name || 'Nostr profile', text: uri, url: `${location.origin}${location.pathname}${profileHref(target.value)}` })
      return
    }
  } catch {
    /* user cancelled or share unavailable: fall back to copy */
  }
  await copyText(uri, 'Profile share link copied')
}

async function sendLove(): Promise<void> {
  if (loveBusy.value || !loveState.value.canLike) return
  loveBusy.value = true
  loveError.value = ''
  try {
    const res = await datingService.like(target.value)
    toast(res.matched ? 'It’s a mutual match! Your Love was sent privately.' : 'Love sent privately and encrypted.', 'success')
  } catch (err) {
    loveError.value = describeError(err)
    toast(loveError.value, 'error')
  } finally {
    loveBusy.value = false
  }
}

async function removeLove(): Promise<void> {
  if (loveBusy.value || !loveState.value.canRemoveLove) return
  loveBusy.value = true
  loveError.value = ''
  try {
    const res = await datingService.unlike(target.value)
    if (res.withdrawn) {
      toast('Love removed. Existing matches and conversations were kept.', 'success')
    }
  } catch (err) {
    loveError.value = describeError(err)
    toast(loveError.value, 'error')
  } finally {
    loveBusy.value = false
  }
}

function openSettings(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('nw:open-settings'))
}

async function publishNip56(): Promise<void> {
  if (busy.value) return
  busy.value = 'report'
  error.value = ''
  reportNotice.value = ''
  try {
    await socialInteractionService.publishNip56Report({ targetPubkey: target.value, report: nip56Type.value })
    reportNotice.value = 'NIP-56 report published to relays.'
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = ''
  }
}

function when(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function nameFor(pk: string, fallback?: string): string {
  return profileService.displayName(pk, fallback || shortNpub(pk, 12, 5))
}

function openRelatedProfile(pk: string): void {
  navigateToProfile(pk)
}

function openPost(eventId: string): void {
  try {
    location.hash = `#/social?post=${encodeURIComponent(eventId)}`
  } catch {
    /* ignore */
  }
}

onBeforeUnmount(() => {
  loadSeq++
  profileGraphWatchStop?.()
  profileGraphWatchStop = null
  if (confirmBlockTimer) clearTimeout(confirmBlockTimer)
})
</script>

<template>
  <div class="profile-content" data-testid="public-profile-page" :data-profile-pubkey="target">
    <header class="profile-head">
      <ProfileAvatar :pubkey="target" :name="profile?.displayName" size="lg" />
      <div class="profile-head-copy">
        <div class="profile-name-row">
          <h2>{{ profile?.displayName || profile?.name || shortNpub(target, 14, 5) }}</h2>
          <span v-if="profile?.name && profile.name !== profile.displayName" class="muted">@{{ profile.name }}</span>
        </div>
        <div class="profile-badges">
          <span v-if="nip05Verified" class="badge badge-green" data-testid="profile-nip05-verified">
            <ShieldCheck :size="11" /> Verified {{ profile?.nip05 }}
          </span>
          <span v-else-if="profile?.nip05" class="badge" data-testid="profile-nip05-unverified">
            {{ nip05Checking ? 'Checking' : 'Unverified' }} {{ profile.nip05 }}
          </span>
          <span v-if="mutual" class="badge badge-violet">Mutual follow</span>
          <span v-if="isMe" class="badge">Your profile</span>
          <span v-if="!profile" class="badge">Metadata unavailable — showing npub</span>
        </div>
        <p v-if="profile?.about" class="profile-about" data-testid="profile-about">{{ profile.about }}</p>
        <div class="profile-links">
          <a v-if="profile?.website" :href="profile.website" target="_blank" rel="noopener noreferrer" class="text-link">{{ profile.website }}</a>
          <span v-if="profile?.lud16" class="badge"><Zap :size="11" /> {{ profile.lud16 }}</span>
          <button type="button" class="npub-copy mono" title="Copy public identifier" data-testid="profile-npub" @click="copyPublicId">
            {{ nip19.npubEncode(target) }} <Copy :size="11" />
          </button>
        </div>
      </div>
      <div class="profile-counts">
        <strong data-testid="profile-following-count">{{ counts?.following ?? (following.length || '—') }} following</strong>
        <strong data-testid="profile-followers-count">{{ counts?.followers ?? (followers.length || '—') }} followers</strong>
        <span class="muted mono" :title="target">{{ shortNpub(target, 16, 6) }}</span>
      </div>
    </header>

    <div class="profile-actions">
      <template v-if="!isMe">
        <button type="button" class="btn btn-primary btn-sm" :disabled="busy === 'follow'" data-testid="profile-follow-btn" @click="toggleFollow">
          <LoaderCircle v-if="busy === 'follow'" :size="13" class="spin" />
          <UserMinus v-else-if="isFollowing" :size="13" />
          <UserPlus v-else :size="13" />
          {{ busy === 'follow' ? 'Updating…' : isFollowing ? 'Unfollow' : 'Follow' }}
        </button>
        <a class="btn btn-outline btn-sm" :href="`#/messenger?peer=${target}`" data-testid="profile-message-btn">
          <MessageSquare :size="13" /> Message
        </a>
        <a class="btn btn-outline btn-sm" :href="`#/games?invite=${target}`" data-testid="profile-invite-game-btn">
          <Gamepad2 :size="13" /> Invite to game
        </a>
        <button type="button" class="btn btn-outline btn-sm" data-testid="profile-share-btn" @click="shareProfile">
          <component :is="copied ? Check : Copy" :size="13" /> Share
        </button>
        <button type="button" class="btn btn-outline btn-sm" data-testid="profile-copy-npub-btn" @click="copyPublicId">
          <Copy :size="13" /> Copy npub
        </button>
        <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'block'" data-testid="profile-block-btn" @click="toggleBlock">
          <UserMinus :size="13" /> {{ blocked ? 'Unblock' : confirmBlock ? 'Confirm block' : 'Block' }}
        </button>
        <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'mute'" data-testid="profile-mute-btn" @click="toggleMute">
          <VolumeX :size="13" /> {{ muted ? 'Unmute' : 'Mute' }}
        </button>
        <button type="button" class="btn btn-outline btn-sm" data-testid="profile-report-btn" @click="platformReportOpen = true">
          <Flag :size="13" /> Report user
        </button>
        <button type="button" class="btn btn-outline btn-sm" data-testid="profile-zap-btn" @click="showZap = true">
          <Zap :size="13" /> Zap
        </button>
      </template>
      <template v-else>
        <button type="button" class="btn btn-primary btn-sm" data-testid="profile-edit-btn" @click="openSettings">
          <Settings :size="13" /> Edit profile
        </button>
        <a class="btn btn-outline btn-sm" href="#/dating" data-testid="profile-dating-open-btn">
          <Heart :size="13" /> Open Dating
        </a>
        <a class="btn btn-outline btn-sm" href="#/dating?tab=settings" data-testid="profile-dating-settings-btn">
          <Settings :size="13" /> Dating settings
        </a>
        <a class="btn btn-outline btn-sm" href="#/social" data-testid="profile-open-social-self-btn">
          <Users :size="13" /> Open Social
        </a>
      </template>
    </div>

    <div v-if="!isMe" class="love-panel panel" data-testid="profile-love-panel">
      <div class="love-copy">
        <span class="field-label">Dating Love</span>
        <strong v-if="loveState.loved">You have sent Love to {{ profile?.displayName || profile?.name || shortNpub(target, 12, 4) }}</strong>
        <strong v-else>Express interest privately with Dating Love</strong>
        <span class="muted small">
          Love is delivered using the existing NIP-44 encrypted Dating messaging protocol. Only you and the recipient can read it; withdrawing Love is a signed protocol-level Unlike and does not end an existing Match.
        </span>
      </div>
      <div class="love-actions">
        <template v-if="!loveState.loved">
          <button
            type="button"
            class="btn btn-primary love-btn"
            data-testid="profile-love-btn"
            data-love-state="none"
            :disabled="loveBusy || !loveState.canLike"
            :title="loveState.reason || 'Send encrypted Dating Love'"
            @click="sendLove"
          >
            <LoaderCircle v-if="loveBusy" :size="15" class="spin" /><Heart v-else :size="15" /> Love
          </button>
        </template>
        <template v-else>
          <span class="btn btn-sm love-loved-state" data-testid="profile-love-state" data-love-state="loved">
            <Heart :size="14" fill="currentColor" /> Loved
          </span>
          <button
            type="button"
            class="btn btn-outline btn-sm love-remove-btn"
            data-testid="profile-remove-love-btn"
            :disabled="loveBusy"
            @click="removeLove"
          >
            <LoaderCircle v-if="loveBusy" :size="13" class="spin" /><Heart v-else :size="13" />
            Remove Love
          </button>
        </template>
        <span v-if="loveState.matched" class="badge badge-green" data-testid="profile-love-matched">Matched</span>
        <a v-if="loveState.matched && loveState.matchId" class="btn btn-outline btn-sm" :href="`#/dating?tab=messages&match=${loveState.matchId}`" data-testid="profile-love-open-chat-btn">
          <MessageSquare :size="13" /> Open conversation
        </a>
        <span v-if="loveState.reason && !loveState.loved" class="muted small" data-testid="profile-love-reason">{{ loveState.reason }}</span>
        <a v-if="!loveState.hasDatingProfile" class="text-link" :href="profileHref(me, 'dating')" data-testid="profile-create-dating-link">Create your Dating profile to send Love</a>
        <a v-if="!loveState.loved && loveState.matched" class="text-link" :href="`#/dating?tab=messages&match=${loveState.matched ? loveState.matchId : ''}`">Open existing match</a>
      </div>
      <div v-if="loveError" class="banner banner-error" data-testid="profile-love-error">{{ loveError }}</div>
    </div>

    <!-- Dedicated Dating section integrated into every public profile -->
    <section id="profile-dating" ref="datingSection" class="profile-dating-section panel" data-testid="profile-dating-section">
      <div class="dating-section-head">
        <div>
          <h3><Heart :size="16" /> Dating</h3>
          <p class="muted small">
            {{ isMe
              ? 'Create or edit your Dating profile here. Only the fields and photos you publish according to your privacy settings are visible to others.'
              : 'Public Dating profile information shown according to the owner’s privacy settings. Hidden, matches-only and private fields/photos are never shown here.' }}
          </p>
        </div>
        <span v-if="isMe && datingProfile" class="badge" data-testid="profile-dating-visibility">{{ datingProfile.visibility }}</span>
        <span v-if="!isMe && datingCard" class="badge badge-violet">Public Dating card</span>
      </div>
      <template v-if="isMe">
        <DatingProfileEditor />
        <p class="muted small">
          Looking for dating discovery, matches, messages or privacy preferences? Open
          <a class="text-link" href="#/dating">Dating</a> or <a class="text-link" href="#/dating?tab=settings">Dating settings</a>.
        </p>
      </template>
      <template v-else-if="datingCard">
        <DatingProfileCard :card="datingCard" :owner-pubkey="target" />
        <p class="muted small">
          Dating photos and fields shown here are the public discoverable subset chosen by the owner. Matches-only and private photos require an active Match.
        </p>
      </template>
      <div v-else class="dating-unavailable">
        <Heart :size="18" />
        <strong>No public Dating profile</strong>
        <span class="muted small">This member has no discoverable Dating card, or their Dating profile is hidden, unavailable or inactive. Private Dating data is never exposed here.</span>
      </div>
    </section>

    <div v-if="activeGames.length" class="profile-games" data-testid="profile-games">
      <span class="field-label">Active games</span>
      <div class="profile-games-list">
        <a v-for="g in activeGames" :key="g.gameId" class="profile-game-link" :href="`#/games?game=${encodeURIComponent(g.gameId)}`">
          <Gamepad2 :size="12" /> {{ g.title }} <span class="muted">· {{ g.gameTypeName }} · {{ g.status }}</span>
        </a>
      </div>
    </div>

    <details v-if="!isMe" class="nip56-row">
      <summary class="small muted">Report to Nostr relays (NIP-56)</summary>
      <div class="nip56-controls">
        <label class="small muted" for="profile-nip56-type">Report type</label>
        <select id="profile-nip56-type" v-model="nip56Type" class="select select-sm">
          <option value="spam">Spam</option>
          <option value="impersonation">Impersonation</option>
          <option value="profanity">Profanity</option>
          <option value="other">Other</option>
        </select>
        <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'report'" @click="publishNip56">Publish NIP-56 report</button>
        <span v-if="reportNotice" class="small badge badge-green">{{ reportNotice }}</span>
      </div>
    </details>

    <div v-if="error" class="banner banner-error" data-testid="profile-error">{{ error }}</div>

    <nav class="profile-tabs" aria-label="Profile sections">
      <button
        v-for="t in PROFILE_TABS"
        :key="t"
        type="button"
        class="profile-tab"
        :class="{ active: tab === t }"
        :data-testid="`profile-tab-${t}`"
        :aria-current="tab === t ? 'page' : undefined"
        @click="selectTab(t)"
      >
        {{ t === 'following' ? (isMe ? 'My Following' : 'Following') : t[0].toUpperCase() + t.slice(1) }}
      </button>
    </nav>

    <div v-if="loading" class="profile-loading"><LoaderCircle :size="15" class="spin" /> Loading profile from relays…</div>
    <template v-else>
      <div v-if="tab === 'posts'" class="profile-list">
        <div v-if="!rootPosts.length" class="muted small">No public posts found on the configured read relays.</div>
        <article v-for="post in rootPosts" :key="post.eventId" class="profile-post" data-testid="profile-post" @click="openPost(post.eventId)">
          <div class="profile-post-head">
            <strong>{{ nameFor(post.payload.authorPubkey) }}</strong>
            <span class="muted small">{{ when(post.payload.createdAt) }}</span>
          </div>
          <h4 v-if="post.payload.title">{{ post.payload.title }}</h4>
          <p><NostrText :text="post.payload.body" /></p>
          <div v-if="post.payload.attachments?.length" class="profile-media">
            <StandardMediaAttachment v-for="att in post.payload.attachments" :key="att.url" :attachment="att" />
          </div>
        </article>
      </div>
      <div v-else-if="tab === 'replies'" class="profile-list">
        <div v-if="!replyPosts.length" class="muted small">No replies found.</div>
        <article v-for="post in replyPosts" :key="post.eventId" class="profile-post" data-testid="profile-post" @click="openPost(post.eventId)">
          <div class="profile-post-head"><strong>{{ nameFor(post.payload.authorPubkey) }}</strong><span class="muted small">{{ when(post.payload.createdAt) }}</span></div>
          <p><NostrText :text="post.payload.body" /></p>
        </article>
      </div>
      <div v-else-if="tab === 'reposts'" class="profile-list">
        <div v-if="!repostedPosts.length" class="muted small">No reposts found.</div>
        <article v-for="post in repostedPosts" :key="post.eventId" class="profile-post" data-testid="profile-post" @click="openPost(post.eventId)">
          <div class="profile-post-head"><strong>Reposted {{ nameFor(post.payload.authorPubkey) }}</strong><span class="muted small">{{ when(post.payload.createdAt) }}</span></div>
          <p><NostrText :text="post.payload.body" /></p>
        </article>
      </div>
      <div v-else-if="tab === 'articles'" class="profile-list">
        <div v-if="!articles.length" class="muted small">No long-form articles found.</div>
        <article v-for="article in articles" :key="article.eventId" class="profile-post" data-testid="profile-article" @click="articleModal = article">
          <h4>{{ article.title }}</h4>
          <p class="muted small">{{ when(article.publishedAt) }} · {{ article.summary || article.content.slice(0, 140) }}</p>
        </article>
      </div>
      <div v-else-if="tab === 'pinned'" class="profile-list">
        <div v-if="!pinned.length" class="muted small">No pinned notes.</div>
        <article v-for="post in pinned" :key="post.eventId" class="profile-post" data-testid="profile-post" @click="openPost(post.eventId)">
          <h4 v-if="post.payload.title">{{ post.payload.title }}</h4>
          <p><NostrText :text="post.payload.body" /></p>
        </article>
      </div>
      <section v-else-if="tab === 'following'" class="profile-following-section" data-testid="profile-following-section" aria-labelledby="profile-following-heading">
        <div class="following-head">
          <div>
            <h3 id="profile-following-heading">{{ isMe ? 'My Following' : 'Following' }}</h3>
            <p class="muted small">
              {{ isMe
                ? 'People you follow. This list is your signed NIP-02 Kind 3 contact list and updates everywhere in Nostr Pub.'
                : `Public NIP-02 Kind 3 contact list published by ${profile?.displayName || profile?.name || shortNpub(target, 12, 4)}.` }}
            </p>
          </div>
          <span class="badge" data-testid="profile-following-list-count">
            <Users :size="11" /> {{ following.length }} contact{{ following.length === 1 ? '' : 's' }}
          </span>
        </div>
        <div v-if="followingActionError" class="banner banner-error" data-testid="profile-following-action-error">{{ followingActionError }}</div>
        <div v-if="followingError" class="banner banner-error following-error" data-testid="profile-following-error">
          <span>{{ followingError }}</span>
          <button type="button" class="btn btn-outline btn-sm" data-testid="profile-following-retry" @click="reloadFollowing">Retry</button>
        </div>
        <div v-if="followingLoading && !following.length" class="profile-loading" data-testid="profile-following-loading">
          <LoaderCircle :size="14" class="spin" /> Loading Kind 3 contact list from relays…
        </div>
        <div v-else-if="!following.length && !followingError" class="profile-following-empty panel" data-testid="profile-following-empty">
          <Users :size="22" />
          <div>
            <strong>{{ isMe ? 'You are not following anyone yet' : 'No Following contacts' }}</strong>
            <p class="muted small">
              {{ isMe
                ? 'Open any profile and select Follow, or find people in Social. Your follows are published as a standard Kind 3 contact list.'
                : followingHasEvent
                  ? 'This user has published an empty Kind 3 contact list.'
                  : 'No Kind 3 contact list was found for this user on the configured relays.' }}
            </p>
          </div>
          <a v-if="isMe" class="btn btn-outline btn-sm" href="#/social">Find people in Social</a>
        </div>
        <div v-else-if="following.length" class="profile-list" data-testid="profile-following-list">
          <div
            v-for="contact in followingVisible"
            :key="contact.pubkey"
            class="profile-user-row profile-following-row"
            data-testid="profile-following-row"
            :data-pubkey="contact.pubkey"
          >
            <a class="profile-user-link" :href="profileHref(contact.pubkey)" data-testid="profile-following-profile-link">
              <ProfileUserIdentity :pubkey="contact.pubkey" :petname="contact.name" />
            </a>
            <span class="badge badge-green following-status-badge" data-testid="profile-following-status">Following</span>
            <button
              v-if="isMe"
              type="button"
              class="btn btn-outline btn-sm following-unfollow-btn"
              :disabled="!!followingBusy[contact.pubkey]"
              :aria-label="`Unfollow ${profileService.displayName(contact.pubkey, contact.name || shortNpub(contact.pubkey, 10, 4))}`"
              data-testid="profile-following-unfollow"
              @click="unfollowContact(contact)"
            >
              <LoaderCircle v-if="followingBusy[contact.pubkey]" :size="13" class="spin" />
              <UserMinus v-else :size="13" />
              {{ followingBusy[contact.pubkey] ? 'Unfollowing…' : 'Unfollow' }}
            </button>
          </div>
          <button
            v-if="hasMoreFollowing"
            type="button"
            class="btn btn-outline btn-sm profile-load-more"
            data-testid="profile-following-load-more"
            @click="followingLimit += 24"
          >
            Show more contacts ({{ followingVisible.length }} of {{ following.length }})
          </button>
        </div>
      </section>
      <div v-else class="profile-list">
        <div v-if="!followers.length" class="muted small">No followers loaded.</div>
        <div v-for="follower in followers" :key="follower.pubkey" class="profile-user-row" data-testid="profile-follower-row" :data-pubkey="follower.pubkey">
          <a class="profile-user-link" :href="profileHref(follower.pubkey)" data-testid="profile-follower-profile-link">
            <ProfileUserIdentity :pubkey="follower.pubkey" />
          </a>
        </div>
      </div>
    </template>

    <ZapDialog
      v-if="showZap"
      :recipient-pubkey="target"
      :recipient-name="profile?.displayName || profile?.name"
      @close="showZap = false"
    />
    <ArticleModal
      v-if="articleModal"
      :article="articleModal"
      @close="articleModal = null"
      @saved="articleModal = null"
    />
    <PlatformReportModal
      v-if="platformReportOpen"
      target-type="profile"
      :target-id="target"
      :target-pubkey="target"
      :target-label="`profile ${profile?.displayName || profile?.name || shortNpub(target, 14, 5)}`"
      @close="platformReportOpen = false"
      @submitted="platformReportOpen = false"
    />
  </div>
</template>

<style scoped>
.profile-content { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.profile-head { display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
.profile-head-copy { flex: 1; min-width: 220px; display: flex; flex-direction: column; gap: 5px; }
.profile-name-row { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.profile-name-row h2 { font-size: 22px; line-height: 1.15; overflow-wrap: anywhere; }
.profile-badges { display: flex; gap: 5px; flex-wrap: wrap; }
.profile-about { white-space: pre-wrap; color: var(--text-soft); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.profile-links { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.text-link { color: var(--accent-2); font-size: 12px; overflow-wrap: anywhere; }
.profile-links .text-link { color: var(--accent-2); }
.npub-copy { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--border); background: rgba(255,255,255,0.03); color: var(--text-soft); font-size: 10.5px; padding: 3px 7px; border-radius: 99px; cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.npub-copy:hover { border-color: var(--border-strong); color: var(--text); }
.profile-counts { display: flex; flex-direction: column; gap: 3px; align-items: flex-end; font-size: 12px; color: var(--text-soft); }
.profile-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.love-panel { padding: 12px; display: flex; flex-direction: column; gap: 9px; border-color: rgba(244, 114, 182, 0.35); background: linear-gradient(135deg, rgba(244, 114, 182, 0.08), rgba(255,255,255,0.02)); }
.love-copy { display: flex; flex-direction: column; gap: 3px; }
.love-copy strong { font-size: 13.5px; }
.love-actions { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
.love-btn { min-width: 118px; justify-content: center; }
.love-loved-state { background: rgba(244, 114, 182, 0.18); border: 1px solid rgba(244, 114, 182, 0.55); color: #f9a8d4; gap: 4px; }
.love-remove-btn { color: var(--text-soft); }
.profile-dating-section { padding: 14px; display: flex; flex-direction: column; gap: 10px; scroll-margin-top: 90px; }
.dating-section-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; align-items: flex-start; }
.dating-section-head h3 { font-size: 15px; display: flex; align-items: center; gap: 6px; }
.dating-unavailable { display: flex; flex-direction: column; align-items: center; gap: 5px; text-align: center; padding: 18px 10px; color: var(--faint); }
.dating-unavailable strong { color: var(--text); }
.nip56-row { border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; }
.nip56-row summary { cursor: pointer; }
.nip56-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 7px; }
.select-sm { width: auto; min-height: 32px; padding: 4px 8px; font-size: 12px; }
.profile-tabs { display: flex; gap: 4px; overflow-x: auto; padding-bottom: 2px; }
.profile-tab { border: 1px solid var(--border); background: transparent; color: var(--muted); border-radius: 99px; padding: 5px 11px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.profile-tab.active { color: var(--text); border-color: rgba(255,255,255,0.35); background: rgba(255,255,255,0.08); }
.profile-loading { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px; }
.profile-list { display: flex; flex-direction: column; gap: 8px; }
.profile-post { padding: 10px; border: 1px solid var(--border); border-radius: 11px; background: rgba(255,255,255,0.025); cursor: pointer; display: flex; flex-direction: column; gap: 5px; }
.profile-post h4 { font-size: 14px; font-weight: 700; }
.profile-post p { color: var(--text-soft); font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
.profile-post-head { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
.profile-media { display: grid; gap: 6px; }
.profile-user-row { display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.02); border: 1px solid var(--border); border-radius: 10px; padding: 7px 9px; color: inherit; text-align: left; min-width: 0; }
.profile-user-row.profile-following-row { justify-content: space-between; flex-wrap: wrap; }
.profile-user-link { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; color: inherit; text-decoration: none; }
.profile-user-link:hover .pui-name { text-decoration: underline; }
.profile-user-link:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 2px; border-radius: 8px; }
.profile-following-section { display: flex; flex-direction: column; gap: 9px; }
.following-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.following-head h3 { font-size: 15px; }
.following-head p { margin-top: 2px; max-width: 600px; }
.following-error { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.profile-following-empty { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 14px; color: var(--muted); }
.profile-following-empty strong { color: var(--text); }
.profile-following-empty p { margin-top: 2px; }
.following-status-badge { flex: none; }
.following-unfollow-btn { flex: none; }
.profile-load-more { align-self: center; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.profile-games { display: flex; flex-direction: column; gap: 5px; }
.profile-games-list { display: flex; flex-direction: column; gap: 4px; }
.profile-game-link { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-soft); }
.profile-game-link:hover { color: var(--text); text-decoration: underline; }
@media (max-width: 560px) {
  .profile-counts { align-items: flex-start; }
  .profile-name-row h2 { font-size: 19px; }
}
</style>
