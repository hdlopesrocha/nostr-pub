<script setup lang="ts">
import { computed, watch } from 'vue'
import {
  Antenna,
  ArrowRight,
  Beer,
  Bitcoin,
  BookOpen,
  Download,
  Gamepad2,
  Heart,
  MapPin,
  MessageSquare,
  Mic,
  MessagesSquare,
  Newspaper,
  Package,
  Plus,
  Radio,
  ShoppingCart,
  Sparkles,
  Store,
  Users,
  Wifi,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { app } from '../lib/app'
import { audioService } from '../lib/audioService'
import { donationService } from '../lib/donationService'
import { formatDonationSats } from '../lib/donationProtocol'
import { groupOffersByRoom } from '../lib/offers'
import { profileService } from '../lib/profileService'
import { socialService } from '../lib/socialService'
import { storeService } from '../lib/storeService'
import { messengerService } from '../lib/messengerService'
import { gamesService } from '../lib/gamesService'
import { reportService } from '../lib/reportService'
import { nostr } from '../lib/nostr'
import { formatCoords } from '../lib/geo'
import { formatBtc, formatFiat } from '../lib/fx'
import { shortNpub } from '../lib/protocol'
import { profileHref } from '../lib/profileNavigation'
import { ANDROID_APK_SIZE } from '../lib/appLinks'
import {
  androidApkDownloadUrl,
  androidApkDownloadVersion,
  showAndroidApkDownload,
} from '../lib/androidUpdate'

const emit = defineEmits<{ (e: 'create'): void; (e: 'open-settings'): void }>()

const hashtag = computed(() => nostr.hashtag.value)
const relayCount = computed(() => nostr.relays.value.length)
const npub = computed(() => nostr.npub.value)
const rooms = computed(() => groupOffersByRoom(app.feed.offers.value).filter((room) => !room.isPrivate))
const stores = computed(() => storeService.stores.value)
const visibleStores = computed(() => stores.value.filter((store) => !reportService.isStoreHidden(store)))
const catalog = computed(() =>
  storeService.catalog().filter((entry) => {
    const store = storeService.storeByAddress(entry.storeAddress)
    return !store || !reportService.isProductBlocked(store, entry.product.id)
  }),
)
const recentProducts = computed(() => catalog.value.slice(0, 3))
const unread = computed(() => messengerService.totalUnread())
const contacts = computed(() => messengerService.contacts.value.length)
const conversations = computed(() => messengerService.conversations().length)
const cartCount = computed(() => storeService.cartItems().length)
const locatedStores = computed(
  () => visibleStores.value.filter((store) => !!storeService.payloadFor(store)?.location).length,
)

// Home only previews the people you follow (Subscriptions). Global public
// notes stay out of the landing page and are never fetched until explicitly opened.
const rootPosts = computed(() =>
  socialService.followingPosts.value.filter((post) => !post.payload.replyTo),
)
const recentPosts = computed(() => rootPosts.value.slice(0, 4))
const liveAudioRooms = computed(() => audioService.rooms.value.filter((room) => room.live))
const activeGames = computed(() => {
  void gamesService.revision.value
  return gamesService.listGames({ view: 'discover' }).slice(0, 4)
})
const activeGamesCount = computed(() => {
  void gamesService.revision.value
  return gamesService.listGames({ view: 'active' }).length
})
const recentDonations = computed(() => donationService.recentConfirmedDonations(4))
const confirmedDonationTotal = computed(() =>
  donationService.donations.value
    .filter((d) => d.status === 'confirmed')
    .reduce((sum, d) => sum + d.payload.amountSats, 0),
)
const popularPosts = computed(() =>
  [...rootPosts.value]
    .map((post) => ({
      post,
      replies: socialService.repliesFor(post.eventId).length,
      donated: donationService.summaryFor(post.eventId).totalSats,
    }))
    .sort((a, b) => b.replies + (b.donated > 0 ? 1 : 0) - (a.replies + (a.donated > 0 ? 1 : 0)))
    .slice(0, 3),
)
const activePeople = computed(() => {
  const ids = new Set<string>()
  for (const post of recentPosts.value) ids.add(post.payload.authorPubkey)
  for (const post of rootPosts.value.slice(0, 8)) {
    for (const reply of socialService.repliesFor(post.eventId).slice(-2)) ids.add(reply.payload.authorPubkey)
  }
  for (const room of liveAudioRooms.value) ids.add(room.hostPubkey)
  return [...ids].slice(0, 10)
})

watch(
  () => recentProducts.value.map((entry) => entry.storeAddress).join(','),
  () => {
    for (const entry of recentProducts.value) {
      const store = storeService.storeByAddress(entry.storeAddress)
      if (store) void storeService.ensureStoreImages(store)
    }
  },
  { immediate: true },
)

watch(
  () => {
    const ids = [npub.value]
    for (const p of recentPosts.value) ids.push(p.payload.authorPubkey)
    for (const d of recentDonations.value) ids.push(d.payload.donorPubkey)
    for (const room of liveAudioRooms.value) ids.push(room.hostPubkey)
    return ids.filter(Boolean)
  },
  (ids) => profileService.ensureProfiles(ids),
  { immediate: true },
)

function storeName(store: (typeof stores.value)[number]): string {
  return storeService.payloadFor(store)?.name ?? store.name
}

function storeLocation(store: (typeof stores.value)[number]) {
  return storeService.payloadFor(store)?.location ?? null
}

function roomHost(room: (typeof rooms.value)[number]): string {
  return room.hostName || 'Pub Host'
}

function displayName(pubkey: string, fallback = ''): string {
  return profileService.displayName(pubkey, fallback || shortNpub(pubkey, 12, 5))
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function postDonationTotal(postEventId: string): number {
  return donationService.summaryFor(postEventId).totalSats
}
</script>

<template>
  <div class="home-view">
    <section class="home-hero container">
      <div class="hero-copy">
        <span class="eyebrow"><Sparkles :size="13" /> The modern digital pub</span>
        <h1 class="hero-title">
          Welcome to <span class="grad-text">Nostr Pub 🍻</span>
        </h1>
        <p class="page-lead hero-tagline">
          <strong>Your place to meet, hang out and talk. Powered by Nostr.</strong>
        </p>
        <p class="page-lead">
          Pull up a seat. Share a note, join the discussion, listen in to a live audio conversation or tip someone in
          Bitcoin. No central server, no accounts — just your Nostr identity and the people around the table.
        </p>
        <div class="hero-actions">
          <button type="button" class="btn btn-primary btn-lg" data-testid="home-create-room-btn" @click="emit('create')">
            <Plus :size="18" /> Open a Pub
          </button>
          <a class="btn btn-outline btn-lg" href="#/social">
            <MessageSquare :size="17" /> Start a Conversation
          </a>
          <a class="btn btn-outline btn-lg" href="#/products">
            <Store :size="17" /> Visit the shop
          </a>
          <a class="btn btn-outline btn-lg" href="#/games" data-testid="home-games-btn">
            <Gamepad2 :size="17" /> Games
          </a>
          <a class="btn btn-outline btn-lg" href="#/dating" data-testid="home-dating-btn">
            <Heart :size="17" /> Dating
          </a>
          <a class="btn btn-soft btn-lg" href="#/donate" data-testid="home-buy-me-beer-btn">
            <Beer :size="17" /> Buy me a beer
          </a>
          <a
            v-if="showAndroidApkDownload"
            class="btn btn-soft btn-lg apk-download-btn"
            :href="androidApkDownloadUrl"
            target="_blank"
            rel="noopener"
            data-testid="download-apk-btn"
            :title="`Download the signed Nostr Pub Android APK from GitHub Releases · v${androidApkDownloadVersion} · ${ANDROID_APK_SIZE}`"
          >
            <Download :size="17" /> Download Android APK
            <span class="apk-btn-meta mono">v{{ androidApkDownloadVersion }} · {{ ANDROID_APK_SIZE }}</span>
          </a>
        </div>
        <div class="hero-stats">
          <span class="stat-chip"><Wifi :size="13" /> <strong>{{ relayCount }}</strong> relay{{ relayCount === 1 ? '' : 's' }}</span>
          <span class="stat-chip mono">#{{ hashtag }}</span>
          <span class="stat-chip"><Antenna :size="13" /> <strong>{{ rooms.length }}</strong> Pub{{ rooms.length === 1 ? '' : 's' }} open now</span>
          <span class="stat-chip"><Newspaper :size="13" /> <strong>{{ rootPosts.length }}</strong> conversation{{ rootPosts.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Mic :size="13" /> <strong>{{ liveAudioRooms.length }}</strong> live audio room{{ liveAudioRooms.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Gamepad2 :size="13" /> <strong>{{ activeGamesCount }}</strong> active game{{ activeGamesCount === 1 ? '' : 's' }}</span>
        </div>
      </div>

      <aside class="hero-card panel">
        <div class="hero-card-head">
          <span class="badge badge-violet"><span class="spark-dot"></span> Your seat at the Pub</span>
          <span class="mono hero-npub">{{ shortNpub(npub, 18, 6) }}</span>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><MessagesSquare :size="16" /></span>
          <div>
            <strong>{{ conversations }} conversation{{ conversations === 1 ? '' : 's' }}</strong>
            <span>{{ contacts }} regular{{ contacts === 1 ? '' : 's' }} in your Messenger · {{ unread }} unread</span>
          </div>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><ShoppingCart :size="16" /></span>
          <div>
            <strong>{{ cartCount }} item{{ cartCount === 1 ? '' : 's' }} in your cart</strong>
            <span>Bitcoin checkout · immutable orders · 2-of-3 escrow</span>
          </div>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><MapPin :size="16" /></span>
          <div>
            <strong>{{ locatedStores }} local shop{{ locatedStores === 1 ? '' : 's' }} on the map</strong>
            <span>{{ visibleStores.length }} store{{ visibleStores.length === 1 ? '' : 's' }} · {{ catalog.length }} product{{ catalog.length === 1 ? '' : 's' }}</span>
          </div>
        </div>
        <button type="button" class="btn btn-soft btn-sm hero-settings-btn" @click="emit('open-settings')">
          Identity &amp; relay settings
        </button>
      </aside>
    </section>

    <!-- Social heartbeat: posts, live audio, people, support -->
    <section class="home-social container">
      <div class="social-columns">
        <div class="preview-panel panel home-feed-panel">
          <div class="preview-head">
            <div>
              <h2><Newspaper :size="17" /> Around the Pub</h2>
              <p>Fresh conversations from people you follow.</p>
            </div>
            <a class="btn btn-ghost btn-sm" href="#/social">Open Social <ArrowRight :size="14" /></a>
          </div>
          <div v-if="recentPosts.length" class="home-posts">
            <article v-for="post in recentPosts" :key="post.eventId" class="home-post">
              <a class="home-avatar-link" :href="profileHref(post.payload.authorPubkey)" :aria-label="`Open ${displayName(post.payload.authorPubkey)} profile`">
                <ProfileAvatar :pubkey="post.payload.authorPubkey" :name="displayName(post.payload.authorPubkey)" size="sm" :link="false" />
              </a>
              <div class="home-post-copy">
                <div class="home-post-meta">
                  <a class="home-author-link" :href="profileHref(post.payload.authorPubkey)"><strong>{{ displayName(post.payload.authorPubkey) }}</strong></a>
                  <span class="muted small">{{ formatWhen(post.payload.createdAt) }}</span>
                </div>
                <a class="home-post-link" href="#/social">
                  <strong v-if="post.payload.title">{{ post.payload.title }}</strong>
                  <span>{{ post.payload.body.slice(0, 150) }}</span>
                </a>
                <div class="home-post-stats">
                  <span><MessageSquare :size="11" /> {{ socialService.repliesFor(post.eventId).length }} replies</span>
                  <span v-if="postDonationTotal(post.eventId) > 0" class="donated"><Bitcoin :size="11" /> {{ formatDonationSats(postDonationTotal(post.eventId)) }}</span>
                </div>
              </div>
            </article>
          </div>
          <div v-else class="preview-empty" data-testid="home-following-empty">
            <MessageSquare :size="20" />
            <span>Your Subscriptions feed is quiet. Follow people on Nostr to see their conversations here.</span>
            <a class="btn btn-soft btn-sm" href="#/social">Open Social</a>
          </div>
          <div v-if="popularPosts.length" class="popular-strip">
            <span class="field-label">Popular corners</span>
            <div class="popular-list">
              <a v-for="item in popularPosts" :key="item.post.eventId" href="#/social" class="popular-chip">
                <Heart :size="12" />
                <span>{{ item.post.payload.title || item.post.payload.body.slice(0, 42) }}</span>
                <em>{{ item.replies }} ↗</em>
              </a>
            </div>
          </div>
        </div>

        <div class="home-side-col">
          <div class="preview-panel panel">
            <div class="preview-head">
              <div>
                <h2><Mic :size="17" /> Live audio tables</h2>
                <p>Post conversations you can listen in to.</p>
              </div>
              <a class="btn btn-ghost btn-sm" href="#/social">All <ArrowRight :size="14" /></a>
            </div>
            <div v-if="liveAudioRooms.length" class="live-rooms">
              <a v-for="audioRoom in liveAudioRooms.slice(0, 4)" :key="audioRoom.conversationId" class="live-room" href="#/social">
                <span class="live-dot"></span>
                <div>
                  <strong>{{ audioRoom.title }}</strong>
                  <span>{{ displayName(audioRoom.hostPubkey, audioRoom.hostName) }} · {{ audioRoom.policy.replace('+moderator', ' + moderator') }}</span>
                </div>
                <ArrowRight :size="15" class="recent-arrow" />
              </a>
            </div>
            <div v-else class="preview-empty">
              <Radio :size="20" />
              <span>No live audio conversations yet. Open a post to start one.</span>
              <a class="btn btn-soft btn-sm" href="#/social">Go to Social</a>
            </div>
          </div>

          <div class="preview-panel panel">
            <div class="preview-head">
              <div>
                <h2><Bitcoin :size="17" /> Community support</h2>
                <p>{{ formatDonationSats(confirmedDonationTotal) }} confirmed in Bitcoin donations.</p>
              </div>
            </div>
            <div v-if="recentDonations.length" class="support-list">
              <div v-for="d in recentDonations" :key="d.payload.donationId" class="support-row">
                <a class="home-avatar-link" :href="profileHref(d.payload.donorPubkey)" :aria-label="`Open ${displayName(d.payload.donorPubkey, d.payload.donorName)} profile`">
                  <ProfileAvatar :pubkey="d.payload.donorPubkey" :name="d.payload.donorName" size="sm" :link="false" />
                </a>
                <div>
                  <a class="home-author-link" :href="profileHref(d.payload.donorPubkey)"><strong>{{ displayName(d.payload.donorPubkey, d.payload.donorName) }}</strong></a>
                  <span class="muted small">donated {{ formatDonationSats(d.payload.amountSats) }} · confirmed on-chain</span>
                </div>
              </div>
            </div>
            <div v-else class="preview-empty">
              <Heart :size="20" />
              <span>No confirmed donations yet. Support a post creator in Bitcoin from their discussion.</span>
            </div>
          </div>

          <div class="preview-panel panel" data-testid="home-games-panel">
            <div class="preview-head">
              <div>
                <h2><Gamepad2 :size="17" /> Games at the Pub</h2>
                <p>Chess, Portuguese Damas, Sueca and Moedinha over signed Nostr events.</p>
              </div>
              <a class="btn btn-ghost btn-sm" href="#/games">Play <ArrowRight :size="14" /></a>
            </div>
            <div v-if="activeGames.length" class="live-rooms">
              <a v-for="g in activeGames" :key="g.gameId" class="live-room" :href="`#/games?game=${encodeURIComponent(g.gameId)}`">
                <Gamepad2 :size="14" />
                <div>
                  <strong>{{ g.title }}</strong>
                  <span>{{ g.gameTypeName }} · {{ g.participantCount }}/{{ g.maxPlayers }} players · {{ g.status }}</span>
                </div>
                <ArrowRight :size="15" class="recent-arrow" />
              </a>
            </div>
            <div v-else class="preview-empty">
              <Gamepad2 :size="20" />
              <span>No public games open yet. Create one and invite a Nostr friend.</span>
              <a class="btn btn-soft btn-sm" href="#/games">Open Games</a>
            </div>
          </div>

          <div v-if="activePeople.length" class="preview-panel panel people-panel">
            <div class="preview-head">
              <div>
                <h2><Users :size="17" /> People in the Pub</h2>
                <p>Regulars active around your Subscriptions and audio tables.</p>
              </div>
            </div>
            <div class="people-row">
              <a v-for="pk in activePeople" :key="pk" class="home-people-link" :href="profileHref(pk)" :title="`Open ${displayName(pk)} profile`" :aria-label="`Open ${displayName(pk)} profile`">
                <ProfileAvatar :pubkey="pk" :name="displayName(pk)" size="md" :link="false" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Six preserved navigation cards (P2P, Stores, Products, Messenger, Cart, API) -->
    <section class="home-tabs container">
      <div class="section-head">
        <div>
          <h2>Find your people</h2>
          <p>Every corner of Nostr Pub is one click away.</p>
        </div>
      </div>
      <div class="tabs-grid">
        <a class="hall-tab-card panel" href="#/p2p" data-testid="home-tab-card" data-tab="p2p">
          <span class="tab-icon violet"><Antenna :size="21" /></span>
          <div class="tab-copy">
            <h3>P2P <span class="tab-count">{{ rooms.length }}</span></h3>
            <p>Pubs Open Now — open a Pub or join one already at the bar. Video, audio, screen sharing and Pub Chat.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/stores" data-testid="home-tab-card" data-tab="stores">
          <span class="tab-icon cyan"><Store :size="21" /></span>
          <div class="tab-copy">
            <h3>Stores <span class="tab-count">{{ visibleStores.length }}</span></h3>
            <p>Publish public or password-encrypted stores with OSM locations, product images and BTC payment details.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/products" data-testid="home-tab-card" data-tab="products">
          <span class="tab-icon amber"><Package :size="21" /></span>
          <div class="tab-copy">
            <h3>Products <span class="tab-count">{{ catalog.length }}</span></h3>
            <p>Browse every store's products, filter by category, sort by newest or distance from your location.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/messenger" data-testid="home-tab-card" data-tab="messenger">
          <span class="tab-icon green"><MessagesSquare :size="21" /></span>
          <div class="tab-copy">
            <h3>
              Messenger
              <span v-if="unread > 0" class="tab-count alert">{{ unread }}</span>
            </h3>
            <p>Invite your mates — encrypted NIP-04 DMs, contacts, private Pub invites, calls and live location.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/cart" data-testid="home-tab-card" data-tab="cart">
          <span class="tab-icon pink"><ShoppingCart :size="21" /></span>
          <div class="tab-copy">
            <h3>Cart <span class="tab-count">{{ cartCount }}</span></h3>
            <p>Persistent multi-seller cart, immutable orders, Bitcoin checkout, 2-of-3 escrow and payment tracking.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/api" data-testid="home-tab-card" data-tab="api">
          <span class="tab-icon slate"><BookOpen :size="21" /></span>
          <div class="tab-copy">
            <h3>API &amp; Protocol</h3>
            <p>Complete event kinds, payloads, audio network, donations, shop, escrow and window.NostrPub documentation.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
      </div>
    </section>

    <section class="home-preview container">
      <div class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Package :size="17" /> Fresh from the shop</h2>
            <p>Newest products published by community sellers.</p>
          </div>
          <a class="btn btn-ghost btn-sm" href="#/products">View all <ArrowRight :size="14" /></a>
        </div>
        <div v-if="recentProducts.length" class="recent-products">
          <a
            v-for="entry in recentProducts"
            :key="entry.key"
            class="recent-product"
            :href="`#/stores?store=${encodeURIComponent(entry.storeAddress)}`"
          >
            <div class="recent-thumb" :class="{ empty: !entry.image }">
              <img v-if="entry.image" :src="entry.image" :alt="entry.product.name" loading="lazy" />
              <Package v-else :size="18" />
            </div>
            <div class="recent-copy">
              <strong>{{ entry.product.name }}</strong>
              <span>{{ entry.storeName }} · {{ entry.category }}</span>
              <span class="recent-price">
                {{ formatFiat(entry.product.price, entry.product.currency) }}
                <em class="mono">≈ {{ formatBtc(entry.product.price, entry.product.currency) }}</em>
              </span>
            </div>
            <ArrowRight :size="15" class="recent-arrow" />
          </a>
        </div>
        <div v-else class="preview-empty">
          <Package :size="20" />
          <span>No products yet — open a store to stock the shelves.</span>
          <a class="btn btn-soft btn-sm" href="#/stores">Open Stores</a>
        </div>
      </div>

      <div class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Radio :size="17" /> Pubs Open Now</h2>
            <p>Public Pubs currently open on #{{ hashtag }}.</p>
          </div>
          <a class="btn btn-ghost btn-sm" href="#/p2p">Open Pubs <ArrowRight :size="14" /></a>
        </div>
        <div v-if="rooms.length" class="live-rooms">
          <a v-for="room in rooms.slice(0, 3)" :key="room.key" class="live-room" href="#/p2p">
            <span class="live-dot"></span>
            <div>
              <strong>{{ room.title }}</strong>
              <span>{{ roomHost(room) }} · {{ room.openSlots }} open slot{{ room.openSlots === 1 ? '' : 's' }}</span>
            </div>
            <ArrowRight :size="15" class="recent-arrow" />
          </a>
        </div>
        <div v-else class="preview-empty">
          <Radio :size="20" />
          <span>It's quiet in here. Why not open the first Pub?</span>
          <button type="button" class="btn btn-soft btn-sm" @click="emit('create')">
            <Plus :size="14" /> Open a Pub
          </button>
        </div>
      </div>
    </section>

    <section v-if="visibleStores.length" class="home-stores container">
      <div class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Store :size="17" /> Stores in Nostr Pub</h2>
            <p>Visit a shop to see products, location and seller details.</p>
          </div>
          <a class="btn btn-ghost btn-sm" href="#/stores">All stores <ArrowRight :size="14" /></a>
        </div>
        <div class="store-strip">
          <a
            v-for="store in visibleStores.slice(0, 4)"
            :key="store.address"
            class="mini-store"
            :href="`#/stores?store=${encodeURIComponent(store.address)}`"
          >
            <span class="mini-store-mark">{{ storeName(store).charAt(0).toUpperCase() }}</span>
            <div>
              <strong>{{ storeName(store) }}</strong>
              <span>
                <MapPin v-if="storeLocation(store)" :size="11" />
                {{
                  storeLocation(store)
                    ? storeLocation(store)!.label || formatCoords(storeLocation(store)!)
                    : `${store.productCount ?? 'Encrypted'} products`
                }}
              </span>
            </div>
          </a>
        </div>
      </div>
    </section>

    <section class="home-about container">
      <div class="preview-panel panel about-panel">
        <div class="preview-head">
          <div>
            <h2><Sparkles :size="17" /> About Nostr Pub</h2>
            <p>
              Nostr Pub is a place for the Nostr community to meet, hang out, talk and share. Open a Pub, invite your
              mates, make a call or simply pull up a seat. No central server. No accounts. Just Nostr.
            </p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.home-view { padding-bottom: 72px; }
.home-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.22fr) minmax(0, 0.78fr);
  gap: 34px;
  align-items: center;
  padding-top: 40px;
  padding-bottom: 28px;
}
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--accent-2); }
.hero-title { margin-top: 12px; font-size: clamp(34px, 4.8vw, 56px); line-height: 1.04; letter-spacing: -0.035em; font-weight: 800; font-family: var(--font-display); }
.hero-tagline { margin-top: 10px; color: var(--amber); font-size: 16px; }
.grad-text { color: var(--text); }
.page-lead { margin-top: 16px; max-width: 650px; color: var(--text-soft); font-size: 15px; line-height: 1.65; }
.page-lead strong { color: var(--text); }
.hero-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.apk-download-btn { border-color: rgba(134,239,172, 0.32); background: rgba(134,239,172, 0.08); color: #dcfce7; }
.apk-download-btn:hover { background: rgba(134,239,172, 0.14); border-color: rgba(134,239,172, 0.5); }
.apk-btn-meta { margin-left: 4px; font-size: 10.5px; font-weight: 600; color: #bbf7d0; opacity: 0.9; }
.hero-stats { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.stat-chip { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 99px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.03); color: var(--muted); font-size: 12.5px; }
.stat-chip strong { color: var(--text); }
.hero-card { display: flex; flex-direction: column; gap: 13px; padding: 18px; border-radius: 20px; background: var(--panel-strong); }
.hero-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 11px; border-bottom: 1px solid var(--border); }
.spark-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); display: inline-block; margin-right: 4px; }
.hero-npub { font-size: 10.5px; color: var(--muted); }
.hero-card-row { display: flex; align-items: flex-start; gap: 10px; }
.row-icon { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 10px; background: var(--accent-soft); color: var(--amber); flex: none; }
.hero-card-row div { display: flex; flex-direction: column; gap: 1px; }
.hero-card-row strong { font-size: 13px; font-weight: 700; }
.hero-card-row span { font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.hero-settings-btn { align-self: flex-start; margin-top: 2px; }
.home-social { margin-top: 4px; }
.social-columns { display: grid; grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr); gap: 16px; align-items: start; }
.home-side-col { display: flex; flex-direction: column; gap: 16px; }
.home-feed-panel { gap: 13px; }
.home-posts { display: flex; flex-direction: column; gap: 8px; }
.home-post { display: flex; align-items: flex-start; gap: 9px; padding: 9px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); }
.home-post-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.home-post-meta { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
.home-post-meta strong { font-size: 12.5px; }
.home-post-link { display: flex; flex-direction: column; gap: 2px; }
.home-post-link strong { font-size: 13.5px; }
.home-post-link span { color: var(--text-soft); font-size: 12.5px; line-height: 1.45; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
.home-post-stats { display: flex; gap: 9px; flex-wrap: wrap; color: var(--muted); font-size: 11px; }
.home-post-stats span { display: inline-flex; align-items: center; gap: 4px; }
.home-post-stats .donated { color: var(--amber); }
.popular-strip { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border); }
.popular-list { display: flex; gap: 6px; flex-wrap: wrap; }
.popular-chip { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 99px; border: 1px solid var(--border); background: var(--panel-soft); color: var(--text-soft); font-size: 11.5px; }
.popular-chip em { font-style: normal; color: var(--amber); }
.support-list { display: flex; flex-direction: column; gap: 7px; }
.support-row { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); }
.support-row > div { display: flex; flex-direction: column; }
.support-row strong { font-size: 12.5px; }
.people-row { display: flex; gap: 6px; flex-wrap: wrap; }
.section-head { margin-bottom: 14px; }
.section-head h2 { font-size: 23px; font-weight: 770; letter-spacing: -0.025em; font-family: var(--font-display); }
.section-head p { margin-top: 3px; color: var(--muted); font-size: 13px; }
.home-tabs { margin-top: 26px; }
.tabs-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 13px; }
.hall-tab-card { display: flex; align-items: flex-start; gap: 12px; padding: 16px; border-radius: 17px; transition: transform 0.16s ease, border-color 0.16s ease, background 0.16s ease; }
.hall-tab-card:hover { transform: translateY(-2px); border-color: rgba(255,255,255, 0.42); background: rgba(255,255,255, 0.055); }
.tab-icon { display: inline-flex; align-items: center; justify-content: center; width: 42px; height: 42px; border-radius: 13px; flex: none; }
.tab-icon.violet { background: var(--accent-soft); color: var(--amber); }
.tab-icon.cyan { background: rgba(103,232,249, 0.14); color: #cffafe; }
.tab-icon.amber { background: var(--amber-soft); color: var(--amber); }
.tab-icon.green { background: var(--green-soft); color: #dcfce7; }
.tab-icon.pink { background: rgba(248,113,113, 0.13); color: #fca5a5; }
.tab-icon.slate { background: rgba(161,161,170, 0.13); color: #d4d4d8; }
.tab-copy { flex: 1; min-width: 0; }
.tab-copy h3 { display: inline-flex; align-items: center; gap: 7px; font-size: 15.5px; font-weight: 730; }
.tab-count { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 19px; padding: 0 6px; border-radius: 99px; background: rgba(255, 255, 255, 0.07); color: var(--muted); font-size: 10.5px; font-weight: 700; }
.tab-count.alert { background: var(--amber); color: #0c0c0f; }
.tab-copy p { margin-top: 4px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.tab-arrow { color: var(--faint); flex: none; margin-top: 3px; transition: transform 0.16s ease, color 0.16s ease; }
.hall-tab-card:hover .tab-arrow { color: var(--text); transform: translateX(2px); }
.home-preview { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; margin-top: 20px; }
.home-stores { margin-top: 16px; }
.preview-panel { display: flex; flex-direction: column; gap: 12px; padding: 16px; border-radius: 18px; }
.preview-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.preview-head h2 { display: inline-flex; align-items: center; gap: 7px; font-size: 16px; font-weight: 740; font-family: var(--font-display); }
.preview-head h2 svg { color: var(--accent-2); }
.preview-head p { margin-top: 2px; color: var(--muted); font-size: 12px; }
.recent-products, .live-rooms { display: flex; flex-direction: column; gap: 7px; }
.recent-product, .live-room, .mini-store { display: flex; align-items: center; gap: 10px; padding: 8px 9px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); color: inherit; transition: border-color 0.15s ease, background 0.15s ease; }
.recent-product:hover, .live-room:hover, .mini-store:hover { border-color: rgba(255,255,255, 0.4); background: rgba(255,255,255, 0.055); }
.recent-thumb { width: 44px; height: 44px; border-radius: 10px; overflow: hidden; flex: none; background: rgba(255, 255, 255, 0.04); display: flex; align-items: center; justify-content: center; color: var(--faint); }
.recent-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.recent-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.recent-copy strong { font-size: 12.5px; font-weight: 680; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recent-copy span { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recent-copy .recent-price { color: var(--text-soft); font-weight: 600; }
.recent-price em { font-style: normal; color: var(--amber); font-size: 10.5px; }
.recent-arrow { color: var(--faint); flex: none; }
.live-room > div, .mini-store > div { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.live-room strong, .mini-store strong { font-size: 12.5px; font-weight: 680; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live-room span, .mini-store span { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); }
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--green); box-shadow: 0 0 0 3px rgba(134,239,172, 0.15); flex: none; }
.preview-empty { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; padding: 12px; border-radius: 12px; border: 1px dashed var(--border); color: var(--muted); font-size: 12.5px; }
.preview-empty span { flex: 1; min-width: 140px; }
.store-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 9px; }
.mini-store-mark { width: 34px; height: 34px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; flex: none; background: var(--accent-grad); color: #0c0c0f; font-size: 13px; font-weight: 800; }
.home-about { padding-bottom: 18px; margin-top: 16px; }
.about-panel p { max-width: 820px; color: var(--muted); font-size: 13.5px; line-height: 1.6; }
@media (max-width: 1020px) {
  .home-hero { grid-template-columns: 1fr; }
  .hero-card { display: none; }
  .social-columns { grid-template-columns: 1fr; }
  .tabs-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .home-preview { grid-template-columns: 1fr; }
  .store-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .tabs-grid, .store-strip { grid-template-columns: 1fr; }
  .home-hero { padding-top: 26px; }
  .hero-actions .btn { flex: 1 1 calc(50% - 10px); min-height: 44px; }
  .hero-actions .btn:first-child { flex-basis: 100%; }
}
.home-avatar-link { display: inline-flex; flex: none; border-radius: 50%; }
.home-author-link { color: inherit; text-decoration: none; }
.home-author-link:hover { text-decoration: underline; }
.home-people-link { display: inline-flex; border-radius: 50%; }
</style>
