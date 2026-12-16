<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Antenna, BookOpen, Settings } from '@lucide/vue'
import ApiDocsView from './components/ApiDocsView.vue'
import CreateRoomModal from './components/CreateRoomModal.vue'
import GuestSessionView from './components/GuestSessionView.vue'
import HostRoomView from './components/HostRoomView.vue'
import JoinModal from './components/JoinModal.vue'
import OffersView from './components/OffersView.vue'
import SettingsModal from './components/SettingsModal.vue'
import Toasts from './components/Toasts.vue'
import { app } from './lib/app'
import { nostr } from './lib/nostr'
import { shortNpub } from './lib/protocol'
import type { OfferSummary, RoomGroup } from './lib/types'

app.init()

const route = ref<'offers' | 'api'>(location.hash.startsWith('#/api') ? 'api' : 'offers')
function onHashChange(): void {
  route.value = location.hash.startsWith('#/api') ? 'api' : 'offers'
}
onMounted(() => window.addEventListener('hashchange', onHashChange))
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange))

const activeRoom = app.activeRoom
const activeSession = app.activeSession

const offers = computed<OfferSummary[]>(() => app.feed.offers.value)
const feedLoading = computed(() => app.feed.loading.value)
const hashtag = computed(() => nostr.hashtag.value)
const relayCount = computed(() => nostr.relays.value.length)
const npubShort = computed(() => shortNpub(nostr.npub.value, 10, 5))

const showCreate = ref(false)
const showSettings = ref(false)
const joinTarget = ref<RoomGroup | null>(null)

const showLivePill = computed(() => route.value === 'api' && (!!activeRoom.value || !!activeSession.value))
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
        <a class="brand" href="#/" aria-label="Nostr WebRTC home">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
              <rect x="3" y="8" width="15" height="16" rx="4.5" stroke="currentColor" stroke-width="2.4" />
              <path d="M20 13.2 29 8.5v15L20 18.8v-5.6Z" fill="currentColor" />
              <circle cx="10.5" cy="16" r="3" fill="currentColor" />
            </svg>
          </span>
          <span class="brand-text">
            <strong>Nostr WebRTC</strong>
            <small>serverless rooms · no signaling server</small>
          </span>
        </a>

        <nav class="nav" aria-label="Primary">
          <a class="nav-tab" :class="{ active: route === 'offers' }" href="#/">
            <Antenna :size="15" /> Offers
          </a>
          <a class="nav-tab" :class="{ active: route === 'api' }" href="#/api">
            <BookOpen :size="15" /> API &amp; Protocol
          </a>
        </nav>

        <div class="topbar-right">
          <a v-if="showLivePill" class="live-pill" href="#/" :title="`Return to your ${activeRoom ? 'room' : 'session'}`">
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
      <ApiDocsView v-if="route === 'api'" />
      <HostRoomView v-else-if="activeRoom" :room="activeRoom" />
      <GuestSessionView v-else-if="activeSession" :session="activeSession" />
      <OffersView
        v-else
        :offers="offers"
        :loading="feedLoading"
        :hashtag="hashtag"
        :relay-count="relayCount"
        @create="showCreate = true"
        @join="openJoin"
        @refresh="refreshFeed"
      />
    </main>

    <footer class="site-foot">
      <div class="container site-foot-inner">
        <span class="foot-left">
          <span class="foot-mark">nostr-webrtc/1</span>
          <span class="foot-sep">·</span>
          <span>kind 30069 offers / 1069 answers / 20069 signals / 5 deletions</span>
        </span>
        <span class="foot-right">
          <a href="#/">Offers</a>
          <a href="#/api">API &amp; Protocol</a>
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
  gap: 18px;
  height: 64px;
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
  margin-left: 14px;
  padding: 4px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.045);
}
.nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  padding: 0 12px;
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
