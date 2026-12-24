<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  Check,
  CircleCheck,
  CircleX,
  Copy,
  Eye,
  EyeOff,
  Hash,
  Info,
  KeyRound,
  LockKeyhole,
  Save,
  Server,
  Wifi,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { app } from '../lib/app'
import { nostr } from '../lib/nostr'
import { TIMINGS } from '../lib/timings'
import { describeError, toast } from '../lib/ui'
import { iceServersToLines, parseIceServerLines } from '../lib/webrtc'
import { profileService } from '../lib/profileService'

const emit = defineEmits<{ (e: 'close'): void }>()

const locked = computed(() => !!app.activeRoom.value || !!app.activeSession.value)
const npub = computed(() => nostr.npub.value)
const pubkey = computed(() => nostr.pubkey.value)
const relaysCount = computed(() => nostr.relays.value.length)

const showSecret = ref(false)
const nsec = computed(() => {
  // Depend on identityVersion so the value refreshes after a key import.
  void nostr.identityVersion.value
  return nostr.exportNsec()
})

const copied = ref('')
let copyTimer: number | null = null
async function copy(text: string, key: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = key
    if (copyTimer !== null) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      if (copied.value === key) copied.value = ''
    }, 1600)
  } catch {
    toast('Could not copy to clipboard', 'warning')
  }
}

// Public kind-0 profile
const profileName = ref('')
const profileDisplayName = ref('')
const profileAbout = ref('')
const profilePicture = ref('')
const profileNip05 = ref('')
const profileBusy = ref(false)
const profileError = ref('')
const profileSaved = ref(false)
const profileLoadedFor = ref('')
let profileDirty = false
function fillProfile(pubkey: string): void {
  const profile = profileService.get(pubkey)
  if (profile) {
    profileName.value = profile.name
    profileDisplayName.value = profile.displayName
    profileAbout.value = profile.about
    profilePicture.value = profile.picture
    profileNip05.value = profile.nip05
  }
}
watch(pubkey, (pk) => {
  profileLoadedFor.value = ''
  profileService.ensureProfiles([pk])
  fillProfile(pk)
  profileLoadedFor.value = pk
}, { immediate: true })
watch(
  () => profileService.get(pubkey.value),
  (profile) => {
    if (profile && !profileDirty) fillProfile(pubkey.value)
  },
)
onMounted(() => profileService.ensureProfiles([pubkey.value]))
function markProfileDirty(): void {
  profileDirty = true
  profileSaved.value = false
}
async function saveProfile(): Promise<void> {
  if (profileBusy.value) return
  profileError.value = ''
  profileSaved.value = false
  profileBusy.value = true
  try {
    await profileService.publishProfile({
      name: profileName.value,
      displayName: profileDisplayName.value,
      about: profileAbout.value,
      picture: profilePicture.value,
      nip05: profileNip05.value,
    })
    profileDirty = false
    profileSaved.value = true
    toast('Nostr profile published', 'success')
  } catch (err) {
    profileError.value = describeError(err)
  } finally {
    profileBusy.value = false
  }
}

// Identity import
const importInput = ref('')
const importError = ref('')
const importOk = ref(false)
function importKey(): void {
  importError.value = ''
  importOk.value = false
  try {
    nostr.importIdentity(importInput.value)
    importInput.value = ''
    importOk.value = true
    showSecret.value = false
    toast('Identity imported and saved to localStorage', 'success')
  } catch (err) {
    importError.value = describeError(err)
  }
}

// Relays
const relaysText = ref(nostr.relays.value.join('\n'))
const relaysError = ref('')
function saveRelays(): void {
  relaysError.value = ''
  try {
    const list = relaysText.value.split(/[\s,]+/).filter(Boolean)
    nostr.setRelays(list)
    relaysText.value = nostr.relays.value.join('\n')
    toast(`Relays saved (${nostr.relays.value.length})`, 'success', 2500)
  } catch (err) {
    relaysError.value = describeError(err)
  }
}

// Hashtag
const hashtagInput = ref(nostr.hashtag.value)
const hashtagError = ref('')
function saveHashtag(): void {
  hashtagError.value = ''
  try {
    if (!hashtagInput.value.trim()) throw new Error('Enter a hashtag')
    const tag = nostr.setHashtag(hashtagInput.value)
    hashtagInput.value = tag
    toast(`Hashtag saved: #${tag}`, 'success', 2500)
  } catch (err) {
    hashtagError.value = describeError(err)
  }
}

// ICE servers
const iceText = ref(iceServersToLines(nostr.iceServers.value))
const iceError = ref('')
function saveIce(): void {
  iceError.value = ''
  try {
    const servers = parseIceServerLines(iceText.value)
    nostr.setIceServers(servers)
    iceText.value = iceServersToLines(nostr.iceServers.value)
    toast(`ICE servers saved (${nostr.iceServers.value.length})`, 'success', 2500)
  } catch (err) {
    iceError.value = describeError(err)
  }
}
</script>

<template>
  <BaseModal
    title="Settings & identity"
    subtitle="Your Nostr identity, relays, hashtag and ICE servers are stored only in this browser."
    size="lg"
    @close="emit('close')"
  >
    <div v-if="locked" class="banner banner-amber">
      <LockKeyhole :size="16" />
      <span>
        Identity, relays and hashtag are locked while you are the Pub Host or in a Pub. Leave your Pub or session to
        edit them.
      </span>
    </div>

    <!-- Identity -->
    <section class="sec">
      <header class="sec-head">
        <h3><KeyRound :size="15" /> Nostr identity</h3>
        <span class="badge badge-violet">Stored in localStorage</span>
      </header>
      <p class="sec-desc">
        A secp256k1 keypair was generated locally on first launch and is reused automatically. Import an existing nsec
        to keep your identity across devices.
      </p>

      <div class="key-row">
        <div class="key-label">Public key (npub)</div>
        <div class="key-value">
          <code class="mono key-text">{{ npub }}</code>
          <button type="button" class="icon-btn" :aria-label="copied === 'npub' ? 'Copied' : 'Copy npub'" @click="copy(npub, 'npub')">
            <component :is="copied === 'npub' ? Check : Copy" :size="15" />
          </button>
        </div>
        <div class="key-hex mono">{{ pubkey }}</div>
      </div>

      <div class="key-row">
        <div class="key-label">
          Secret key (nsec)
          <button type="button" class="inline-toggle" @click="showSecret = !showSecret">
            <component :is="showSecret ? EyeOff : Eye" :size="13" />
            {{ showSecret ? 'Hide' : 'Reveal' }}
          </button>
        </div>
        <div class="key-value">
          <code class="mono key-text secret">{{
            showSecret ? nsec : 'nsec1••••••••••••••••••••••••••••••••••••••••••••••••••••••'
          }}</code>
          <button
            v-if="showSecret"
            type="button"
            class="icon-btn"
            :aria-label="copied === 'nsec' ? 'Copied' : 'Copy nsec'"
            @click="copy(nsec, 'nsec')"
          >
            <component :is="copied === 'nsec' ? Check : Copy" :size="15" />
          </button>
        </div>
        <div class="key-hint">Anyone with your nsec controls your identity and can delete your posts. Keep it private.</div>
      </div>

      <div class="field import-box">
        <span class="field-label">Import an existing key</span>
        <div class="inline-row">
          <input
            v-model="importInput"
            class="input mono"
            type="password"
            autocomplete="off"
            placeholder="nsec1… or 64-character hex secret key"
            :disabled="locked"
            @keydown.enter="importKey"
          />
          <button type="button" class="btn btn-outline" :disabled="locked || !importInput.trim()" @click="importKey">
            Import
          </button>
        </div>
        <div v-if="importError" class="banner banner-error">
          <CircleX :size="15" /> <span>{{ importError }}</span>
        </div>
        <div v-else-if="importOk" class="banner banner-info">
          <CircleCheck :size="15" /> <span>Key imported. Your npub and feed ownership markers were updated.</span>
        </div>
      </div>
    </section>

    <!-- Public Nostr profile -->
    <section class="sec" data-testid="profile-settings">
      <header class="sec-head">
        <h3><KeyRound :size="15" /> Public profile</h3>
        <span class="badge">Kind 0 metadata</span>
      </header>
      <p class="sec-desc">
        Optional public profile metadata shown as your name and avatar beside posts, audio conversations and donations.
        It is published as a signed kind-0 event to your relays.
      </p>
      <div class="form-grid two">
        <label class="field">
          <span class="field-label">Name</span>
          <input v-model="profileName" class="input" maxlength="60" placeholder="alice" data-testid="profile-name-input" @input="markProfileDirty" />
        </label>
        <label class="field">
          <span class="field-label">Display name</span>
          <input v-model="profileDisplayName" class="input" maxlength="60" placeholder="Alice 🍻" data-testid="profile-display-name-input" @input="markProfileDirty" />
        </label>
        <label class="field">
          <span class="field-label">Picture URL (optional)</span>
          <input v-model="profilePicture" class="input" maxlength="500" placeholder="https://…" data-testid="profile-picture-input" @input="markProfileDirty" />
        </label>
        <label class="field">
          <span class="field-label">NIP-05 identifier (optional)</span>
          <input v-model="profileNip05" class="input" maxlength="120" placeholder="alice@example.com" data-testid="profile-nip05-input" @input="markProfileDirty" />
        </label>
      </div>
      <label class="field">
        <span class="field-label">About (optional)</span>
        <textarea v-model="profileAbout" class="textarea" rows="2" maxlength="400" placeholder="A few words about you" data-testid="profile-about-input" @input="markProfileDirty"></textarea>
      </label>
      <div v-if="profileError" class="banner banner-error"><CircleX :size="15" /><span>{{ profileError }}</span></div>
      <div v-else-if="profileSaved" class="banner banner-info"><CircleCheck :size="15" /><span>Profile published to relays.</span></div>
      <button type="button" class="btn btn-outline" data-testid="profile-save-btn" :disabled="profileBusy" @click="saveProfile">
        <Save :size="14" /> {{ profileBusy ? 'Publishing profile…' : 'Publish profile' }}
      </button>
    </section>

    <!-- Relays & hashtag -->
    <section class="sec">
      <header class="sec-head">
        <h3><Wifi :size="15" /> Relays &amp; hashtag</h3>
        <span class="badge">{{ relaysCount }} relay{{ relaysCount === 1 ? '' : 's' }}</span>
      </header>
      <p class="sec-desc">
        P2P offers, answers, signals and deletions are published to these relays. Everything in the app is filtered with
        your hashtag — change it to run an isolated signaling namespace.
      </p>

      <div class="field">
        <label class="field-label" for="settings-relays">Relay URLs (one per line)</label>
        <textarea
          id="settings-relays"
          v-model="relaysText"
          class="textarea mono"
          rows="4"
          spellcheck="false"
          :disabled="locked"
          placeholder="wss://relay.damus.io"
        ></textarea>
        <div v-if="relaysError" class="banner banner-error"><CircleX :size="15" /> {{ relaysError }}</div>
        <div class="save-row">
          <span class="field-hint">Offer feed re-subscribes on save. Renewals every {{ Math.round(TIMINGS.renewMs / 1000) }}s, offer TTL {{ TIMINGS.offerTtlSec }}s.</span>
          <button type="button" class="btn btn-soft btn-sm" :disabled="locked" @click="saveRelays">
            <Save :size="14" /> Save relays
          </button>
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="settings-hashtag"><Hash :size="13" /> App hashtag</label>
        <div class="inline-row">
          <div class="hashtag-input">
            <span class="hash-prefix">#</span>
            <input
              id="settings-hashtag"
              v-model="hashtagInput"
              class="input mono"
              maxlength="48"
              :disabled="locked"
              placeholder="nostr-webrtc"
              @keydown.enter="saveHashtag"
            />
          </div>
          <button type="button" class="btn btn-soft" :disabled="locked" @click="saveHashtag">
            <Save :size="14" /> Save
          </button>
        </div>
        <div v-if="hashtagError" class="banner banner-error"><CircleX :size="15" /> {{ hashtagError }}</div>
        <span class="field-hint">
          Normalized to lowercase letters, digits, “-” and “_”. All events carry <code class="mini-code">["t", "&lt;hashtag&gt;"]</code>.
        </span>
      </div>
    </section>

    <!-- ICE -->
    <section class="sec">
      <header class="sec-head">
        <h3><Server :size="15" /> ICE servers</h3>
        <span class="badge">STUN / TURN</span>
      </header>
      <p class="sec-desc">
        Used by every new peer connection. Add a TURN server if peers are behind restrictive NATs. Format: one entry per
        line, <code class="mini-code">stun:host:port</code> or <code class="mini-code">turn:host:port|username|credential</code>.
      </p>
      <div class="field">
        <textarea
          v-model="iceText"
          class="textarea mono"
          rows="4"
          spellcheck="false"
          placeholder="stun:stun.l.google.com:19302&#10;turn:turn.example.com:3478|user|pass"
        ></textarea>
        <div v-if="iceError" class="banner banner-error"><CircleX :size="15" /> {{ iceError }}</div>
        <div class="save-row">
          <span class="field-hint">Leave empty to use host candidates only (local networks / testing).</span>
          <button type="button" class="btn btn-soft btn-sm" @click="saveIce"><Save :size="14" /> Save ICE servers</button>
        </div>
      </div>
    </section>

    <div class="banner banner-info" data-testid="settings-docs-banner">
      <Info :size="15" />
      <span>
        Looking for event formats and the JavaScript API? Open the
        <a class="doc-link" href="#/api" @click="emit('close')">API &amp; Protocol</a> page, or read the
        <a class="doc-link" href="#/developers" data-testid="settings-developers-link" @click="emit('close')">Developer Documentation</a>
        for the protocol manual, audio network, recording and MP4 export details. Enjoying Nostr Pub?
        <a class="doc-link" href="#/donate" data-testid="settings-donate-link" @click="emit('close')">Buy me a beer</a>.
      </span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-primary" @click="emit('close')">Done</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.sec {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 15px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.sec-head h3 {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14.5px;
  font-weight: 700;
}
.sec-head h3 svg {
  color: var(--accent-2);
}
.form-grid.two {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.form-grid.two .field:nth-child(3),
.form-grid.two .field:nth-child(4) {
  grid-column: span 1;
}
.sec > .btn {
  align-self: flex-start;
}
@media (max-width: 620px) {
  .form-grid.two {
    grid-template-columns: 1fr;
  }
}
.sec-desc {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--muted);
}
.key-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(23, 18, 15, 0.5);
}
.key-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--faint);
}
.inline-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--accent-2);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
}
.inline-toggle:hover {
  text-decoration: underline;
}
.key-value {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.key-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-soft);
  overflow-wrap: anywhere;
  line-height: 1.5;
}
.key-text.secret {
  color: #f4e2c2;
}
.key-hex {
  font-size: 10.5px;
  color: var(--faint);
  overflow-wrap: anywhere;
}
.key-hint {
  font-size: 11.5px;
  color: var(--faint);
  line-height: 1.45;
}
.import-box {
  margin-top: 2px;
}
.inline-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
.inline-row .input {
  flex: 1;
  min-width: 0;
}
.inline-row .btn {
  flex: none;
  height: auto;
  min-height: 40px;
}
.save-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.hashtag-input {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}
.hash-prefix {
  position: absolute;
  left: 12px;
  color: var(--accent-2);
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 600;
  pointer-events: none;
}
.hashtag-input .input {
  padding-left: 26px;
}
.mini-code {
  font-family: var(--font-mono);
  font-size: 11px;
  color: #f4e2c2;
  background: rgba(212, 164, 95, 0.12);
  padding: 1px 5px;
  border-radius: 5px;
}
.doc-link {
  color: var(--accent-2);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
