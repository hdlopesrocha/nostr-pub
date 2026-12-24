<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { Image, LoaderCircle, Music } from '@lucide/vue'
import { socialService } from '../lib/socialService'
import type { SocialMediaRef, SocialPostRecord } from '../lib/socialProtocol'

const props = defineProps<{
  post: SocialPostRecord
  media: SocialMediaRef
}>()

const key = computed(() => socialService.mediaKeyFor(props.post, props.media))
const src = computed(() => socialService.mediaCache[key.value] ?? null)
const loading = computed(() => !!socialService.mediaLoading[key.value])
const error = computed(() => socialService.mediaErrors[key.value] ?? '')

async function load(): Promise<void> {
  if (!src.value) {
    try {
      await socialService.fetchMedia(props.post, props.media)
    } catch {
      /* error surfaced reactively */
    }
  }
}

onMounted(() => {
  void load()
})
watch(() => props.media.id, () => {
  void load()
})
</script>

<template>
  <div class="social-media" :data-media-id="media.id" :data-media-type="media.type">
    <div v-if="loading && !src" class="sm-loading">
      <LoaderCircle :size="16" class="spin" /> Loading {{ media.type }} {{ media.name }}…
    </div>
    <div v-else-if="error && !src" class="sm-error">{{ error }}</div>
    <template v-else-if="src">
      <img
        v-if="media.type === 'image'"
        class="sm-image"
        :src="src"
        :alt="media.alt || media.name"
        loading="lazy"
      />
      <div v-else class="sm-audio">
        <div class="sm-audio-head">
          <Music :size="15" />
          <strong>{{ post.payload.music?.title || media.name }}</strong>
          <span v-if="post.payload.music?.artist" class="muted">· {{ post.payload.music.artist }}</span>
        </div>
        <audio class="sm-audio-player" :src="src" controls preload="metadata"></audio>
      </div>
    </template>
    <div v-else class="sm-loading">
      <Image v-if="media.type === 'image'" :size="16" />
      <Music v-else :size="16" />
      Loading media…
    </div>
  </div>
</template>

<style scoped>
.social-media { border-radius: 12px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.025); }
.sm-image { display: block; width: 100%; max-height: 420px; object-fit: contain; background: rgba(0,0,0,0.25); }
.sm-loading, .sm-error { display: flex; align-items: center; gap: 7px; padding: 10px 12px; font-size: 12px; color: var(--muted); }
.sm-error { color: #fca5a5; }
.sm-audio { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; }
.sm-audio-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12.5px; }
.sm-audio-head svg { color: #f4f4f5; }
.sm-audio-player { width: 100%; height: 36px; }
.muted { color: var(--faint); }
</style>
