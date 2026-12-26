<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowLeft, Heart, UserRound } from '@lucide/vue'
import PublicProfileContent from './PublicProfileContent.vue'
import { nostr } from '../lib/nostr'
import { profileHref, parseProfileLocation, type ProfileLocation } from '../lib/profileNavigation'
import { shortNpub } from '../lib/protocol'

const state = ref<ProfileLocation>(parseProfileLocation())
const me = computed(() => nostr.pubkey.value?.toLowerCase() ?? '')

function syncLocation(): void {
  state.value = parseProfileLocation()
}

const invalid = computed(() => !!state.value.rawParam && !state.value.pubkey)
const pubkey = computed(() => state.value.pubkey || me.value)

watch(
  () => pubkey.value,
  (value) => {
    if (value) window.scrollTo({ top: 0, behavior: 'auto' })
  },
)

onMounted(() => {
  syncLocation()
  window.addEventListener('hashchange', syncLocation)
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', syncLocation)
})
</script>

<template>
  <div class="profile-view" data-testid="profile-view">
    <section class="container profile-page">
      <div class="profile-top">
        <a class="btn btn-ghost btn-sm" href="#/social" data-testid="profile-back-social-btn"><ArrowLeft :size="14" /> Social</a>
        <a class="btn btn-ghost btn-sm" href="#/dating"><Heart :size="14" /> Dating</a>
        <span class="muted small profile-route-hint">Public profile · <code>#/profile/{npub}</code></span>
      </div>
      <div v-if="invalid" class="panel profile-invalid" data-testid="profile-invalid">
        <UserRound :size="26" />
        <strong>Invalid profile identifier</strong>
        <p class="muted small">The profile URL must contain an npub or 64-character hexadecimal public key.</p>
        <div class="invalid-actions">
          <a v-if="me" class="btn btn-primary btn-sm" :href="profileHref(me)">Open my profile</a>
          <a class="btn btn-outline btn-sm" href="#/social">Back to Social</a>
        </div>
      </div>
      <div v-else-if="!pubkey" class="panel profile-invalid" data-testid="profile-empty">
        <UserRound :size="26" />
        <strong>No profile selected</strong>
        <p class="muted small">Open a profile from any post, message, notification or Dating card, or visit <code>#/profile/&lt;npub&gt;</code>.</p>
        <a class="btn btn-outline btn-sm" href="#/social">Find people in Social</a>
      </div>
      <PublicProfileContent v-else :pubkey="pubkey" :initial-tab="state.tab || undefined" />
      <p v-if="pubkey && !invalid" class="muted small profile-footer-id">
        Profile URL: <code>#/profile/{{ shortNpub(pubkey, 18, 6) }}</code> · public Nostr metadata (kind 0) and signed social/Dating content only.
      </p>
    </section>
  </div>
</template>

<style scoped>
.profile-view { padding-bottom: 70px; }
.profile-page { padding-top: 22px; display: flex; flex-direction: column; gap: 12px; }
.profile-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.profile-route-hint { margin-left: auto; }
.profile-invalid { padding: 30px 16px; display: flex; flex-direction: column; align-items: center; gap: 7px; text-align: center; color: var(--faint); }
.profile-invalid strong { color: var(--text); }
.invalid-actions { display: flex; gap: 7px; flex-wrap: wrap; justify-content: center; }
.profile-footer-id { overflow-wrap: anywhere; }
@media (max-width: 560px) {
  .profile-route-hint { margin-left: 0; width: 100%; }
}
</style>
