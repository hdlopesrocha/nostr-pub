<script setup lang="ts">
import { computed, ref } from 'vue'
import { ExternalLink, Image as ImageIcon, LoaderCircle, Music, Play, X } from '@lucide/vue'
import type { StandardMediaAttachment } from '../lib/socialProtocol'

const props = defineProps<{ attachment: StandardMediaAttachment }>()
const state = ref<'loading' | 'ready' | 'error'>('loading')
const fullscreen = ref(false)
const alt = computed(() => props.attachment.alt || 'Nostr media attachment')
const dimensions = computed(() =>
  props.attachment.width && props.attachment.height
    ? `${props.attachment.width}×${props.attachment.height}`
    : '',
)
</script>

<template>
  <div
    class="std-media"
    :class="`std-media--${attachment.type}`"
    :data-media-url="attachment.url"
    :data-media-kind="attachment.type"
  >
    <div v-if="state === 'error'" class="std-media-state error">
      <ImageIcon v-if="attachment.type === 'image'" :size="16" />
      <Music v-else :size="16" />
      <span>Could not load {{ attachment.type }}.</span>
      <a :href="attachment.url" target="_blank" rel="noopener noreferrer" class="media-link">
        Open original <ExternalLink :size="11" />
      </a>
    </div>
    <template v-else>
      <div v-if="state === 'loading'" class="std-media-state">
        <LoaderCircle :size="16" class="spin" /> Loading {{ attachment.type }}…
      </div>
      <img
        v-if="attachment.type === 'image'"
        :src="attachment.url"
        :alt="alt"
        loading="lazy"
        referrerpolicy="no-referrer"
        class="std-media-image"
        @load="state = 'ready'"
        @error="state = 'error'"
        @click="fullscreen = true"
      />
      <video
        v-else-if="attachment.type === 'video'"
        :src="attachment.url"
        controls
        playsinline
        preload="metadata"
        class="std-media-video"
        @loadeddata="state = 'ready'"
        @error="state = 'error'"
      ></video>
      <div v-else class="std-media-audio">
        <div class="audio-head">
          <Play :size="14" />
          <strong>{{ attachment.alt || attachment.mime || 'Audio attachment' }}</strong>
        </div>
        <audio
          :src="attachment.url"
          controls
          preload="metadata"
          class="std-media-audio-player"
          @loadedmetadata="state = 'ready'"
          @error="state = 'error'"
        ></audio>
      </div>
    </template>
    <div class="std-media-meta">
      <span v-if="dimensions" class="badge">{{ dimensions }}</span>
      <span v-if="attachment.mime" class="badge">{{ attachment.mime }}</span>
      <a :href="attachment.url" target="_blank" rel="noopener noreferrer" class="media-link">
        <ExternalLink :size="11" /> Open
      </a>
    </div>

    <div v-if="fullscreen" class="media-fullscreen" role="dialog" aria-modal="true" :aria-label="alt" @click="fullscreen = false">
      <button type="button" class="media-close" aria-label="Close image" @click.stop="fullscreen = false">
        <X :size="20" />
      </button>
      <img :src="attachment.url" :alt="alt" @click.stop />
    </div>
  </div>
</template>

<style scoped>
.std-media {
  border-radius: 12px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.std-media-state {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--muted);
}
.std-media-state.error {
  color: #fca5a5;
  flex-wrap: wrap;
}
.std-media-image,
.std-media-video {
  display: block;
  width: 100%;
  max-height: 460px;
  object-fit: contain;
  background: rgba(0, 0, 0, 0.25);
  cursor: zoom-in;
}
.std-media-video {
  cursor: default;
}
.std-media-audio {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
}
.audio-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
}
.std-media-audio-player {
  width: 100%;
  height: 36px;
}
.std-media-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-top: 1px solid var(--border);
  flex-wrap: wrap;
}
.media-link {
  font-size: 11px;
  color: var(--accent-2);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  text-decoration: none;
}
.badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 99px;
  border: 1px solid var(--border);
  color: var(--muted);
}
.media-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.media-fullscreen img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 8px;
}
.media-close {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(0, 0, 0, 0.65);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
