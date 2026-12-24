<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { LoaderCircle, MonitorUp, Video } from '@lucide/vue'
import LocalVideoPreview from './LocalVideoPreview.vue'
import type { AudioRoomSession, AudioSessionParticipant } from '../lib/audioRoomSession'
import type { VideoFrameSnapshot, VideoKind } from '../lib/videoFrames'

const props = defineProps<{
  session: AudioRoomSession | null
  participants: AudioSessionParticipant[]
  displayName: (pubkey: string, fallback?: string) => string
}>()

const frames = shallowRef<Map<string, VideoFrameSnapshot>>(new Map())
let unsubscribe: (() => void) | null = null

function bindSession(session: AudioRoomSession | null): void {
  unsubscribe?.()
  unsubscribe = null
  const next = new Map<string, VideoFrameSnapshot>()
  if (session) {
    for (const participant of props.participants) {
      for (const kind of ['camera', 'screen'] as VideoKind[]) {
        const snapshot = session.getVideoSnapshot(participant.pubkey, kind)
        if (snapshot) next.set(`${participant.pubkey}:${kind}`, snapshot)
      }
    }
    unsubscribe = session.on('video-frame', (frame) => {
      const updated = new Map(frames.value)
      updated.set(`${frame.streamId}:${frame.kind}`, frame)
      frames.value = updated
    })
  }
  frames.value = next
}

watch(() => props.session, (session) => bindSession(session ?? null), { immediate: true })
onBeforeUnmount(() => unsubscribe?.())

interface StageTile {
  key: string
  pubkey: string
  kind: VideoKind
  self: boolean
  label: string
  stream: MediaStream | null
  frame: VideoFrameSnapshot | null
}

const tiles = computed<StageTile[]>(() => {
  const out: StageTile[] = []
  const session = props.session
  for (const participant of props.participants) {
    const label = props.displayName(participant.pubkey, participant.name)
    if (participant.cameraEnabled) {
      const key = `${participant.pubkey}:camera`
      out.push({
        key,
        pubkey: participant.pubkey,
        kind: 'camera',
        self: participant.self,
        label,
        stream: participant.self ? session?.getLocalVideoPreview('camera') ?? null : null,
        frame:
          participant.self
            ? null
            : frames.value.get(key) ?? session?.getVideoSnapshot(participant.pubkey, 'camera') ?? null,
      })
    }
    if (participant.screenSharing) {
      const key = `${participant.pubkey}:screen`
      out.push({
        key,
        pubkey: participant.pubkey,
        kind: 'screen',
        self: participant.self,
        label,
        stream: participant.self ? session?.getLocalVideoPreview('screen') ?? null : null,
        frame:
          participant.self
            ? null
            : frames.value.get(key) ?? session?.getVideoSnapshot(participant.pubkey, 'screen') ?? null,
      })
    }
  }
  return out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'screen' ? -1 : 1
    return a.label.localeCompare(b.label)
  })
})
</script>

<template>
  <div v-if="tiles.length" class="video-stage" data-testid="conversation-video-stage">
    <article
      v-for="tile in tiles"
      :key="tile.key"
      class="video-tile"
      :class="[`tile-${tile.kind}`, { self: tile.self }]"
      data-testid="conversation-video-tile"
      :data-pubkey="tile.pubkey"
      :data-kind="tile.kind"
      :data-self="tile.self ? 'true' : 'false'"
    >
      <div class="video-surface">
        <LocalVideoPreview
          v-if="tile.self && tile.stream"
          :stream="tile.stream"
          :mirror="tile.kind === 'camera'"
        />
        <img
          v-else-if="tile.frame"
          class="remote-video-frame"
          :class="{ screen: tile.kind === 'screen' }"
          :src="tile.frame.url"
          :alt="`${tile.label} ${tile.kind === 'screen' ? 'shared screen' : 'camera'}`"
        />
        <div v-else class="video-placeholder">
          <LoaderCircle :size="18" class="spin" />
          <span>{{ tile.self ? 'Starting preview…' : 'Waiting for encrypted video…' }}</span>
        </div>
        <span class="tile-badge" :class="tile.kind">
          <component :is="tile.kind === 'screen' ? MonitorUp : Video" :size="11" />
          {{ tile.kind === 'screen' ? 'Screen share' : 'Camera' }}
        </span>
      </div>
      <div class="video-caption">
        <strong>{{ tile.label }}</strong>
        <span v-if="tile.self" class="you-tag">you</span>
        <span v-if="tile.kind === 'screen'" class="muted small">Shared screen</span>
        <span v-else-if="tile.frame" class="muted small">{{ tile.frame.width }}×{{ tile.frame.height }}</span>
      </div>
    </article>
  </div>
</template>

<style scoped>
.video-stage {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px;
}
.video-tile {
  min-width: 0;
  border-radius: 13px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: #120e0b;
  display: flex;
  flex-direction: column;
}
.video-tile.self {
  border-color: rgba(212, 164, 95, 0.38);
}
.video-tile.tile-screen {
  grid-column: 1 / -1;
}
.video-surface {
  position: relative;
  aspect-ratio: 16 / 9;
  background: #120e0b;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.video-tile.tile-camera .video-surface {
  max-height: 260px;
}
.remote-video-frame {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  background: #120e0b;
}
.video-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11.5px;
  padding: 14px;
  text-align: center;
}
.spin {
  animation: spin 1s linear infinite;
  color: var(--amber);
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.tile-badge {
  position: absolute;
  left: 8px;
  top: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 99px;
  border: 1px solid rgba(235, 213, 186, 0.22);
  background: rgba(18, 14, 11, 0.76);
  color: #f4ead9;
  font-size: 10px;
  font-weight: 700;
  backdrop-filter: blur(6px);
}
.tile-badge.screen {
  border-color: rgba(224, 179, 109, 0.5);
  color: #f3d59f;
}
.video-caption {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  min-width: 0;
  border-top: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.video-caption strong {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.you-tag {
  font-size: 9px;
  text-transform: uppercase;
  color: var(--amber);
  border: 1px solid rgba(212, 164, 95, 0.35);
  border-radius: 99px;
  padding: 0 4px;
  flex: none;
}
.muted {
  color: var(--faint);
}
.small {
  font-size: 10.5px;
  margin-left: auto;
  white-space: nowrap;
}
@media (max-width: 520px) {
  .video-stage {
    grid-template-columns: 1fr;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
