<script setup lang="ts">
import { computed, watch } from 'vue'
import {
  Antenna,
  ArrowRight,
  BookOpen,
  Download,
  MapPin,
  MessagesSquare,
  Package,
  Plus,
  Radio,
  ShoppingCart,
  Sparkles,
  Store,
  Wifi,
} from '@lucide/vue'
import { app } from '../lib/app'
import { groupOffersByRoom } from '../lib/offers'
import { storeService } from '../lib/storeService'
import { messengerService } from '../lib/messengerService'
import { reportService } from '../lib/reportService'
import { nostr } from '../lib/nostr'
import { formatCoords } from '../lib/geo'
import { formatBtc, formatFiat } from '../lib/fx'
import { shortNpub } from '../lib/protocol'
import { ANDROID_APK_SIZE, ANDROID_APK_URL, ANDROID_APP_VERSION } from '../lib/appLinks'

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

function storeName(store: (typeof stores.value)[number]): string {
  return storeService.payloadFor(store)?.name ?? store.name
}

function storeLocation(store: (typeof stores.value)[number]) {
  return storeService.payloadFor(store)?.location ?? null
}

function roomHost(room: (typeof rooms.value)[number]): string {
  return room.hostName || 'Host'
}
</script>

<template>
  <div class="home-view">
    <section class="home-hero container">
      <div class="hero-copy">
        <span class="eyebrow"><Sparkles :size="13" /> Nostr Hall · serverless social marketplace</span>
        <h1 class="hero-title">
          Meet, chat &amp; trade.<br />
          <span class="grad-text">Everything on Nostr.</span>
        </h1>
        <p class="page-lead">
          Welcome to <strong>Nostr Hall</strong> — P2P WebRTC rooms, a global product catalog, stores with
          OpenStreetMap locations and self-custodial Bitcoin escrow, private encrypted Messenger chats with live
          location sharing, and a complete protocol API. Pick any tab below to start.
        </p>
        <div class="hero-actions">
          <button type="button" class="btn btn-primary btn-lg" data-testid="home-create-room-btn" @click="emit('create')">
            <Plus :size="18" /> Create a P2P room
          </button>
          <a class="btn btn-outline btn-lg" href="#/products">
            <Package :size="17" /> Browse products
          </a>
          <a class="btn btn-outline btn-lg" href="#/stores">
            <Store :size="17" /> Open stores
          </a>
          <a
            class="btn btn-soft btn-lg apk-download-btn"
            :href="ANDROID_APK_URL"
            download="NostrHall-android.apk"
            target="_blank"
            rel="noopener"
            data-testid="download-apk-btn"
            :title="`Download the signed Nostr Hall Android APK · v${ANDROID_APP_VERSION} · ${ANDROID_APK_SIZE}`"
          >
            <Download :size="17" /> Download Android APK
            <span class="apk-btn-meta mono">v{{ ANDROID_APP_VERSION }} · {{ ANDROID_APK_SIZE }}</span>
          </a>
        </div>
        <div class="hero-stats">
          <span class="stat-chip"><Wifi :size="13" /> <strong>{{ relayCount }}</strong> relay{{ relayCount === 1 ? '' : 's' }}</span>
          <span class="stat-chip mono">#{{ hashtag }}</span>
          <span class="stat-chip"><Antenna :size="13" /> <strong>{{ rooms.length }}</strong> live P2P room{{ rooms.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Store :size="13" /> <strong>{{ visibleStores.length }}</strong> store{{ visibleStores.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Package :size="13" /> <strong>{{ catalog.length }}</strong> product{{ catalog.length === 1 ? '' : 's' }}</span>
        </div>
      </div>

      <div class="hero-card panel">
        <div class="hero-card-head">
          <span class="badge badge-violet"><span class="spark-dot"></span> Your Hall</span>
          <span class="mono hero-npub">{{ shortNpub(npub, 18, 6) }}</span>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><MessagesSquare :size="16" /></span>
          <div>
            <strong>{{ conversations }} conversation{{ conversations === 1 ? '' : 's' }}</strong>
            <span>{{ contacts }} contact{{ contacts === 1 ? '' : 's' }} · {{ unread }} unread</span>
          </div>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><ShoppingCart :size="16" /></span>
          <div>
            <strong>{{ cartCount }} item{{ cartCount === 1 ? '' : 's' }} in your cart</strong>
            <span>Locked products · direct BTC or 2-of-2 self escrow</span>
          </div>
        </div>
        <div class="hero-card-row">
          <span class="row-icon"><MapPin :size="16" /></span>
          <div>
            <strong>{{ locatedStores }} store{{ locatedStores === 1 ? '' : 's' }} on OpenStreetMap</strong>
            <span>Sort catalog products by distance</span>
          </div>
        </div>
        <button type="button" class="btn btn-soft btn-sm hero-settings-btn" @click="emit('open-settings')">
          Identity &amp; relay settings
        </button>
      </div>
    </section>

    <section class="home-tabs container">
      <div class="section-head">
        <div>
          <h2>All tabs</h2>
          <p>Every area of Nostr Hall is one click away.</p>
        </div>
      </div>
      <div class="tabs-grid">
        <a class="hall-tab-card panel" href="#/p2p" data-testid="home-tab-card" data-tab="p2p">
          <span class="tab-icon violet"><Antenna :size="21" /></span>
          <div class="tab-copy">
            <h3>P2P <span class="tab-count">{{ rooms.length }}</span></h3>
            <p>Public peer-to-peer WebRTC rooms with video, audio, screen sharing, chat and files.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/stores" data-testid="home-tab-card" data-tab="stores">
          <span class="tab-icon cyan"><Store :size="21" /></span>
          <div class="tab-copy">
            <h3>Stores <span class="tab-count">{{ visibleStores.length }}</span></h3>
            <p>Publish public or password-encrypted stores, OSM locations, product images and BTC payment details.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/products" data-testid="home-tab-card" data-tab="products">
          <span class="tab-icon amber"><Package :size="21" /></span>
          <div class="tab-copy">
            <h3>Products <span class="tab-count">{{ catalog.length }}</span></h3>
            <p>Search every store's products, filter by category, sort by newest or distance from your location.</p>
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
            <p>Encrypted NIP-04 DMs, contacts, private room invites, audio/video calls and live location sharing.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/cart" data-testid="home-tab-card" data-tab="cart">
          <span class="tab-icon pink"><ShoppingCart :size="21" /></span>
          <div class="tab-copy">
            <h3>Cart <span class="tab-count">{{ cartCount }}</span></h3>
            <p>Locked and paid products, direct BTC settlement, self-custodial 2-of-2 escrow and order chat.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
        <a class="hall-tab-card panel" href="#/api" data-testid="home-tab-card" data-tab="api">
          <span class="tab-icon slate"><BookOpen :size="21" /></span>
          <div class="tab-copy">
            <h3>API &amp; Protocol</h3>
            <p>Complete event kinds, payloads, Nostr store, escrow, location and window.NostrHall documentation.</p>
          </div>
          <ArrowRight :size="16" class="tab-arrow" />
        </a>
      </div>
    </section>

    <section class="home-preview container">
      <div class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Package :size="17" /> Recent products</h2>
            <p>Newest additions across all searchable stores.</p>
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
          <span>No products yet — publish a store to populate the catalog.</span>
          <a class="btn btn-soft btn-sm" href="#/stores">Open Stores</a>
        </div>
      </div>

      <div class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Radio :size="17" /> Live P2P rooms</h2>
            <p>Public rooms currently open on #{{ hashtag }}.</p>
          </div>
          <a class="btn btn-ghost btn-sm" href="#/p2p">Open P2P <ArrowRight :size="14" /></a>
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
          <span>No public rooms live right now.</span>
          <button type="button" class="btn btn-soft btn-sm" @click="emit('create')">
            <Plus :size="14" /> Create a P2P room
          </button>
        </div>
      </div>
    </section>

    <section class="home-stores container">
      <div v-if="visibleStores.length" class="preview-panel panel">
        <div class="preview-head">
          <div>
            <h2><Store :size="17" /> Stores in the Hall</h2>
            <p>Open a store to see products, location and seller details.</p>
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
  </div>
</template>

<style scoped>
.home-view {
  padding-bottom: 72px;
}
.home-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.75fr);
  gap: 34px;
  align-items: center;
  padding-top: 42px;
  padding-bottom: 32px;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent-2);
}
.hero-title {
  margin-top: 12px;
  font-size: clamp(34px, 4.8vw, 56px);
  line-height: 1.04;
  letter-spacing: -0.035em;
  font-weight: 800;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.page-lead {
  margin-top: 16px;
  max-width: 650px;
  color: var(--text-soft);
  font-size: 15px;
  line-height: 1.65;
}
.page-lead strong {
  color: var(--text);
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 22px;
}
.apk-download-btn {
  border-color: rgba(52, 211, 153, 0.35);
  background: rgba(52, 211, 153, 0.09);
  color: #c7f9e8;
}
.apk-download-btn:hover {
  background: rgba(52, 211, 153, 0.16);
  border-color: rgba(52, 211, 153, 0.55);
}
.apk-btn-meta {
  margin-left: 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: #86efac;
  opacity: 0.9;
}
.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
}
.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--muted);
  font-size: 12.5px;
}
.stat-chip strong {
  color: var(--text);
}
.hero-card {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 18px;
  border-radius: 20px;
}
.hero-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 11px;
  border-bottom: 1px solid var(--border);
}
.spark-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  display: inline-block;
}
.hero-npub {
  font-size: 10.5px;
  color: var(--muted);
}
.hero-card-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.row-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(139, 124, 255, 0.13);
  color: #d9d3ff;
  flex: none;
}
.hero-card-row div {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.hero-card-row strong {
  font-size: 13px;
  font-weight: 700;
}
.hero-card-row span {
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.45;
}
.hero-settings-btn {
  align-self: flex-start;
  margin-top: 2px;
}
.section-head {
  margin-bottom: 14px;
}
.section-head h2 {
  font-size: 23px;
  font-weight: 770;
  letter-spacing: -0.025em;
}
.section-head p {
  margin-top: 3px;
  color: var(--muted);
  font-size: 13px;
}
.tabs-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.hall-tab-card {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border-radius: 17px;
  transition:
    transform 0.16s ease,
    border-color 0.16s ease,
    background 0.16s ease;
}
.hall-tab-card:hover {
  transform: translateY(-2px);
  border-color: rgba(139, 124, 255, 0.42);
  background: rgba(139, 124, 255, 0.06);
}
.tab-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  flex: none;
}
.tab-icon.violet {
  background: rgba(139, 124, 255, 0.16);
  color: #cfc8ff;
}
.tab-icon.cyan {
  background: rgba(34, 211, 238, 0.13);
  color: #a5f3fc;
}
.tab-icon.amber {
  background: rgba(251, 191, 36, 0.14);
  color: #fde68a;
}
.tab-icon.green {
  background: rgba(52, 211, 153, 0.13);
  color: #a7f3d0;
}
.tab-icon.pink {
  background: rgba(251, 113, 133, 0.14);
  color: #fecdd3;
}
.tab-icon.slate {
  background: rgba(148, 163, 184, 0.13);
  color: #cbd5e1;
}
.tab-copy {
  flex: 1;
  min-width: 0;
}
.tab-copy h3 {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 15.5px;
  font-weight: 730;
}
.tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 19px;
  padding: 0 6px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.08);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 700;
}
.tab-count.alert {
  background: var(--accent-grad);
  color: #06111f;
}
.tab-copy p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
}
.tab-arrow {
  color: var(--faint);
  flex: none;
  margin-top: 3px;
  transition: transform 0.16s ease, color 0.16s ease;
}
.hall-tab-card:hover .tab-arrow {
  color: var(--text);
  transform: translateX(2px);
}
.home-preview {
  display: grid;
  grid-template-columns: 1.1fr 0.9fr;
  gap: 16px;
  margin-top: 20px;
}
.home-stores {
  margin-top: 16px;
}
.preview-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 18px;
}
.preview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.preview-head h2 {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 16px;
  font-weight: 740;
}
.preview-head h2 svg {
  color: var(--accent-2);
}
.preview-head p {
  margin-top: 2px;
  color: var(--muted);
  font-size: 12px;
}
.recent-products,
.live-rooms {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.recent-product,
.live-room,
.mini-store {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 9px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  color: inherit;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.recent-product:hover,
.live-room:hover,
.mini-store:hover {
  border-color: rgba(139, 124, 255, 0.4);
  background: rgba(139, 124, 255, 0.06);
}
.recent-thumb {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  overflow: hidden;
  flex: none;
  background: rgba(255, 255, 255, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--faint);
}
.recent-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.recent-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.recent-copy strong {
  font-size: 12.5px;
  font-weight: 680;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-copy span {
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-copy .recent-price {
  color: var(--text-soft);
  font-weight: 600;
}
.recent-price em {
  font-style: normal;
  color: #fcd34d;
  font-size: 10.5px;
}
.recent-arrow {
  color: var(--faint);
  flex: none;
}
.live-room > div,
.mini-store > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.live-room strong,
.mini-store strong {
  font-size: 12.5px;
  font-weight: 680;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live-room span,
.mini-store span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
}
.live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.15);
  flex: none;
}
.preview-empty {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  padding: 12px;
  border-radius: 12px;
  border: 1px dashed var(--border);
  color: var(--muted);
  font-size: 12.5px;
}
.preview-empty span {
  flex: 1;
  min-width: 140px;
}
.store-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 9px;
}
.mini-store-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: linear-gradient(135deg, rgba(139, 124, 255, 0.85), rgba(34, 211, 238, 0.75));
  color: #07101f;
  font-size: 13px;
  font-weight: 800;
}
@media (max-width: 1020px) {
  .home-hero {
    grid-template-columns: 1fr;
  }
  .hero-card {
    display: none;
  }
  .tabs-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .home-preview {
    grid-template-columns: 1fr;
  }
  .store-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .tabs-grid,
  .store-strip {
    grid-template-columns: 1fr;
  }
}
</style>
