<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    stream: MediaStream | null
    mirror?: boolean
  }>(),
  { mirror: false },
)

const el = ref<HTMLVideoElement | null>(null)

function attach(): void {
  const video = el.value
  if (!video) return
  if (video.srcObject !== props.stream) video.srcObject = props.stream
  video.muted = true
  const result = video.play()
  if (result && typeof result.catch === 'function') result.catch(() => undefined)
}

onMounted(attach)
watch(() => props.stream, attach)
</script>

<template>
  <video ref="el" class="local-video-preview" :class="{ mirror }" autoplay playsinline muted></video>
</template>

<style scoped>
.local-video-preview {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  background: #09090b;
}
.local-video-preview.mirror {
  transform: scaleX(-1);
}
</style>
