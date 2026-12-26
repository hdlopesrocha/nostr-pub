<script setup lang="ts">
import { computed, ref } from 'vue'
import { profileService } from '../lib/profileService'
import { shortNpub } from '../lib/protocol'
import { profileHref } from '../lib/profileNavigation'

const props = withDefaults(
  defineProps<{
    pubkey: string
    name?: string
    size?: 'sm' | 'md' | 'lg'
    alt?: string
    link?: boolean
  }>(),
  { name: '', size: 'md', alt: '', link: true },
)

profileService.ensureProfiles([props.pubkey])

const profile = computed(() => profileService.get(props.pubkey))
const imageFailed = ref(false)
const linkable = computed(() => props.link !== false && /^[0-9a-f]{64}$/i.test(props.pubkey))
const label = computed(() => props.name || profile.value?.displayName || profile.value?.name || shortNpub(props.pubkey, 10, 4))
const initials = computed(() => {
  const source = label.value.trim()
  if (!source) return '??'
  const words = source.split(/\s+/).filter(Boolean)
  if (words.length >= 2) return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase()
  return source.slice(0, 2).toUpperCase()
})
const hue = computed(() => {
  let sum = 0
  for (let i = 0; i < props.pubkey.length; i++) sum = (sum * 31 + props.pubkey.charCodeAt(i)) % 360
  return sum
})
</script>

<template>
  <component
    :is="linkable ? 'a' : 'span'"
    class="profile-avatar"
    :class="`profile-avatar--${size}`"
    :href="linkable ? profileHref(pubkey) : undefined"
    :title="label"
    :aria-label="alt || label"
    :style="profile?.picture && !imageFailed ? undefined : { '--avatar-hue': hue }"
    v-bind="linkable ? { 'data-profile-avatar-link': 'true' } : {}"
    @click.stop
  >
    <img v-if="profile?.picture && !imageFailed" :src="profile.picture" :alt="alt || label" loading="lazy" @error="imageFailed = true" />
    <span v-else>{{ initials }}</span>
  </component>
</template>

<style scoped>
.profile-avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: hsl(var(--avatar-hue, 32) 32% 29%);
  color: #f4f4f5;
  border: 1px solid rgba(255,255,255, 0.18);
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.02em;
  user-select: none;
  text-decoration: none;
}
.profile-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.profile-avatar--sm {
  width: 28px;
  height: 28px;
  font-size: 10px;
}
.profile-avatar--lg {
  width: 52px;
  height: 52px;
  font-size: 16px;
}
</style>
