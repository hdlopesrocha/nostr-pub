<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Antenna, Beer, Bell, BookOpen, Code, Download, Heart, House, MessagesSquare, Newspaper, Package, Radio, Scale, Settings, ShieldCheck, ShoppingCart, Store } from '@lucide/vue'
import ApiDocsView from './components/ApiDocsView.vue'
import DevelopersView from './components/DevelopersView.vue'
import DatingView from './components/DatingView.vue'
import DonationView from './components/DonationView.vue'
import CallView from './components/CallView.vue'
import CartView from './components/CartView.vue'
import CheckoutView from './components/CheckoutView.vue'
import CreateRoomModal from './components/CreateRoomModal.vue'
import DisputesView from './components/DisputesView.vue'
import GuestSessionView from './components/GuestSessionView.vue'
import HomeView from './components/HomeView.vue'
import HostRoomView from './components/HostRoomView.vue'
import JoinModal from './components/JoinModal.vue'
import MessengerView from './components/MessengerView.vue'
import ModerationView from './components/ModerationView.vue'
import NotificationsModal from './components/NotificationsModal.vue'
import OffersView from './components/OffersView.vue'
import OrdersView from './components/OrdersView.vue'
import ProductsView from './components/ProductsView.vue'
import SettingsModal from './components/SettingsModal.vue'
import SocialView from './components/SocialView.vue'
import StoresView from './components/StoresView.vue'
import Toasts from './components/Toasts.vue'
import { app } from './lib/app'
import { APP_VERSION } from './lib/version'
import { ANDROID_APK_SIZE } from './lib/appLinks'
import {
  androidApkDownloadUrl,
  androidApkDownloadVersion,
  showAndroidApkDownload,
} from './lib/androidUpdate'
import { messengerService } from './lib/messengerService'
import { nostr } from './lib/nostr'
import { shortNpub } from './lib/protocol'
import { cartService } from './lib/cartService'
import { unreadNotifications } from './lib/notifications'
import type { OfferSummary, RoomGroup } from './lib/types'

app.init()

type Route = 'home' | 'p2p' | 'stores' | 'products' | 'messenger' | 'cart' | 'checkout' | 'orders' | 'disputes' | 'social' | 'dating' | 'moderation' | 'api' | 'developers' | 'donate'

function routeFromHash(): Route {
  const hash = location.hash
  if (hash.startsWith('#/donate')) return 'donate'
  if (hash.startsWith('#/dating')) return 'dating'
  if (hash.startsWith('#/moderation')) return 'moderation'
  if (hash.startsWith('#/developers')) return 'developers'
  if (hash.startsWith('#/api')) return 'api'
  if (hash.startsWith('#/social')) return 'social'
  if (hash.startsWith('#/stores')) return 'stores'
  if (hash.startsWith('#/products')) return 'products'
  if (hash.startsWith('#/messenger')) return 'messenger'
  if (hash.startsWith('#/checkout')) return 'checkout'
  if (hash.startsWith('#/orders')) return 'orders'
  if (hash.startsWith('#/disputes')) return 'disputes'
  if (hash.startsWith('#/cart')) return 'cart'
  if (hash.startsWith('#/p2p') || hash.startsWith('#/offers')) return 'p2p'
  return 'home'
}

const route = ref<Route>(routeFromHash())
function onHashChange(): void {
  route.value = routeFromHash()
}
onMounted(() => window.addEventListener('hashchange', onHashChange))
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange))

const activeRoom = app.activeRoom
const activeSession = app.activeSession
const call = app.call

const offers = computed<OfferSummary[]>(() => app.feed.offers.value)
const feedLoading = computed(() => app.feed.loading.value)
const hashtag = computed(() => nostr.hashtag.value)
const relayCount = computed(() => nostr.relays.value.length)
const npubShort = computed(() => shortNpub(nostr.npub.value, 10, 5))
const unreadCount = computed(() => messengerService.totalUnread())
const cartCount = computed(() => cartService.itemCount())

const showCreate = ref(false)
const showSettings = ref(false)
const showNotifications = ref(false)
const joinTarget = ref<RoomGroup | null>(null)

const showLivePill = computed(
  () =>
    !call.value &&
    route.value !== 'home' &&
    route.value !== 'p2p' &&
    (!!activeRoom.value || !!activeSession.value),
)
const livePillText = computed(() => {
  if (activeRoom.value) {
    return `Pub Host · ${activeRoom.value.state.openOffers} open`
  }
  if (activeSession.value) {
    return `In session · ${activeSession.value.state.status}`
  }
  return ''
})
const livePillActive = computed(() => {
  if (activeRoom.value) return activeRoom.value.state.status === 'live'
  if (activeSession.value) return activeSession.value.state.status === 'connected'
  return false
})

function refreshFeed(): void {
  app.feed.refresh()
}

function openJoin(room: RoomGroup): void {
  joinTarget.value = room
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="container topbar-inner">
        <a class="brand" href="#/" aria-label="Nostr Pub home">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 108 108" width="36" height="36" fill="none">
              <defs>
                <linearGradient id="np-bg" x1="0" y1="0" x2="108" y2="108" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#2a1f18" />
                  <stop offset="1" stop-color="#17120f" />
                </linearGradient>
                <linearGradient id="np-amber" x1="34" y1="46" x2="72" y2="78" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#f3d59f" />
                  <stop offset="1" stop-color="#f59e0b" />
                </linearGradient>
                <linearGradient id="np-coin" x1="70" y1="66" x2="88" y2="86" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#f3d59f" />
                  <stop offset="1" stop-color="#d97706" />
                </linearGradient>
              </defs>
              <rect width="108" height="108" rx="24" fill="url(#np-bg)" />
              <!-- Nostr broadcast arcs + beacon -->
              <path d="M40 24 Q54 16 68 24" stroke="#7fa8a0" stroke-width="4" stroke-linecap="round" opacity="0.55" />
              <path d="M46 29 Q54 24 62 29" stroke="#7fa8a0" stroke-width="4" stroke-linecap="round" opacity="0.9" />
              <circle cx="54" cy="33" r="2.6" fill="#e0b36d" />
              <!-- Foamy beer mug: the pub / meet-up -->
              <path d="M34 44 Q32 36 40 37 Q42 30 50 32 Q58 28 63 34 Q72 33 70 42 Q75 46 69 50 H36 Q30 49 34 44 Z" fill="#fff7ed" />
              <circle cx="43" cy="39" r="2" fill="#f3d59f" />
              <circle cx="57" cy="37" r="1.6" fill="#f3d59f" />
              <rect x="34" y="48" width="38" height="30" rx="7" fill="url(#np-amber)" stroke="#fff7ed" stroke-width="2.4" />
              <path d="M72 54 h4 a8 8 0 0 1 0 16 h-4" stroke="#f59e0b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
              <circle cx="44" cy="63" r="2.4" fill="#1a1208" />
              <circle cx="53" cy="63" r="2.4" fill="#1a1208" />
              <circle cx="62" cy="63" r="2.4" fill="#1a1208" />
              <!-- Subtle Bitcoin coin -->
              <circle cx="79" cy="77" r="10" fill="url(#np-coin)" stroke="#17120f" stroke-width="2" />
              <path d="M75.8 71.2 v11.6 M75.8 71.2 h4 a2.5 2.5 0 0 1 0 5 h-4 M75.8 76.2 h4.6 a2.65 2.65 0 0 1 0 5.3 h-4.6 M77.9 69.2 v2 M77.9 81.6 v2.2" stroke="#1a1208" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="brand-text">
            <strong>Nostr Pub 🍻</strong>
            <small>Your place to meet, hang out and talk</small>
          </span>
        </a>

        <nav class="nav" aria-label="Primary">
          <a class="nav-tab" :class="{ active: route === 'home' }" href="#/">
            <House :size="15" /> Home
          </a>
          <a class="nav-tab" :class="{ active: route === 'p2p' }" href="#/p2p">
            <Antenna :size="15" /> P2P
          </a>
          <a class="nav-tab" :class="{ active: route === 'social' }" href="#/social">
            <Newspaper :size="15" /> Social
          </a>
          <a class="nav-tab" :class="{ active: route === 'dating' }" href="#/dating" data-testid="nav-dating">
            <Heart :size="15" /> Dating
          </a>
          <a class="nav-tab" :class="{ active: route === 'stores' }" href="#/stores">
            <Store :size="15" /> Stores
          </a>
          <a class="nav-tab" :class="{ active: route === 'products' }" href="#/products">
            <Package :size="15" /> Products
          </a>
          <a class="nav-tab" :class="{ active: route === 'messenger' }" href="#/messenger">
            <MessagesSquare :size="15" /> Messenger
            <span v-if="unreadCount > 0" class="nav-badge">{{ unreadCount }}</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'cart' }" href="#/cart">
            <ShoppingCart :size="15" /> Cart
            <span v-if="cartCount > 0" class="nav-badge">{{ cartCount }}</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'orders' }" href="#/orders">
            <Package :size="15" /> Orders
          </a>
          <a class="nav-tab" :class="{ active: route === 'disputes' }" href="#/disputes">
            <Scale :size="15" /> Disputes
          </a>
          <a class="nav-tab" :class="{ active: route === 'moderation' }" href="#/moderation" data-testid="nav-moderation">
            <ShieldCheck :size="15" /> Moderation
          </a>
          <a class="nav-tab" :class="{ active: route === 'developers' }" href="#/developers" data-testid="nav-developers">
            <Code :size="15" /> Developers
          </a>
          <a class="nav-tab" :class="{ active: route === 'api' }" href="#/api">
            <BookOpen :size="15" /> API &amp; Protocol
          </a>
        </nav>

        <div class="topbar-right">
          <a class="beer-btn" href="#/donate" data-testid="buy-me-beer-btn" title="Buy me a beer — support free open-source development">
            <Beer :size="15" />
            <span class="beer-btn-label">Buy me a beer</span>
          </a>
          <a
            v-if="showAndroidApkDownload"
            class="apk-download topbar-apk-btn"
            :href="androidApkDownloadUrl"
            target="_blank"
            rel="noopener"
            data-testid="topbar-apk-btn"
            :title="`Download the Nostr Pub Android app · v${androidApkDownloadVersion} · ${ANDROID_APK_SIZE}`"
            aria-label="Download Nostr Pub for Android (APK)"
          >
            <Download :size="15" />
            <span class="apk-btn-label">APK</span>
          </a>
          <a v-if="showLivePill" class="live-pill" href="#/p2p" :title="`Return to your ${activeRoom ? 'room' : 'session'}`">
            <span class="live-pill-dot" :class="{ on: livePillActive }"></span>
            <span class="live-pill-text">{{ livePillText }}</span>
          </a>
          <button
            type="button"
            class="icon-btn notif-bell"
            :aria-label="`Notifications${unreadNotifications ? ` (${unreadNotifications} unread)` : ''}`"
            data-testid="notifications-btn"
            @click="showNotifications = true"
          >
            <Bell :size="17" />
            <span v-if="unreadNotifications" class="notif-badge">{{ unreadNotifications }}</span>
          </button>
          <button type="button" class="identity-btn" title="Identity & settings" @click="showSettings = true">
            <span class="identity-dot"></span>
            <span class="identity-npub mono">{{ npubShort }}</span>
            <Settings :size="15" class="identity-gear" />
          </button>
        </div>
      </div>
    </header>

    <main class="app-main">
      <CallView v-if="call" :call="call" />
      <DonationView v-else-if="route === 'donate'" />
      <DatingView v-else-if="route === 'dating'" />
      <ModerationView v-else-if="route === 'moderation'" />
      <DevelopersView v-else-if="route === 'developers'" />
      <ApiDocsView v-else-if="route === 'api'" />
      <StoresView v-else-if="route === 'stores'" />
      <ProductsView v-else-if="route === 'products'" />
      <MessengerView v-else-if="route === 'messenger'" />
      <CheckoutView v-else-if="route === 'checkout'" />
      <OrdersView v-else-if="route === 'orders'" />
      <DisputesView v-else-if="route === 'disputes'" />
      <SocialView v-else-if="route === 'social'" />
      <CartView v-else-if="route === 'cart'" />
      <HostRoomView v-else-if="activeRoom" :room="activeRoom" />
      <GuestSessionView v-else-if="activeSession" :session="activeSession" />
      <OffersView
        v-else-if="route === 'p2p'"
        :offers="offers"
        :loading="feedLoading"
        :hashtag="hashtag"
        :relay-count="relayCount"
        @create="showCreate = true"
        @join="openJoin"
        @refresh="refreshFeed"
      />
      <HomeView v-else @create="showCreate = true" @open-settings="showSettings = true" />
    </main>

    <footer class="site-foot">
      <div class="container site-foot-inner">
        <span class="foot-left">
          <span class="foot-mark">Nostr Pub 🍻 v{{ APP_VERSION }} · nostr-webrtc/1</span>
          <span class="foot-sep">·</span>
          <span>Your place to meet, hang out and talk. Powered by Nostr.</span>
        </span>
        <span class="foot-right">
          <a href="#/">Home</a>
          <a href="#/p2p">P2P</a>
          <a href="#/social">Social</a>
          <a href="#/dating">Dating</a>
          <a href="#/moderation">Moderation</a>
          <a href="#/stores">Stores</a>
          <a href="#/products">Products</a>
          <a href="#/messenger">Messenger</a>
          <a href="#/cart">Cart</a>
          <a href="#/orders">Orders</a>
          <a href="#/disputes">Disputes</a>
          <a href="#/donate">Buy me a beer</a>
          <a href="#/developers">Developers</a>
          <a href="#/api">API &amp; Protocol</a>
          <a v-if="showAndroidApkDownload" :href="androidApkDownloadUrl" target="_blank" rel="noopener">Android APK</a>
          <button type="button" class="foot-link-btn" @click="showSettings = true">Settings</button>
        </span>
      </div>
    </footer>

    <CreateRoomModal v-if="showCreate" @close="showCreate = false" />
    <JoinModal v-if="joinTarget" :room="joinTarget" @close="joinTarget = null" />
    <SettingsModal v-if="showSettings" @close="showSettings = false" />
    <NotificationsModal v-if="showNotifications" @close="showNotifications = false" />
    <Toasts />
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 50;
  border-bottom: 1px solid var(--border);
  background: rgba(23, 18, 15, 0.94);
  backdrop-filter: blur(10px);
}
.topbar-inner {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 64px;
  min-width: 0;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 11px;
  overflow: hidden;
  background: #1a120c;
  box-shadow: 0 8px 22px rgba(169, 123, 74, 0.3), inset 0 0 0 1px rgba(167, 139, 250, 0.3);
}
.brand-mark svg {
  display: block;
  width: 100%;
  height: 100%;
}
.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}
.brand-text strong {
  font-size: 15.5px;
  font-weight: 760;
  letter-spacing: -0.02em;
}
.brand-text small {
  font-size: 10.5px;
  color: var(--muted);
  letter-spacing: 0.01em;
}
.nav {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: 10px;
  flex: 1 1 0;
  padding: 4px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(235, 213, 186, 0.045);
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.nav::-webkit-scrollbar {
  display: none;
}
.nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}
.nav-tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
.nav-tab.active {
  background: rgba(212, 164, 95, 0.17);
  color: #f6ead8;
  box-shadow: inset 0 0 0 1px rgba(212, 164, 95, 0.28);
}
.nav-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--accent-grad);
  color: #1a120c;
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
}
.topbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: none;
}
.beer-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  border: 1px solid rgba(224, 179, 109, 0.42);
  background: linear-gradient(180deg, rgba(224, 179, 109, 0.18), rgba(224, 179, 109, 0.08));
  color: #f3d59f;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  flex: none;
  transition: background .14s ease, border-color .14s ease, transform .12s ease;
}
.beer-btn:hover {
  border-color: rgba(224, 179, 109, 0.75);
  background: linear-gradient(180deg, rgba(224, 179, 109, 0.28), rgba(224, 179, 109, 0.12));
  color: #fff3d6;
}
.beer-btn:active {
  transform: translateY(1px);
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 12px;
  border-radius: 99px;
  border: 1px solid rgba(212, 164, 95, 0.36);
  background: rgba(212, 164, 95, 0.12);
  color: #f6ead8;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: background 0.15s ease;
}
.live-pill:hover {
  background: rgba(212, 164, 95, 0.22);
}
.live-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--amber);
}
.live-pill-dot.on {
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.18);
  animation: pulse 1.8s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    box-shadow: 0 0 0 5px rgba(143, 184, 138, 0.06);
  }
}
.apk-download {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(143, 184, 138, 0.34);
  background: rgba(143, 184, 138, 0.09);
  color: #d6e8d2;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.apk-download:hover {
  background: rgba(143, 184, 138, 0.17);
  border-color: rgba(143, 184, 138, 0.55);
  color: #e0eddf;
}
.notif-bell {
  position: relative;
  border-color: var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.notif-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 99px;
  background: var(--amber);
  color: #1a120c;
  font-size: 9.5px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.identity-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 11px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--text-soft);
  font-size: 12.5px;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.identity-btn:hover {
  background: rgba(255, 255, 255, 0.07);
  border-color: var(--border-strong);
  color: var(--text);
}
.identity-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.16);
  flex: none;
}
.identity-npub {
  font-size: 12px;
  color: var(--text-soft);
}
.identity-gear {
  color: var(--muted);
  flex: none;
}
.app-main {
  flex: 1;
  min-width: 0;
}
.site-foot {
  border-top: 1px solid var(--border);
  background: rgba(20, 15, 12, 0.55);
  padding: 16px 0;
  margin-top: 20px;
}
.site-foot-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--faint);
}
.foot-left {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.foot-mark {
  font-family: var(--font-mono);
  color: var(--muted);
}
.foot-sep {
  color: var(--faint);
}
.foot-right {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  max-width: 100%;
}
.foot-right a,
.foot-link-btn {
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  background: transparent;
  border: 0;
  padding: 0;
}
.foot-right a:hover,
.foot-link-btn:hover {
  color: var(--text);
}
@media (max-width: 860px) {
  .brand-text small {
    display: none;
  }
  .beer-btn {
    padding: 0 9px;
  }
  .beer-btn-label {
    display: none;
  }
  .nav {
    margin-left: 0;
  }
  .identity-npub {
    display: none;
  }
  .apk-btn-label {
    display: none;
  }
  .topbar-apk-btn {
    padding: 0 8px;
  }
  .identity-btn {
    padding: 0 9px;
  }
}
@media (max-width: 560px) {
  .topbar-inner {
    gap: 8px;
    height: 58px;
  }
  .brand-text {
    display: none;
  }
  .nav-tab {
    padding: 0 9px;
    font-size: 12.5px;
  }
  .live-pill-text {
    max-width: 92px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .foot-sep,
  .foot-left span:last-child {
    display: none;
  }
  .foot-right {
    gap: 7px 11px;
  }
}
</style>
