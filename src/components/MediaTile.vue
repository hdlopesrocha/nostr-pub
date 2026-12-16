<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { MicOff, Volume2, VideoOff } from '@lucide/vue'
import type { MediaTile } from '../lib/types'

const props = defineProps<{ tile: MediaTile }>()

const mediaEl = ref<HTMLVideoElement | HTMLAudioElement | null>(null)

function attach(): void {
  const el = mediaEl.value
  if (!el) return
  if (el.srcObject !== props.tile.stream) {
    el.srcObject = props.tile.stream
  }
  el.muted = props.tile.local
  const playResult = el.play()
  if (playResult && typeof playResult.catch === 'function') playResult.catch(() => undefined)
}

onMounted(() => {
  void nextTick(attach)
})

watch(
  () => props.tile.stream,
  () => {
    void nextTick(attach)
  },
)

watch(
  () => props.tile.local,
  () => {
    if (mediaEl.value) mediaEl.value.muted = props.tile.local
  },
)
</script>

<template>
  <div
    class="tile"
    :class="{
      'tile--audio': tile.kind === 'audio',
      'tile--local': tile.local,
      'tile--muted': tile.trackMuted,
    }"
  >
    <template v-if="tile.kind === 'video'">
      <video ref="mediaEl" class="tile-media" autoplay playsinline :muted="tile.local"></video>
      <div v-if="tile.trackMuted && !tile.local" class="tile-overlay">
        <span class="tile-overlay-icon"><VideoOff :size="22" /></span>
        <span class="tile-overlay-text">No video</span>
      </div>
      <div class="tile-caption">
        <span class="tile-live-dot" :class="{ off: tile.trackMuted }"></span>
        <span class="tile-label truncate">{{ tile.label }}</span>
      </div>
    </template>

    <template v-else>
      <audio ref="mediaEl" class="tile-audio-el" autoplay></audio>
      <div class="audio-body">
        <span class="audio-icon" :class="{ muted: tile.trackMuted }">
          <Volume2 v-if="!tile.trackMuted" :size="20" />
          <MicOff v-else :size="20" />
        </span>
        <div class="audio-meta">
          <span class="tile-label truncate">{{ tile.label }}</span>
          <span class="audio-sub">{{ tile.trackMuted ? 'Microphone muted' : 'Live audio' }}</span>
        </div>
        <span v-if="!tile.trackMuted" class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tile {
  position: relative;
  aspect-ratio: 16 / 9;
  min-height: 150px;
  border-radius: 16px;
  overflow: hidden;
  background:
    radial-gradient(120% 120% at 10% 0%, rgba(139, 124, 255, 0.16), transparent 55%),
    radial-gradient(120% 120% at 100% 100%, rgba(34, 211, 238, 0.1), transparent 55%),
    #0a101d;
  border: 1px solid var(--border);
  box-shadow: 0 12px 32px rgba(2, 6, 16, 0.35);
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}
.tile:hover {
  border-color: rgba(148, 163, 184, 0.3);
}
.tile--local {
  border-color: rgba(139, 124, 255, 0.28);
}
.tile-media {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #050810;
  display: block;
}
.tile-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(5, 8, 16, 0.72);
  backdrop-filter: blur(3px);
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 600;
}
.tile-overlay-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid var(--border);
}
.tile-caption {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 10px;
  width: fit-content;
  max-width: calc(100% - 20px);
  border-radius: 9px;
  background: rgba(5, 9, 18, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.16);
  backdrop-filter: blur(8px);
  font-size: 12px;
  font-weight: 600;
  color: #e2e8f7;
}
.tile-live-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16);
}
.tile-live-dot.off {
  background: var(--faint);
  box-shadow: none;
}
.tile-label {
  min-width: 0;
}
.tile-audio-el {
  display: none;
}
.audio-body {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px;
  background:
    radial-gradient(90% 140% at 0% 50%, rgba(139, 124, 255, 0.22), transparent 60%),
    linear-gradient(135deg, rgba(15, 23, 42, 0.9), rgba(8, 13, 25, 0.95));
}
.audio-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: rgba(139, 124, 255, 0.18);
  border: 1px solid rgba(139, 124, 255, 0.36);
  color: #ddd7ff;
}
.audio-icon.muted {
  background: rgba(148, 163, 184, 0.1);
  border-color: var(--border);
  color: var(--muted);
}
.audio-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.audio-sub {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}
.eq {
  flex: none;
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 18px;
}
.eq i {
  width: 3px;
  border-radius: 3px;
  background: var(--accent-2);
  animation: eq 0.9s ease-in-out infinite;
}
.eq i:nth-child(1) {
  height: 8px;
  animation-delay: -0.2s;
}
.eq i:nth-child(2) {
  height: 16px;
  animation-delay: -0.5s;
}
.eq i:nth-child(3) {
  height: 11px;
  animation-delay: -0.1s;
}
@keyframes eq {
  0%,
  100% {
    transform: scaleY(0.45);
  }
  50% {
    transform: scaleY(1);
  }
}
</style>
