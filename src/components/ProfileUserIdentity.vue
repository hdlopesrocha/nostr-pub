<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ShieldCheck } from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { profileService } from '../lib/profileService'
import { nip05Service } from '../lib/nip05Service'
import { contactNpub, normalizePubkeyInput } from '../lib/messengerProtocol'
import { shortNpub } from '../lib/protocol'

const props = withDefaults(
  defineProps<{
    pubkey: string
    petname?: string
    /** Optional caller-provided verification state (e.g. search results); undefined triggers lazy verification. */
    verifiedNip05?: boolean
  }>(),
  { petname: '', verifiedNip05: undefined },
)

const target = computed(() => normalizePubkeyInput(props.pubkey) ?? props.pubkey.toLowerCase())
const profile = computed(() => profileService.get(target.value))
const npub = computed(() => {
  try {
    return contactNpub(target.value)
  } catch {
    return ''
  }
})
const displayName = computed(
  () =>
    profile.value?.displayName ||
    profile.value?.name ||
    props.petname ||
    (npub.value ? shortNpub(npub.value, 14, 5) : target.value.slice(0, 14)),
)
const username = computed(() => (profile.value?.name && profile.value.name !== displayName.value ? profile.value.name : ''))
const nip05Id = computed(() => profile.value?.nip05 ?? '')
const nip05State = ref<'idle' | 'checking' | 'verified' | 'unverified'>('idle')

watch(
  target,
  (pk) => {
    if (/^[0-9a-f]{64}$/i.test(pk)) profileService.ensureProfiles([pk])
  },
  { immediate: true },
)

watch(
  [nip05Id, target, () => props.verifiedNip05],
  ([id, pk, supplied], _old, onCleanup) => {
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    if (supplied === true) {
      nip05State.value = 'verified'
      return
    }
    if (supplied === false) {
      nip05State.value = 'unverified'
      return
    }
    nip05State.value = 'idle'
    if (!id || !/^[0-9a-f]{64}$/i.test(pk)) return
    const cached = nip05Service.peek(id, pk)
    if (cached) {
      nip05State.value = cached.status === 'verified' ? 'verified' : 'unverified'
      return
    }
    nip05State.value = 'checking'
    void nip05Service
      .verify(id, pk)
      .then((res) => {
        if (!cancelled) nip05State.value = res.status === 'verified' ? 'verified' : 'unverified'
      })
      .catch(() => {
        if (!cancelled) nip05State.value = 'unverified'
      })
  },
  { immediate: true },
)

const nip05Verified = computed(() => nip05State.value === 'verified')
</script>

<template>
  <span class="profile-user-identity" data-testid="profile-user-identity">
    <ProfileAvatar :pubkey="target" :name="displayName" size="sm" :link="false" />
    <span class="pui-copy">
      <span class="pui-name-row">
        <strong class="pui-name">{{ displayName }}</strong>
        <span v-if="username" class="muted pui-username">@{{ username }}</span>
      </span>
      <span class="pui-meta-row">
        <small v-if="npub" class="mono pui-npub" :title="npub">{{ shortNpub(npub, 16, 6) }}</small>
        <small v-if="nip05Verified && nip05Id" class="badge badge-green pui-nip05" data-testid="profile-row-nip05-verified">
          <ShieldCheck :size="10" /> {{ nip05Id }}
        </small>
        <small v-else-if="nip05Id && nip05State === 'checking'" class="muted pui-nip05">Checking NIP-05…</small>
      </span>
    </span>
  </span>
</template>

<style scoped>
.profile-user-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.pui-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.pui-name-row {
  display: flex;
  align-items: baseline;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}
.pui-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.pui-username {
  font-size: 11px;
  overflow-wrap: anywhere;
}
.pui-meta-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}
.pui-meta-row small {
  color: var(--muted);
  font-size: 10.5px;
}
.pui-nip05 {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
