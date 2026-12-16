<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Antenna, BookOpen, Download, House, MessagesSquare, Package, Settings, ShoppingCart, Store } from '@lucide/vue'
import ApiDocsView from './components/ApiDocsView.vue'
import CallView from './components/CallView.vue'
import CartView from './components/CartView.vue'
import CreateRoomModal from './components/CreateRoomModal.vue'
import GuestSessionView from './components/GuestSessionView.vue'
import HomeView from './components/HomeView.vue'
import HostRoomView from './components/HostRoomView.vue'
import JoinModal from './components/JoinModal.vue'
import MessengerView from './components/MessengerView.vue'
import OffersView from './components/OffersView.vue'
import ProductsView from './components/ProductsView.vue'
import SettingsModal from './components/SettingsModal.vue'
import StoresView from './components/StoresView.vue'
import Toasts from './components/Toasts.vue'
import { app } from './lib/app'
import { APP_VERSION } from './lib/version'
import { ANDROID_APK_SIZE, ANDROID_APK_URL, ANDROID_APP_VERSION } from './lib/appLinks'
import { messengerService } from './lib/messengerService'
import { nostr } from './lib/nostr'
import { shortNpub } from './lib/protocol'
import { storeService } from './lib/storeService'
import type { OfferSummary, RoomGroup } from './lib/types'

app.init()

type Route = 'home' | 'p2p' | 'stores' | 'products' | 'messenger' | 'cart' | 'api'

function routeFromHash(): Route {
  const hash = location.hash
  if (hash.startsWith('#/api')) return 'api'
  if (hash.startsWith('#/stores')) return 'stores'
  if (hash.startsWith('#/products')) return 'products'
  if (hash.startsWith('#/messenger')) return 'messenger'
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
const cartCount = computed(() => storeService.cartItems().length)

const showCreate = ref(false)
const showSettings = ref(false)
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
    return `Hosting · ${activeRoom.value.state.openOffers} open`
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
        <a class="brand" href="#/" aria-label="Nostr Hall home">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
              <rect x="3" y="8" width="15" height="16" rx="4.5" stroke="currentColor" stroke-width="2.4" />
              <path d="M20 13.2 29 8.5v15L20 18.8v-5.6Z" fill="currentColor" />
              <circle cx="10.5" cy="16" r="3" fill="currentColor" />
            </svg>
          </span>
          <span class="brand-text">
            <strong>Nostr Hall</strong>
            <small>P2P · Stores · Messenger</small>
          </span>
        </a>

        <nav class="nav" aria-label="Primary">
          <a class="nav-tab" :class="{ active: route === 'home' }" href="#/">
            <House :size="15" /> Home
          </a>
          <a class="nav-tab" :class="{ active: route === 'p2p' }" href="#/p2p">
            <Antenna :size="15" /> P2P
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
          <a class="nav-tab" :class="{ active: route === 'api' }" href="#/api">
            <BookOpen :size="15" /> API &amp; Protocol
          </a>
        </nav>

        <div class="topbar-right">
          <a
            class="apk-download topbar-apk-btn"
            :href="ANDROID_APK_URL"
            download="NostrHall-android.apk"
            target="_blank"
            rel="noopener"
            data-testid="topbar-apk-btn"
            :title="`Download the Nostr Hall Android app · v${ANDROID_APP_VERSION} · ${ANDROID_APK_SIZE}`"
            aria-label="Download Nostr Hall for Android (APK)"
          >
            <Download :size="15" />
            <span class="apk-btn-label">APK</span>
          </a>
          <a v-if="showLivePill" class="live-pill" href="#/p2p" :title="`Return to your ${activeRoom ? 'room' : 'session'}`">
            <span class="live-pill-dot" :class="{ on: livePillActive }"></span>
            <span class="live-pill-text">{{ livePillText }}</span>
          </a>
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
      <ApiDocsView v-else-if="route === 'api'" />
      <StoresView v-else-if="route === 'stores'" />
      <ProductsView v-else-if="route === 'products'" />
      <MessengerView v-else-if="route === 'messenger'" />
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
          <span class="foot-mark">Nostr Hall v{{ APP_VERSION }} · nostr-webrtc/1</span>
          <span class="foot-sep">·</span>
          <span>30069 P2P / 30070 stores / 30071 images / 30072 orders / 30073 escrow / 1074 actions / 1069 answers / 4 DMs / 3 contacts / 5 deletes</span>
        </span>
        <span class="foot-right">
          <a href="#/">Home</a>
          <a href="#/p2p">P2P</a>
          <a href="#/stores">Stores</a>
          <a href="#/products">Products</a>
          <a href="#/messenger">Messenger</a>
          <a href="#/cart">Cart</a>
          <a href="#/api">API &amp; Protocol</a>
          <a :href="ANDROID_APK_URL" download="NostrHall-android.apk" target="_blank" rel="noopener">Android APK</a>
          <button type="button" class="foot-link-btn" @click="showSettings = true">Settings</button>
        </span>
      </div>
    </footer>

    <CreateRoomModal v-if="showCreate" @close="showCreate = false" />
    <JoinModal v-if="joinTarget" :room="joinTarget" @close="joinTarget = null" />
    <SettingsModal v-if="showSettings" @close="showSettings = false" />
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
  background: rgba(6, 10, 19, 0.78);
  backdrop-filter: blur(18px) saturate(1.25);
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
  border-radius: 11px;
  background: linear-gradient(135deg, rgba(139, 124, 255, 0.9), rgba(34, 211, 238, 0.85));
  color: #07101f;
  box-shadow: 0 8px 22px rgba(102, 126, 255, 0.3);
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
  padding: 4px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.045);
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
  background: rgba(139, 124, 255, 0.17);
  color: #ebe7ff;
  box-shadow: inset 0 0 0 1px rgba(139, 124, 255, 0.28);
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
  color: #06111f;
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
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 12px;
  border-radius: 99px;
  border: 1px solid rgba(139, 124, 255, 0.36);
  background: rgba(139, 124, 255, 0.12);
  color: #e4dfff;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition: background 0.15s ease;
}
.live-pill:hover {
  background: rgba(139, 124, 255, 0.22);
}
.live-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--amber);
}
.live-pill-dot.on {
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.18);
  animation: pulse 1.8s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    box-shadow: 0 0 0 5px rgba(52, 211, 153, 0.06);
  }
}
.apk-download {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 10px;
  border-radius: 10px;
  border: 1px solid rgba(52, 211, 153, 0.34);
  background: rgba(52, 211, 153, 0.09);
  color: #a7f3d0;
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.apk-download:hover {
  background: rgba(52, 211, 153, 0.17);
  border-color: rgba(52, 211, 153, 0.55);
  color: #d1fae5;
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
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16);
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
  background: rgba(5, 9, 17, 0.55);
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
  gap: 14px;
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
}
</style>
