<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Antenna, Beer, Bell, BookOpen, Code, Download, Gamepad2, Heart, House, MessagesSquare, Newspaper, Package, Radio, Scale, Settings, ShieldCheck, ShoppingCart, Store, UserRound } from '@lucide/vue'
import ApiDocsView from './components/ApiDocsView.vue'
import DevelopersView from './components/DevelopersView.vue'
import DatingView from './components/DatingView.vue'
import DonationView from './components/DonationView.vue'
import CallView from './components/CallView.vue'
import CartView from './components/CartView.vue'
import CheckoutView from './components/CheckoutView.vue'
import CreateRoomModal from './components/CreateRoomModal.vue'
import DisputesView from './components/DisputesView.vue'
import GamesView from './components/GamesView.vue'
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
import ProfileView from './components/ProfileView.vue'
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
import { profileHref } from './lib/profileNavigation'
import { cartService } from './lib/cartService'
import { unreadNotifications } from './lib/notifications'
import { socialNotificationService } from './lib/socialNotificationService'
import type { OfferSummary, RoomGroup } from './lib/types'

app.init()

type Route = 'home' | 'p2p' | 'stores' | 'products' | 'messenger' | 'cart' | 'checkout' | 'orders' | 'disputes' | 'social' | 'profile' | 'games' | 'dating' | 'moderation' | 'api' | 'developers' | 'donate'

function routeFromHash(): Route {
  const hash = location.hash
  if (hash.startsWith('#/donate') || hash === '#donate-options') return 'donate'
  if (hash.startsWith('#/dating')) return 'dating'
  if (hash.startsWith('#/moderation')) return 'moderation'
  if (hash.startsWith('#/developers')) return 'developers'
  if (hash.startsWith('#/api')) return 'api'
  if (hash.startsWith('#/profile')) return 'profile'
  if (hash.startsWith('#/social')) return 'social'
  if (hash.startsWith('#/games')) return 'games'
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
function navigateHash(href: string): void {
  if (location.hash !== href) location.hash = href
  // Update immediately as well: some embedded WebViews delay or drop
  // hashchange, which previously left every topbar link looking dead.
  route.value = routeFromHash()
}
function onDocumentClick(ev: MouseEvent): void {
  if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return
  const target = ev.target as Element | null
  const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor) return
  if (anchor.hasAttribute('download')) return
  const linkTarget = anchor.getAttribute('target')
  if (linkTarget && linkTarget !== '_self') return
  const href = anchor.getAttribute('href') || ''
  if (!href.startsWith('#/') && href !== '#donate-options') return
  ev.preventDefault()
  navigateHash(href)
}
function onOpenSettingsEvent(): void {
  showSettings.value = true
}
onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('popstate', onHashChange)
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('nw:open-settings', onOpenSettingsEvent)
})
onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('popstate', onHashChange)
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('nw:open-settings', onOpenSettingsEvent)
})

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
const totalUnreadNotifications = computed(() => {
  void socialNotificationService.visibleItems
  return unreadNotifications.value + socialNotificationService.unreadCount
})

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
                  <stop stop-color="#18181b" />
                  <stop offset="1" stop-color="#09090b" />
                </linearGradient>
                <linearGradient id="np-amber" x1="34" y1="46" x2="72" y2="78" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#f4f4f5" />
                  <stop offset="1" stop-color="#facc15" />
                </linearGradient>
                <linearGradient id="np-coin" x1="70" y1="66" x2="88" y2="86" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#f4f4f5" />
                  <stop offset="1" stop-color="#d97706" />
                </linearGradient>
              </defs>
              <rect width="108" height="108" rx="24" fill="url(#np-bg)" />
              <!-- Nostr broadcast arcs + beacon -->
              <path d="M40 24 Q54 16 68 24" stroke="#67e8f9" stroke-width="4" stroke-linecap="round" opacity="0.55" />
              <path d="M46 29 Q54 24 62 29" stroke="#67e8f9" stroke-width="4" stroke-linecap="round" opacity="0.9" />
              <circle cx="54" cy="33" r="2.6" fill="#f4f4f5" />
              <!-- Foamy beer mug: the pub / meet-up -->
              <path d="M34 44 Q32 36 40 37 Q42 30 50 32 Q58 28 63 34 Q72 33 70 42 Q75 46 69 50 H36 Q30 49 34 44 Z" fill="#ffffff" />
              <circle cx="43" cy="39" r="2" fill="#f4f4f5" />
              <circle cx="57" cy="37" r="1.6" fill="#f4f4f5" />
              <rect x="34" y="48" width="38" height="30" rx="7" fill="url(#np-amber)" stroke="#ffffff" stroke-width="2.4" />
              <path d="M72 54 h4 a8 8 0 0 1 0 16 h-4" stroke="#facc15" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
              <circle cx="44" cy="63" r="2.4" fill="#09090b" />
              <circle cx="53" cy="63" r="2.4" fill="#09090b" />
              <circle cx="62" cy="63" r="2.4" fill="#09090b" />
              <!-- Subtle Bitcoin coin -->
              <circle cx="79" cy="77" r="10" fill="url(#np-coin)" stroke="#09090b" stroke-width="2" />
              <path d="M75.8 71.2 v11.6 M75.8 71.2 h4 a2.5 2.5 0 0 1 0 5 h-4 M75.8 76.2 h4.6 a2.65 2.65 0 0 1 0 5.3 h-4.6 M77.9 69.2 v2 M77.9 81.6 v2.2" stroke="#09090b" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="brand-text">
            <strong>Nostr Pub 🍻</strong>
            <small>Your place to meet, hang out and talk</small>
          </span>
        </a>

        <nav class="nav" aria-label="Primary">
          <a class="nav-tab" :class="{ active: route === 'home' }" href="#/" title="Home" aria-label="Home">
            <House :size="19" aria-hidden="true" />
            <span class="sr-only">Home</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'p2p' }" href="#/p2p" title="P2P" aria-label="P2P">
            <Antenna :size="19" aria-hidden="true" />
            <span class="sr-only">P2P</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'social' }" href="#/social" title="Social" aria-label="Social">
            <Newspaper :size="19" aria-hidden="true" />
            <span class="sr-only">Social</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'games' }" href="#/games" data-testid="nav-games" title="Games" aria-label="Games">
            <Gamepad2 :size="19" aria-hidden="true" />
            <span class="sr-only">Games</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'dating' }" href="#/dating" data-testid="nav-dating" title="Dating" aria-label="Dating">
            <Heart :size="19" aria-hidden="true" />
            <span class="sr-only">Dating</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'stores' }" href="#/stores" title="Stores" aria-label="Stores">
            <Store :size="19" aria-hidden="true" />
            <span class="sr-only">Stores</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'products' }" href="#/products" title="Products" aria-label="Products">
            <Package :size="19" aria-hidden="true" />
            <span class="sr-only">Products</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'messenger' }" href="#/messenger" title="Messenger" aria-label="Messenger">
            <MessagesSquare :size="19" aria-hidden="true" />
            <span class="sr-only">Messenger</span>
            <span v-if="unreadCount > 0" class="nav-badge">{{ unreadCount }}</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'cart' }" href="#/cart" title="Cart" aria-label="Cart">
            <ShoppingCart :size="19" aria-hidden="true" />
            <span class="sr-only">Cart</span>
            <span v-if="cartCount > 0" class="nav-badge">{{ cartCount }}</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'orders' }" href="#/orders" title="Orders" aria-label="Orders">
            <Package :size="19" aria-hidden="true" />
            <span class="sr-only">Orders</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'disputes' }" href="#/disputes" title="Disputes" aria-label="Disputes">
            <Scale :size="19" aria-hidden="true" />
            <span class="sr-only">Disputes</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'moderation' }" href="#/moderation" data-testid="nav-moderation" title="Moderation" aria-label="Moderation">
            <ShieldCheck :size="19" aria-hidden="true" />
            <span class="sr-only">Moderation</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'developers' }" href="#/developers" data-testid="nav-developers" title="Developers" aria-label="Developers">
            <Code :size="19" aria-hidden="true" />
            <span class="sr-only">Developers</span>
          </a>
          <a class="nav-tab" :class="{ active: route === 'api' }" href="#/api" title="API &amp; Protocol" aria-label="API & Protocol">
            <BookOpen :size="19" aria-hidden="true" />
            <span class="sr-only">API &amp; Protocol</span>
          </a>
        </nav>

        <div class="topbar-right">
          <a class="beer-btn" href="#/donate" data-testid="buy-me-beer-btn" title="Buy me a beer — support free open-source development" aria-label="Buy me a beer">
            <Beer :size="17" aria-hidden="true" />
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
            <Download :size="17" aria-hidden="true" />
          </a>
          <a v-if="showLivePill" class="live-pill" href="#/p2p" :title="`Return to your ${activeRoom ? 'room' : 'session'}`">
            <span class="live-pill-dot" :class="{ on: livePillActive }"></span>
            <span class="live-pill-text">{{ livePillText }}</span>
          </a>
          <a
            v-if="npubShort"
            class="icon-btn profile-topbar-link"
            :href="profileHref(nostr.pubkey.value || '')"
            title="My public profile"
            aria-label="My public profile"
            data-testid="topbar-my-profile"
          >
            <UserRound :size="18" />
          </a>
          <button
            type="button"
            class="icon-btn notif-bell"
            :aria-label="`Notifications${totalUnreadNotifications ? ` (${totalUnreadNotifications} unread)` : ''}`"
            data-testid="notifications-btn"
            @click="showNotifications = true"
          >
            <Bell :size="18" />
            <span v-if="totalUnreadNotifications" class="notif-badge">{{ totalUnreadNotifications }}</span>
          </button>
          <button type="button" class="identity-btn" title="Identity & settings" aria-label="Identity & settings" @click="showSettings = true">
            <span class="identity-dot"></span>
            <span class="identity-npub mono">{{ npubShort }}</span>
            <Settings :size="16" class="identity-gear" />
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
      <GamesView v-else-if="route === 'games'" />
      <ProfileView v-else-if="route === 'profile'" />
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
          <a href="#/games">Games</a>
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
  background: rgba(9, 9, 11, 0.92);
  backdrop-filter: blur(12px);
}
.topbar-inner {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding-top: 8px;
  padding-bottom: 8px;
  min-width: 0;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  flex: none;
  min-width: 0;
}
.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 8px;
  overflow: hidden;
  background: #111113;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
}
.brand-mark svg {
  display: block;
  width: 100%;
  height: 100%;
}
.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.1;
}
.brand-text strong {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.02em;
  white-space: nowrap;
}
.brand-text small {
  display: none;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  margin-left: 4px;
}
.nav-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 9px;
  color: var(--text-soft);
  flex: none;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}
.nav-tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.06);
}
.nav-tab.active {
  background: var(--text);
  color: var(--bg);
}
.nav-badge {
  position: absolute;
  top: 1px;
  right: 1px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 99px;
  background: var(--text);
  color: var(--bg);
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 0 0 2px var(--bg);
}
.nav-tab.active .nav-badge {
  background: var(--bg);
  color: var(--text);
  box-shadow: 0 0 0 2px var(--text);
}
.topbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: none;
}
.beer-btn,
.apk-download {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 9px;
  border: 0;
  background: transparent;
  color: var(--muted);
  flex: none;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}
.beer-btn:hover,
.apk-download:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.06);
}
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 10px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
}
.live-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--amber);
}
.live-pill-dot.on {
  background: var(--green);
}
.notif-bell {
  position: relative;
  width: 36px;
  height: 36px;
}
.notif-badge {
  position: absolute;
  top: 1px;
  right: 1px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 99px;
  background: var(--text);
  color: var(--bg);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
}
.identity-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-soft);
  font-size: 12px;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.identity-btn:hover {
  background: rgba(255, 255, 255, 0.06);
  border-color: var(--border-strong);
  color: var(--text);
}
.identity-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
  flex: none;
}
.identity-npub {
  font-size: 11.5px;
  color: var(--muted);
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
  background: transparent;
  padding: 18px 0;
  margin-top: 24px;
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
  font-weight: 450;
  background: transparent;
  border: 0;
  padding: 0;
}
.foot-right a:hover,
.foot-link-btn:hover {
  color: var(--text);
}
@media (max-width: 1180px) {
  .identity-npub {
    display: none;
  }
  .identity-btn {
    padding: 0 9px;
  }
}
@media (max-width: 980px) {
  .topbar-inner {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      'brand right'
      'nav nav';
    row-gap: 8px;
  }
  .brand {
    grid-area: brand;
  }
  .topbar-right {
    grid-area: right;
  }
  .nav {
    grid-area: nav;
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: 0;
  }
}
@media (max-width: 640px) {
  .topbar-inner {
    padding-top: 8px;
    padding-bottom: 10px;
  }
  .nav {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
    width: 100%;
  }
  .nav-tab {
    width: 100%;
    height: 38px;
  }
  .topbar-right {
    gap: 2px;
  }
  .topbar .icon-btn,
  .beer-btn,
  .apk-download {
    width: 36px;
    height: 36px;
  }
  .brand-text strong {
    font-size: 13.5px;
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
@media (max-width: 400px) {
  .brand-text {
    display: none;
  }
}
</style>
