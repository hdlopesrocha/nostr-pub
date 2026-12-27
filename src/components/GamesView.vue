<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  BookOpen, Check, Clock, Coins, Copy, Crown, Eye, Gamepad2, Globe, Grid3X3, LoaderCircle, Plus, RefreshCw, Search, ShieldCheck, Spade, Trophy, UserPlus, Users, Wifi, WifiOff, X,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import GameCard from './GameCard.vue'
import GameRoom from './GameRoom.vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService, type GameInvitationRecord, type GameSummary } from '../lib/gamesService'
import { GAME_TYPES, GAME_TYPE_INFO, type GameType, type GameRuleset } from '../lib/gameRules'
import { messengerService } from '../lib/messengerService'
import { describeError, toast } from '../lib/ui'
import { shortNpub } from '../lib/protocol'
import { navigateToProfile, profileHref } from '../lib/profileNavigation'

type TabId = 'discover' | 'global' | 'following' | 'mine' | 'invitations' | 'active' | 'spectating' | 'history'
const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'discover', label: 'Discover Games' },
  { id: 'global', label: 'Global Games' },
  { id: 'following', label: 'Following Games' },
  { id: 'mine', label: 'My Games' },
  { id: 'invitations', label: 'Invitations' },
  { id: 'active', label: 'Active Games' },
  { id: 'spectating', label: 'Spectating' },
  { id: 'history', label: 'Game History' },
]

const revision = computed(() => gamesService.revision.value)
const activeTab = ref<TabId>('discover')
const selectedGameId = ref('')
const profileFromGames = ref(false)

const filterType = ref<GameType | ''>('')
const filterStatus = ref('')
const filterRuleset = ref('')
const filterAvailable = ref(false)
const myFilter = ref<'all' | 'created' | 'joined' | 'waiting' | 'active' | 'completed' | 'cancelled' | 'watching'>('all')

const showCreate = ref(false)
const creating = ref(false)
const createError = ref('')
const createForm = reactive({
  gameType: 'chess' as GameType,
  title: '',
  visibility: 'public' as 'public' | 'private',
  maxPlayers: 4,
  spectatorPolicy: 'allowed' as 'allowed' | 'none',
  timeControlKey: 'none',
  invitees: '',
  inviteMessage: '',
})

const showInvite = ref(false)
const inviterBusy = ref(false)
const inviteError = ref('')
const inviteForm = reactive({ gameId: '', recipient: '', message: '' })
const rulesGameType = ref<GameType | null>(null)

const rulesetOptions = computed(() => {
  const map = new Map<string, string>()
  for (const t of GAME_TYPES) {
    const r = GAME_TYPE_INFO[t].ruleset
    map.set(r.id, `${r.name} v${r.version}`)
  }
  return [...map.entries()].map(([id, label]) => ({ id, label }))
})

const allPublicSummaries = computed(() => {
  void revision.value
  return gamesService.listGames({ view: 'global' })
})
const activeCount = computed(() => {
  void revision.value
  return gamesService.listGames({ view: 'active' }).length
})
const invitations = computed<GameInvitationRecord[]>(() => {
  void revision.value
  return gamesService.getInvitations()
})
const pendingIncoming = computed(() => invitations.value.filter((i) => i.direction === 'incoming' && i.status === 'pending'))
const pendingOutgoing = computed(() => invitations.value.filter((i) => i.direction === 'outgoing' && i.status === 'pending'))
const pendingCount = computed(() => pendingIncoming.value.length)
const watchedCount = computed(() => {
  void revision.value
  return gamesService.listGames({ view: 'spectating' }).length
})

function filteredList(view: 'global' | 'following' | 'mine' | 'active' | 'spectating' | 'history'): GameSummary[] {
  void revision.value
  let list = gamesService.listGames({
    view,
    gameType: filterType.value,
    status: filterStatus.value || undefined,
    ruleset: filterRuleset.value || undefined,
    availableOnly: filterAvailable.value,
  })
  if (view === 'mine' && myFilter.value !== 'all') {
    list = list.filter((g) => {
      switch (myFilter.value) {
        case 'created':
          return g.isCreator
        case 'joined':
          return g.isParticipant && !g.isCreator
        case 'waiting':
          return ['waiting', 'ready', 'invitation-pending'].includes(g.status)
        case 'active':
          return ['active', 'final'].includes(g.status)
        case 'completed':
          return g.status === 'completed'
        case 'cancelled':
          return g.status === 'cancelled'
        case 'watching':
          return g.isWatched
        default:
          return true
      }
    })
  }
  return list
}
const globalGames = computed(() => filteredList('global'))
const followingGames = computed(() => filteredList('following'))
const myGames = computed(() => filteredList('mine'))
const activeGames = computed(() => filteredList('active'))
const spectatingGames = computed(() => filteredList('spectating'))
const historyGames = computed(() => filteredList('history'))

const contacts = computed(() => messengerService.contacts.value)
const inviteableGames = computed(() => {
  void revision.value
  return gamesService
    .listGames({ view: 'mine', includePrivate: true })
    .filter((g) => (g.isParticipant || g.isCreator) && ['waiting', 'ready', 'invitation-pending'].includes(g.status))
})
const rulesInfo = computed(() => (rulesGameType.value ? GAME_TYPE_INFO[rulesGameType.value] : null))
const createInfo = computed(() => GAME_TYPE_INFO[createForm.gameType])

function parseLocation(): void {
  try {
    const hash = location.hash
    if (!hash.startsWith('#/games')) return
    const q = hash.indexOf('?')
    if (q < 0) return
    const params = new URLSearchParams(hash.slice(q + 1))
    const tab = params.get('tab')
    if (tab && TABS.some((t) => t.id === tab)) activeTab.value = tab as TabId
    const game = params.get('game')
    if (game) selectedGameId.value = game
    const invite = params.get('invite')
    if (invite) {
      const pk = invite.trim()
      openInviteModal(params.get('inviteGame') ?? '', pk)
    }
  } catch {
    /* ignore malformed hash */
  }
}

function updateHash(): void {
  const params = new URLSearchParams()
  if (selectedGameId.value) params.set('game', selectedGameId.value)
  else params.set('tab', activeTab.value)
  const query = params.toString()
  const next = `#/games${query ? `?${query}` : ''}`
  if (location.hash !== next) {
    try {
      history.replaceState(null, '', `${location.pathname}${location.search}${next}`)
    } catch {
      /* ignore */
    }
  }
}

function switchTab(tab: TabId): void {
  activeTab.value = tab
  selectedGameId.value = ''
  updateHash()
}

function openGame(gameId: string): void {
  selectedGameId.value = gameId
  updateHash()
  void gamesService.refreshGame(gameId)
}

function closeGame(): void {
  selectedGameId.value = ''
  updateHash()
}

function openProfile(pubkey: string): void {
  if (!/^[0-9a-f]{64}$/i.test(pubkey)) return
  navigateToProfile(pubkey)
}

function openCreate(gameType?: GameType): void {
  if (gameType) createForm.gameType = gameType
  createForm.title = ''
  createForm.visibility = 'public'
  createForm.spectatorPolicy = 'allowed'
  createForm.timeControlKey = 'none'
  createForm.invitees = ''
  createForm.inviteMessage = ''
  createForm.maxPlayers = GAME_TYPE_INFO[createForm.gameType].defaultMaxPlayers
  createError.value = ''
  showCreate.value = true
}

function onGameTypeChange() {
  createForm.maxPlayers = GAME_TYPE_INFO[createForm.gameType].defaultMaxPlayers
}

const TIME_CONTROLS: Record<string, { initialMs: number; incrementMs: number } | null> = {
  none: null,
  '3+0': { initialMs: 3 * 60_000, incrementMs: 0 },
  '5+0': { initialMs: 5 * 60_000, incrementMs: 0 },
  '10+0': { initialMs: 10 * 60_000, incrementMs: 0 },
  '10+5': { initialMs: 10 * 60_000, incrementMs: 5_000 },
}

async function submitCreate() {
  if (creating.value) return
  creating.value = true
  createError.value = ''
  try {
    const invitees = createForm.invitees
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const timeControl = createForm.gameType === 'chess' ? TIME_CONTROLS[createForm.timeControlKey] ?? null : null
    const created = await gamesService.createGame({
      gameType: createForm.gameType,
      title: createForm.title || `${createInfo.value.name} game`,
      visibility: createForm.visibility,
      minPlayers: createForm.gameType === 'moedinha' ? createForm.maxPlayers : undefined,
      maxPlayers: createForm.maxPlayers,
      spectatorPolicy: createForm.spectatorPolicy,
      timeControl,
      invitees,
      inviteMessage: createForm.inviteMessage,
    })
    showCreate.value = false
    toast(
      created.visibility === 'private'
        ? 'Private game created — share the game ID via encrypted invitations'
        : 'Game lobby published to Nostr relays',
      'success',
    )
    openGame(created.gameId)
  } catch (err) {
    createError.value = describeError(err)
  } finally {
    creating.value = false
  }
}

function openInviteModal(gameId = '', target = ''): void {
  inviteForm.gameId = gameId || inviteableGames.value[0]?.gameId || ''
  inviteForm.recipient = target
  inviteForm.message = ''
  inviteError.value = ''
  showInvite.value = true
}

async function submitInvite() {
  if (inviterBusy.value) return
  if (!inviteForm.gameId) {
    inviteError.value = 'Create or choose a game first, then invite a Nostr player.'
    return
  }
  if (!inviteForm.recipient.trim()) {
    inviteError.value = 'Enter an npub or 64-character hex public key.'
    return
  }
  inviterBusy.value = true
  inviteError.value = ''
  try {
    await gamesService.invitePlayer(inviteForm.gameId, inviteForm.recipient.trim(), {
      message: inviteForm.message,
    })
    toast('Encrypted invitation sent via Nostr', 'success')
    showInvite.value = false
  } catch (err) {
    inviteError.value = describeError(err)
  } finally {
    inviterBusy.value = false
  }
}

function pickContact(contact: { pubkey: string; npub: string }) {
  inviteForm.recipient = contact.npub || contact.pubkey
}

async function acceptInvite(rec: GameInvitationRecord) {
  try {
    const game = await gamesService.acceptInvitation(rec.inviteId)
    toast('Invitation accepted — joined game', 'success')
    openGame(game.gameId)
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function declineInvite(rec: GameInvitationRecord) {
  try {
    await gamesService.declineInvitation(rec.inviteId)
    toast('Invitation declined', 'info')
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function revokeInvite(rec: GameInvitationRecord) {
  try {
    await gamesService.revokeInvitation(rec.inviteId)
    toast('Invitation revoked', 'info')
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function refreshAll() {
  try {
    await gamesService.refreshAll()
    if (selectedGameId.value) await gamesService.refreshGame(selectedGameId.value)
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

function formatInviteTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function gameTitleForInvite(rec: GameInvitationRecord): string {
  const game = rec.payload.gameId ? gamesService.getGameSummary(rec.payload.gameId) : null
  return game?.title || rec.payload.title || `${GAME_TYPE_INFO[rec.payload.gameType].name} game`
}

function clearFilters() {
  filterType.value = ''
  filterStatus.value = ''
  filterRuleset.value = ''
  filterAvailable.value = false
}

onMounted(() => {
  parseLocation()
  window.addEventListener('hashchange', parseLocation)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', parseLocation)
})

const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'waiting', label: 'Waiting for players' },
  { value: 'invitation-pending', label: 'Invitation pending' },
  { value: 'ready', label: 'Ready' },
  { value: 'active', label: 'Active' },
  { value: 'final', label: 'Final stage' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
]
</script>

<template>
  <div class="games-view">
    <section class="container games-page">
      <template v-if="selectedGameId">
        <GameRoom
          :game-id="selectedGameId"
          @back="closeGame"
          @open-game="openGame"
          @invite="openInviteModal"
        />
      </template>

      <template v-else>
        <header class="games-head">
          <div>
            <span class="eyebrow"><Gamepad2 :size="14" /> Nostr-native games platform</span>
            <h1 class="page-title">Pull up a chair. <span class="grad-text">Play over Nostr.</span></h1>
            <p class="page-lead">
              Chess, Portuguese Damas, Sueca and the traditional Coin Game (Moedinha) — every lobby, invitation, move,
              card play, commitment and spectator update is a signed Nostr event stored on relays. No game server, no direct peer connections.
            </p>
          </div>
          <div class="games-head-actions">
            <button type="button" class="btn btn-primary" data-testid="games-create-btn" @click="openCreate()">
              <Plus :size="16" /> Create game
            </button>
            <button type="button" class="btn btn-outline" :disabled="gamesService.syncing.value" data-testid="games-refresh-btn" @click="refreshAll">
              <RefreshCw :size="15" :class="{ spin: gamesService.syncing.value || gamesService.loading.value }" />
              {{ gamesService.syncing.value ? 'Syncing…' : 'Refresh relays' }}
            </button>
          </div>
        </header>

        <div class="games-sync panel" :class="{ warn: !!gamesService.syncError.value }">
          <component :is="gamesService.syncError.value && !gamesService.loading.value && !gamesService.syncing.value ? WifiOff : Wifi" :size="14" />
          <span v-if="gamesService.loading.value || gamesService.syncing.value">
            {{ gamesService.syncing.value && !gamesService.loading.value ? 'Syncing games from configured relays…' : 'Loading games from configured relays…' }}
          </span>
          <span v-else-if="gamesService.syncError.value">
            {{ gamesService.syncError.value }} — showing cached signed events<span v-if="gamesService.syncRetrying.value">; retrying automatically</span>; local cache never overrides relay history.
          </span>
          <span v-else>
            Synced from Nostr relays{{ gamesService.lastSyncAt.value ? ` at ${new Date(gamesService.lastSyncAt.value).toLocaleTimeString()}` : '' }} ·
            {{ globalGames.length }} public lobby{{ globalGames.length === 1 ? '' : 's' }} · {{ activeCount }} active · {{ pendingCount }} invitation{{ pendingCount === 1 ? '' : 's' }}
          </span>
          <span class="sync-note muted small">Protocol nostr-pub-games/1 · kind 30100 lobby · kind 1080 actions · kind 1059 encrypted invites/hands</span>
        </div>

        <nav class="games-tabs" aria-label="Games sections" data-testid="games-tabs">
          <button
            v-for="t in TABS"
            :key="t.id"
            type="button"
            class="game-tab"
            :class="{ active: activeTab === t.id }"
            :data-testid="`games-tab-${t.id}`"
            @click="switchTab(t.id)"
          >
            {{ t.label }}
            <span v-if="t.id === 'invitations' && pendingCount" class="pill-count">{{ pendingCount }}</span>
            <span v-if="t.id === 'active' && activeCount" class="pill-count">{{ activeCount }}</span>
            <span v-if="t.id === 'spectating' && watchedCount" class="pill-count">{{ watchedCount }}</span>
          </button>
        </nav>

        <!-- Filters for list tabs -->
        <div v-if="['global', 'following', 'mine', 'active', 'spectating', 'history'].includes(activeTab)" class="games-filters panel" data-testid="games-filters">
          <label class="filter-field">
            <span class="field-label">Game type</span>
            <select v-model="filterType" class="select select-sm" data-testid="games-filter-type">
              <option value="">All games</option>
              <option v-for="t in GAME_TYPES" :key="t" :value="t">{{ GAME_TYPE_INFO[t].name }}</option>
            </select>
          </label>
          <label class="filter-field">
            <span class="field-label">Status</span>
            <select v-model="filterStatus" class="select select-sm" data-testid="games-filter-status">
              <option v-for="s in STATUS_OPTIONS" :key="s.value" :value="s.value">{{ s.label }}</option>
            </select>
          </label>
          <label class="filter-field">
            <span class="field-label">Ruleset</span>
            <select v-model="filterRuleset" class="select select-sm" data-testid="games-filter-ruleset">
              <option value="">All rulesets</option>
              <option v-for="r in rulesetOptions" :key="r.id" :value="r.id">{{ r.label }}</option>
            </select>
          </label>
          <label class="check-filter">
            <input v-model="filterAvailable" type="checkbox" data-testid="games-filter-available" /> Available seats only
          </label>
          <button type="button" class="btn btn-ghost btn-sm" @click="clearFilters">Clear</button>
          <div v-if="activeTab === 'mine'" class="my-filters">
            <button
              v-for="f in ([['all', 'All'], ['created', 'Created by me'], ['joined', 'Joined'], ['waiting', 'Awaiting participants'], ['active', 'Being played'], ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['watching', 'Watching']] as const)"
              :key="f[0]"
              type="button"
              class="chip-filter"
              :class="{ active: myFilter === f[0] }"
              @click="myFilter = f[0]"
            >
              {{ f[1] }}
            </button>
          </div>
        </div>

        <!-- Discover -->
        <section v-if="activeTab === 'discover'" class="games-section" data-testid="games-section-discover">
          <div class="type-grid">
            <article v-for="t in GAME_TYPES" :key="t" class="type-card panel" :data-game-type="t">
              <header>
                <span class="type-icon">
                  <Crown v-if="t === 'chess'" :size="22" />
                  <ShieldCheck v-else-if="t === 'damas'" :size="22" />
                  <Spade v-else-if="t === 'sueca'" :size="22" />
                  <Coins v-else :size="22" />
                </span>
                <div>
                  <h2>{{ GAME_TYPE_INFO[t].name }}</h2>
                  <span class="muted small">{{ GAME_TYPE_INFO[t].tagline }}</span>
                </div>
              </header>
              <p class="small">{{ GAME_TYPE_INFO[t].description }}</p>
              <div class="type-meta">
                <span class="badge">{{ GAME_TYPE_INFO[t].minPlayers === GAME_TYPE_INFO[t].maxPlayers ? `${GAME_TYPE_INFO[t].minPlayers} players` : `${GAME_TYPE_INFO[t].minPlayers}–${GAME_TYPE_INFO[t].maxPlayers} players` }}</span>
                <span class="badge">{{ GAME_TYPE_INFO[t].ruleset.name }} v{{ GAME_TYPE_INFO[t].ruleset.version }}</span>
              </div>
              <div class="type-actions">
                <button type="button" class="btn btn-primary btn-sm" :data-testid="`discover-create-${t}`" @click="openCreate(t)"><Plus :size="13" /> Create</button>
                <button type="button" class="btn btn-outline btn-sm" :data-testid="`discover-rules-${t}`" @click="rulesGameType = t"><BookOpen :size="13" /> Rules</button>
              </div>
            </article>
          </div>

          <div class="section-head-row">
            <div>
              <h2><Globe :size="18" /> Public games open now</h2>
              <p class="muted small">Discover public lobbies from any Nostr user, join an open seat or spectate.</p>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" @click="switchTab('global')">All Global Games</button>
          </div>
          <div v-if="globalGames.length" class="game-list">
            <GameCard v-for="g in globalGames.slice(0, 4)" :key="g.gameId" :game="g" compact @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state">
            <Gamepad2 :size="26" />
            <strong>The games table is empty right now</strong>
            <p class="muted small">Create a public game or a private table and invite Nostr players. Everything is published directly to relays.</p>
            <button type="button" class="btn btn-primary btn-sm" @click="openCreate()"><Plus :size="14" /> Create a game</button>
          </div>
        </section>

        <!-- Global -->
        <section v-else-if="activeTab === 'global'" class="games-section" data-testid="games-section-global">
          <div class="section-head-row">
            <div>
              <h2><Globe :size="18" /> Global Games</h2>
              <p class="muted small">Public lobbies from every Nostr identity — no follow required. Creator, seats, ruleset, visibility and spectator policy are derived from signed events.</p>
            </div>
          </div>
          <div v-if="globalGames.length" class="game-list" data-testid="games-list-global">
            <GameCard v-for="g in globalGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-global">
            <Gamepad2 :size="26" />
            <strong>No public games match these filters</strong>
            <p class="muted small">Create a public game or clear the filters. Public games are visible to all Nostr Pub installations that use compatible relays.</p>
            <button type="button" class="btn btn-primary btn-sm" @click="openCreate()"><Plus :size="14" /> Create a public game</button>
          </div>
        </section>

        <!-- Following -->
        <section v-else-if="activeTab === 'following'" class="games-section" data-testid="games-section-following">
          <div class="section-head-row">
            <div>
              <h2><Users :size="18" /> Following Games</h2>
              <p class="muted small">Games created by identities in your canonical NIP-02 kind-3 follow list, or in which followed accounts participate.</p>
            </div>
          </div>
          <div v-if="followingGames.length" class="game-list" data-testid="games-list-following">
            <GameCard v-for="g in followingGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-following">
            <Users :size="26" />
            <strong>No games from followed accounts yet</strong>
            <p class="muted small">Follow Nostr accounts in Social or Messenger and their public game lobbies will appear here. You can also create a game and invite them.</p>
            <a class="btn btn-outline btn-sm" href="#/social">Find people in Social</a>
          </div>
        </section>

        <!-- My Games -->
        <section v-else-if="activeTab === 'mine'" class="games-section" data-testid="games-section-mine">
          <div class="section-head-row">
            <div>
              <h2><UserPlus :size="18" /> My Games</h2>
              <p class="muted small">Created, joined, awaiting participants, active, completed, cancelled and watched games.</p>
            </div>
          </div>
          <div v-if="myGames.length" class="game-list" data-testid="games-list-mine">
            <GameCard v-for="g in myGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-mine">
            <Gamepad2 :size="26" />
            <strong>No games in this category</strong>
            <p class="muted small">Create a game or accept an invitation. Your game participation is persisted through Nostr events and cached locally.</p>
          </div>
        </section>

        <!-- Invitations -->
        <section v-else-if="activeTab === 'invitations'" class="games-section" data-testid="games-section-invitations">
          <div class="section-head-row">
            <div>
              <h2><UserPlus :size="18" /> Invitations</h2>
              <p class="muted small">Direct private invitations travel NIP-44/NIP-59 gift-wrapped only to the recipient; public invitations are shared via the public game reference or a Nostr post.</p>
            </div>
          </div>
          <div class="invite-columns">
            <div class="panel invite-panel" data-testid="games-invitations-incoming">
              <h3>Incoming invitations <span class="count-pill">{{ pendingIncoming.length }} pending</span></h3>
              <div v-if="pendingIncoming.length" class="invite-list">
                <article v-for="rec in pendingIncoming" :key="rec.inviteId" class="invite-card-panel" :data-invite-id="rec.inviteId">
                  <div class="invite-head">
                    <ProfileAvatar :pubkey="rec.payload.inviter" :name="shortNpub(rec.payload.inviter, 12, 4)" size="sm" />
                    <div>
                      <strong>{{ gameTitleForInvite(rec) }}</strong>
                      <span class="muted small">{{ rec.payload.gameType.toUpperCase() }} · {{ rec.payload.visibility }} · from {{ shortNpub(rec.payload.inviter, 12, 4) }}</span>
                      <span class="muted small">{{ rec.payload.ruleset }} v{{ rec.payload.rulesetVersion }} · {{ formatInviteTime(rec.createdAt) }}</span>
                    </div>
                    <span class="badge" :class="rec.status === 'pending' ? 'badge-green' : ''">{{ rec.status }}</span>
                  </div>
                  <p v-if="rec.payload.message" class="invite-message">“{{ rec.payload.message }}”</p>
                  <span v-if="rec.payload.expiresAt" class="muted small">Expires {{ formatInviteTime(rec.payload.expiresAt) }}</span>
                  <div class="invite-actions">
                    <button type="button" class="btn btn-primary btn-sm" :data-testid="`invite-accept-${rec.inviteId}`" @click="acceptInvite(rec)"><Check :size="13" /> Accept</button>
                    <button type="button" class="btn btn-ghost btn-sm" :data-testid="`invite-decline-${rec.inviteId}`" @click="declineInvite(rec)"><X :size="13" /> Decline</button>
                    <a class="btn btn-ghost btn-sm" :href="profileHref(rec.payload.inviter)">Inviter profile</a>
                  </div>
                </article>
              </div>
              <p v-else class="muted small">No pending incoming invitations. Ask a player for their npub or share a game reference.</p>
            </div>
            <div class="panel invite-panel" data-testid="games-invitations-outgoing">
              <h3>Outgoing invitations <span class="count-pill">{{ pendingOutgoing.length }} pending</span></h3>
              <div v-if="pendingOutgoing.length" class="invite-list">
                <article v-for="rec in pendingOutgoing" :key="rec.inviteId" class="invite-card-panel" :data-invite-id="rec.inviteId">
                  <div class="invite-head">
                    <ProfileAvatar :pubkey="rec.payload.recipient" :name="shortNpub(rec.payload.recipient, 12, 4)" size="sm" />
                    <div>
                      <strong>{{ gameTitleForInvite(rec) }}</strong>
                      <span class="muted small">to {{ shortNpub(rec.payload.recipient, 12, 4) }} · {{ rec.payload.gameType.toUpperCase() }}</span>
                      <span class="muted small">Sent {{ formatInviteTime(rec.createdAt) }}</span>
                    </div>
                    <span class="badge" :class="rec.status === 'pending' ? 'badge-green' : ''">{{ rec.status }}</span>
                  </div>
                  <div class="invite-actions">
                    <button type="button" class="btn btn-ghost btn-sm" :data-testid="`invite-revoke-${rec.inviteId}`" @click="revokeInvite(rec)"><X :size="13" /> Revoke</button>
                    <button v-if="gamesService.getGameSummary(rec.payload.gameId)" type="button" class="btn btn-outline btn-sm" @click="openGame(rec.payload.gameId)">Open game</button>
                  </div>
                </article>
              </div>
              <p v-else class="muted small">No pending outgoing invitations. Open a game and choose Invite player to invite by npub, contact list or profile.</p>
            </div>
          </div>
          <div class="panel invite-panel" data-testid="games-invitations-history">
            <h3>Recent invitation history</h3>
            <div v-if="invitations.length" class="all-invites">
              <div v-for="rec in invitations" :key="`hist-${rec.inviteId}`" class="history-invite-row">
                <span class="badge">{{ rec.direction }}</span>
                <strong>{{ gameTitleForInvite(rec) }}</strong>
                <span class="muted small">{{ rec.payload.gameType.toUpperCase() }} · {{ rec.status }}</span>
                <span class="muted small">{{ rec.direction === 'incoming' ? shortNpub(rec.payload.inviter, 12, 4) : shortNpub(rec.payload.recipient, 12, 4) }}</span>
                <time class="muted small">{{ formatInviteTime(rec.createdAt) }}</time>
              </div>
            </div>
            <p v-else class="muted small">No invitations yet.</p>
          </div>
        </section>

        <!-- Active games -->
        <section v-else-if="activeTab === 'active'" class="games-section" data-testid="games-section-active">
          <div class="section-head-row">
            <div>
              <h2><Trophy :size="18" /> Active Games</h2>
              <p class="muted small">Return to your current games after closing or reopening the app. State is reconstructed from signed relay events.</p>
            </div>
          </div>
          <div v-if="activeGames.length" class="game-list" data-testid="games-list-active">
            <GameCard v-for="g in activeGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-active">
            <Trophy :size="26" />
            <strong>No active games</strong>
            <p class="muted small">Join a public lobby or accept an invitation to start playing.</p>
            <button type="button" class="btn btn-primary btn-sm" @click="switchTab('global')"><Globe :size="14" /> Browse Global Games</button>
          </div>
        </section>

        <!-- Spectating -->
        <section v-else-if="activeTab === 'spectating'" class="games-section" data-testid="games-section-spectating">
          <div class="section-head-row">
            <div>
              <h2><Eye :size="18" /> Spectating</h2>
              <p class="muted small">Games you watch. Spectators receive public state, card plays after reveal and action history, never private hands or hidden coin choices, and cannot submit game actions.</p>
            </div>
          </div>
          <div v-if="spectatingGames.length" class="game-list" data-testid="games-list-spectating">
            <GameCard v-for="g in spectatingGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-spectating">
            <Eye :size="26" />
            <strong>You are not watching any games</strong>
            <p class="muted small">Open Global Games and choose Watch on any public lobby where spectators are allowed.</p>
            <button type="button" class="btn btn-primary btn-sm" @click="switchTab('global')"><Globe :size="14" /> Watch a public game</button>
          </div>
        </section>

        <!-- History -->
        <section v-else-if="activeTab === 'history'" class="games-section" data-testid="games-section-history">
          <div class="section-head-row">
            <div>
              <h2><Clock :size="18" /> Game History</h2>
              <p class="muted small">Completed and cancelled games with preserved final state, complete action history and participants. Anyone can continue watching a finished public game.</p>
            </div>
          </div>
          <div v-if="historyGames.length" class="game-list" data-testid="games-list-history">
            <GameCard v-for="g in historyGames" :key="g.gameId" :game="g" @open="openGame" @invite="openInviteModal" @profile="openProfile" />
          </div>
          <div v-else class="panel empty-state" data-testid="games-empty-history">
            <Clock :size="26" />
            <strong>No finished games yet</strong>
            <p class="muted small">Completed and cancelled games will be preserved here.</p>
          </div>
        </section>
      </template>
    </section>

    <!-- Create game modal -->
    <BaseModal v-if="showCreate" title="Create a Nostr game" subtitle="Publishes an addressable kind-30100 lobby event and opens the game room. Roster and moves are derived from signed actions." size="lg" @close="showCreate = false">
      <form class="modal-form" data-testid="create-game-form" @submit.prevent="submitCreate">
        <div class="type-pick-grid">
          <button
            v-for="t in GAME_TYPES"
            :key="t"
            type="button"
            class="type-pick"
            :class="{ active: createForm.gameType === t }"
            :data-testid="`create-type-${t}`"
            @click="createForm.gameType = t; onGameTypeChange()"
          >
            <Crown v-if="t === 'chess'" :size="18" />
            <ShieldCheck v-else-if="t === 'damas'" :size="18" />
            <Spade v-else-if="t === 'sueca'" :size="18" />
            <Coins v-else :size="18" />
            <span>{{ GAME_TYPE_INFO[t].shortName }}</span>
          </button>
        </div>
        <label class="field">
          <span class="field-label">Game title</span>
          <input v-model="createForm.title" class="input" maxlength="80" :placeholder="`${createInfo.name} at the Pub`" data-testid="create-game-title" />
        </label>
        <div class="form-grid two">
          <label class="field">
            <span class="field-label">Visibility</span>
            <select v-model="createForm.visibility" class="select" data-testid="create-game-visibility">
              <option value="public">Public — listed in Global/Following Games</option>
              <option value="private">Private — invite-only</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Players</span>
            <select v-if="createForm.gameType === 'moedinha'" v-model.number="createForm.maxPlayers" class="select" data-testid="create-game-players">
              <option v-for="n in [2, 3, 4, 5, 6]" :key="n" :value="n">{{ n }} players</option>
            </select>
            <input v-else class="input" :value="`${createInfo.minPlayers} players`" disabled />
          </label>
        </div>
        <div class="form-grid two">
          <label class="field">
            <span class="field-label">Spectators</span>
            <select v-model="createForm.spectatorPolicy" class="select" data-testid="create-game-spectators">
              <option value="allowed">Spectators allowed</option>
              <option value="none">Players only</option>
            </select>
          </label>
          <label v-if="createForm.gameType === 'chess'" class="field">
            <span class="field-label">Time control (display clocks)</span>
            <select v-model="createForm.timeControlKey" class="select" data-testid="create-game-time-control">
              <option value="none">No clock</option>
              <option value="3+0">3 min</option>
              <option value="5+0">5 min</option>
              <option value="10+0">10 min</option>
              <option value="10+5">10 min + 5 s</option>
            </select>
          </label>
          <div v-else class="field">
            <span class="field-label">Ruleset</span>
            <span class="badge">{{ createInfo.ruleset.name }} v{{ createInfo.ruleset.version }}</span>
          </div>
        </div>
        <label class="field">
          <span class="field-label">Invite players (optional npubs / hex, separated by spaces or commas)</span>
          <input v-model="createForm.invitees" class="input mono" placeholder="npub1…, npub1…" data-testid="create-game-invitees" />
          <span class="field-hint">Invitations are sent encrypted via NIP-44/NIP-59 gift wraps; private invitations never appear on relays in plaintext.</span>
        </label>
        <input v-if="createForm.invitees.trim()" v-model="createForm.inviteMessage" class="input" maxlength="240" placeholder="Private invitation note (optional)" data-testid="create-game-invite-message" />
        <p v-if="createForm.gameType === 'chess' && createForm.timeControlKey !== 'none'" class="small muted">Clocks are display-only and derived from signed event timestamps; no automatic timeout claim is accepted because trustless wall-clock timeouts are impossible with relays alone.</p>
        <p v-if="createForm.gameType === 'sueca'" class="small muted">Sueca hands are encrypted for each player; the dealer is trusted for shuffle fairness (documented trust assumption).</p>
        <p v-if="createForm.gameType === 'moedinha'" class="small muted">Moedinha: first round 1–3 coins, later rounds 0–3; private NIP-44/NIP-59 coin choices and unique guesses, atomic reveal, ranking by correct-guess order, and a first-to-3-wins final duel where the winner finishes penultimate and the loser last.</p>
        <div v-if="createError" class="banner banner-error">{{ createError }}</div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" @click="showCreate = false">Cancel</button>
          <button type="submit" class="btn btn-primary" data-testid="create-game-submit" :disabled="creating">
            <LoaderCircle v-if="creating" :size="14" class="spin" /><Plus v-else :size="14" />
            {{ creating ? 'Publishing lobby…' : 'Create game' }}
          </button>
        </div>
      </form>
    </BaseModal>

    <!-- Invite modal -->
    <BaseModal v-if="showInvite" title="Invite a Nostr player" subtitle="Direct invitations are NIP-44/NIP-59 gift-wrapped to the recipient (compatible with the project's private messaging transport) and never expose private details publicly." size="lg" @close="showInvite = false">
      <form class="modal-form" data-testid="invite-game-form" @submit.prevent="submitInvite">
        <label class="field">
          <span class="field-label">Game</span>
          <select v-model="inviteForm.gameId" class="select" data-testid="invite-game-select">
            <option value="">Select a game…</option>
            <option v-for="g in inviteableGames" :key="g.gameId" :value="g.gameId">{{ g.title }} · {{ g.gameTypeName }} ({{ g.participantCount }}/{{ g.maxPlayers }})</option>
          </select>
          <span v-if="!inviteableGames.length" class="field-hint">No waiting games where you are a participant. Create a game first.</span>
        </label>
        <label class="field">
          <span class="field-label">Recipient npub or hex public key</span>
          <input v-model="inviteForm.recipient" class="input mono" placeholder="npub1…" data-testid="invite-recipient-input" />
        </label>
        <label class="field">
          <span class="field-label">Message (optional, encrypted)</span>
          <input v-model="inviteForm.message" class="input" maxlength="240" placeholder="Come play a game at the Pub" data-testid="invite-message-input" />
        </label>
        <div v-if="contacts.length" class="contact-picks">
          <span class="field-label">Choose from your following/contact list</span>
          <div class="contact-pick-list">
            <button v-for="c in contacts.slice(0, 24)" :key="c.pubkey" type="button" class="contact-pick" :class="{ active: inviteForm.recipient === c.npub || inviteForm.recipient === c.pubkey }" @click="pickContact(c)">
              <ProfileAvatar :pubkey="c.pubkey" :name="c.name" size="sm" :link="false" />
              <span>{{ c.name || shortNpub(c.npub, 12, 4) }}</span>
            </button>
          </div>
        </div>
        <p v-if="inviteForm.recipient" class="small muted">Inviting {{ inviteForm.recipient.startsWith('npub') ? shortNpub(inviteForm.recipient, 18, 6) : inviteForm.recipient.slice(0, 16) + '…' }}. The recipient gets the game ID, type, inviter, visibility, ruleset, creation time and expiry encrypted in a kind-1059 wrap.</p>
        <div v-if="inviteError" class="banner banner-error">{{ inviteError }}</div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" @click="showInvite = false">Cancel</button>
          <button type="submit" class="btn btn-primary" data-testid="invite-game-submit" :disabled="inviterBusy || !inviteForm.gameId || !inviteForm.recipient.trim()">
            <LoaderCircle v-if="inviterBusy" :size="14" class="spin" /><UserPlus v-else :size="14" />
            {{ inviterBusy ? 'Encrypting & sending…' : 'Send encrypted invitation' }}
          </button>
        </div>
      </form>
    </BaseModal>

    <!-- Rules modal -->
    <BaseModal v-if="rulesInfo" :title="`${rulesInfo.name} — rules & fairness`" :subtitle="`${rulesInfo.ruleset.name} · ruleset v${rulesInfo.ruleset.version}`" size="lg" @close="rulesGameType = null">
      <div class="rules-modal" data-testid="game-rules-modal">
        <p class="small">{{ rulesInfo.ruleset.summary }}</p>
        <ul class="rules-list">
          <li v-for="r in rulesInfo.ruleset.rules" :key="r">{{ r }}</li>
        </ul>
        <p v-if="rulesInfo.ruleset.sources?.length" class="muted small">Selected variant / references: {{ rulesInfo.ruleset.sources.join(' · ') }}</p>
        <div v-if="rulesInfo.type === 'sueca'" class="callout-box">
          <strong>Hidden-hand and shuffle trust model</strong>
          <p class="small">Hands are transmitted only inside NIP-44/NIP-59 gift wraps addressed to each player, so spectators and other players cannot read them. The public deal event contains Merkle roots per hand; each played card carries a Merkle proof that it was in the committed hand. The dealer still shuffles the deck and is trusted for full shuffle fairness and deck composition — this implementation does not claim trustless mental poker.</p>
        </div>
        <div v-if="rulesInfo.type === 'moedinha'" class="callout-box">
          <strong>Private submissions, atomic reveal & timeout policy</strong>
          <p class="small">First round accepts 1–3 coins; every subsequent round and final-duel game accepts 0–3. Coin choices are self-encrypted; guesses are NIP-44/NIP-59 encrypted only to active participants so uniqueness and unavailable totals can be enforced, and public events contain only salted commitments. After all active players submit both commitments, all coins/guesses/nonces are revealed together in one public action after commitment verification. Correct guessers secure the next ranking position (1st, 2nd, …) and leave active play as qualified spectators; the last two play a separate first-to-3-wins final duel whose winner finishes penultimate and loser last. There is no central-server timeout: missing submissions pause the phase until reconnect or signed resignation; no betting or real money is involved.</p>
        </div>
      </div>
    </BaseModal>

  </div>
</template>

<style scoped>
.games-view { padding-bottom: 70px; }
.games-page { padding-top: 24px; display: flex; flex-direction: column; gap: 14px; }
.games-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; align-items: flex-end; }
.page-title { margin-top: 7px; font-size: clamp(27px, 3.5vw, 40px); font-weight: 800; letter-spacing: -0.03em; }
.grad-text { color: var(--text); }
.page-lead { margin-top: 8px; max-width: 780px; color: var(--text-soft); font-size: 14px; line-height: 1.6; }
.games-head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.games-sync { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 9px 12px; font-size: 12px; color: var(--text-soft); }
.games-sync.warn { border-color: rgba(251, 191, 36, 0.45); color: var(--amber); }
.sync-note { margin-left: auto; }
.games-tabs { display: flex; gap: 5px; flex-wrap: wrap; }
.game-tab { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); color: var(--text-soft); border-radius: 99px; padding: 6px 12px; font-size: 12px; font-weight: 600; }
.game-tab:hover { border-color: var(--border-strong); color: var(--text); }
.game-tab.active { background: var(--text); color: var(--bg); border-color: var(--text); }
.pill-count { font-size: 10px; font-weight: 800; padding: 1px 6px; border-radius: 99px; background: rgba(255,255,255,0.16); }
.game-tab.active .pill-count { background: rgba(9,9,11,0.2); }
.games-filters { padding: 10px 12px; display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; }
.filter-field { display: flex; flex-direction: column; gap: 3px; min-width: 130px; }
.check-filter { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-soft); padding-bottom: 7px; }
.my-filters { flex-basis: 100%; display: flex; gap: 5px; flex-wrap: wrap; padding-top: 4px; }
.chip-filter { border: 1px solid var(--border); background: transparent; color: var(--muted); border-radius: 99px; padding: 4px 10px; font-size: 11px; }
.chip-filter.active { border-color: var(--text); color: var(--text); background: rgba(255,255,255,0.08); }
.games-section { display: flex; flex-direction: column; gap: 12px; }
.section-head-row { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
.section-head-row h2 { font-size: 18px; display: flex; align-items: center; gap: 7px; }
.type-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.type-card { padding: 14px; display: flex; flex-direction: column; gap: 9px; min-width: 0; }
.type-card > * { min-width: 0; }
.type-card header { display: flex; gap: 9px; align-items: center; }
.type-card header > div { min-width: 0; }
.type-card h2, .type-card p { overflow-wrap: anywhere; }
.type-card .badge { white-space: normal; line-height: 1.35; overflow-wrap: anywhere; }
.type-icon { width: 42px; height: 42px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255,255,255,0.07); border: 1px solid var(--border); flex: none; }
.type-card h2 { font-size: 15px; }
.type-meta { display: flex; gap: 5px; flex-wrap: wrap; }
.type-actions { display: flex; gap: 6px; margin-top: auto; flex-wrap: wrap; }
.game-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 12px; align-items: start; }
.empty-state { padding: 26px 16px; display: flex; flex-direction: column; align-items: center; gap: 7px; text-align: center; color: var(--faint); }
.empty-state strong { color: var(--text); }
.invite-columns { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
.invite-panel { padding: 13px; display: flex; flex-direction: column; gap: 9px; }
.invite-panel h3 { font-size: 14px; display: flex; align-items: center; gap: 6px; }
.count-pill { font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 99px; background: rgba(255,255,255,0.1); color: var(--text-soft); }
.invite-list { display: flex; flex-direction: column; gap: 8px; }
.invite-card-panel { padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); display: flex; flex-direction: column; gap: 7px; }
.invite-head { display: flex; gap: 8px; align-items: flex-start; }
.invite-head > div { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.invite-head strong { font-size: 13px; }
.invite-message { font-size: 12px; color: var(--text-soft); font-style: italic; }
.invite-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.all-invites { display: flex; flex-direction: column; gap: 5px; }
.history-invite-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12px; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
.history-invite-row time { margin-left: auto; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.modal-form { display: flex; flex-direction: column; gap: 12px; }
.type-pick-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 7px; }
.type-pick { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 6px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); color: var(--text-soft); font-size: 12px; font-weight: 600; }
.type-pick.active { border-color: var(--text); background: rgba(255,255,255,0.1); color: var(--text); }
.form-grid.two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field-label { font-size: 11px; font-weight: 650; color: var(--text-soft); letter-spacing: 0.02em; }
.field-hint { font-size: 11px; color: var(--muted); line-height: 1.45; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding-top: 4px; }
.contact-picks { display: flex; flex-direction: column; gap: 6px; }
.contact-pick-list { display: flex; gap: 6px; flex-wrap: wrap; max-height: 130px; overflow: auto; }
.contact-pick { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); border-radius: 99px; padding: 3px 9px 3px 3px; font-size: 11.5px; color: var(--text-soft); }
.contact-pick.active { border-color: var(--text); color: var(--text); }
.rules-modal { display: flex; flex-direction: column; gap: 10px; }
.rules-list { margin: 0; padding-left: 18px; color: var(--text-soft); font-size: 12.5px; display: flex; flex-direction: column; gap: 5px; }
.callout-box { padding: 10px; border-radius: 10px; border: 1px solid rgba(251, 191, 36, 0.35); background: rgba(251, 191, 36, 0.07); display: flex; flex-direction: column; gap: 4px; }
@media (max-width: 1050px) {
  .type-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .invite-columns { grid-template-columns: 1fr; }
  .game-list { grid-template-columns: 1fr; }
  .sync-note { margin-left: 0; }
}
@media (max-width: 520px) {
  .type-grid { grid-template-columns: 1fr; }
  .type-pick-grid { grid-template-columns: repeat(2, 1fr); }
  .form-grid.two { grid-template-columns: 1fr; }
  .games-head-actions { width: 100%; }
  .games-head-actions .btn { flex: 1; justify-content: center; }
}
</style>
