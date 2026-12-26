<script setup lang="ts">
import { computed } from 'vue'
import { normalizePubkeyInput } from '../lib/messengerProtocol'
import { profileHref } from '../lib/profileNavigation'

const props = defineProps<{ text: string }>()

interface Segment {
  type: 'text' | 'link'
  value: string
  href?: string
}

const segments = computed<Segment[]>(() => {
  const text = props.text ?? ''
  const out: Segment[] = []
  const re = /(?:nostr:)?(npub1[0-9a-z]+)/gi
  let last = 0
  for (const match of text.matchAll(re)) {
    const index = match.index ?? 0
    const raw = match[0]
    const npub = match[1] ?? ''
    const pubkey = normalizePubkeyInput(npub)
    if (!pubkey) continue
    if (index > last) out.push({ type: 'text', value: text.slice(last, index) })
    out.push({ type: 'link', value: raw, href: profileHref(pubkey) })
    last = index + raw.length
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) })
  return out.length ? out : [{ type: 'text', value: text }]
})
</script>

<template>
  <template v-for="(segment, idx) in segments" :key="idx">
    <a v-if="segment.type === 'link'" class="nostr-mention-link" :href="segment.href" data-testid="nostr-mention-link" @click.stop>{{ segment.value }}</a>
    <template v-else>{{ segment.value }}</template>
  </template>
</template>

<style scoped>
.nostr-mention-link { color: var(--accent-2); text-decoration: underline; overflow-wrap: anywhere; }
</style>
