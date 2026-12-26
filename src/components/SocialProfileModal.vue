<script setup lang="ts">
import { computed } from 'vue'
import BaseModal from './BaseModal.vue'
import PublicProfileContent from './PublicProfileContent.vue'
import { profileService } from '../lib/profileService'
import { nip19 } from 'nostr-tools'

const props = defineProps<{ pubkey: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const target = computed(() => props.pubkey.toLowerCase())
const profile = computed(() => profileService.get(target.value))
</script>

<template>
  <BaseModal
    :title="profile?.displayName || profile?.name || 'Nostr profile'"
    :subtitle="`${nip19.npubEncode(target)}`"
    size="xl"
    @close="emit('close')"
  >
    <PublicProfileContent :pubkey="target" />
    <template #footer>
      <button type="button" class="btn btn-outline" @click="emit('close')">Close</button>
    </template>
  </BaseModal>
</template>
