<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { Briefcase, Heart, Languages, MapPin, Sparkles, UserRound } from '@lucide/vue'
import { datingService } from '../lib/datingService'
import type { DatingDiscoverableCard, DatingPhotoEntry } from '../lib/datingProtocol'

const props = defineProps<{
  card: DatingDiscoverableCard
  ownerPubkey: string
}>()

const photos = computed(() =>
  [...props.card.photos]
    .sort((a, b) => a.order - b.order)
    .map((photo, index) => ({ photo, index })),
)
const activePhotoId = computed(() => props.card.photos.find((p) => p.main)?.id ?? photos.value[0]?.photo.id ?? '')
const thumbs = reactive<Record<string, string>>({})
const previews = reactive<Record<string, string>>({})
const loading = reactive<Record<string, boolean>>({})
const failed = reactive<Record<string, boolean>>({})

function photoKey(photo: DatingPhotoEntry): string {
  return `${props.ownerPubkey}:${photo.id}`
}

function ensureThumb(photo: DatingPhotoEntry): void {
  const key = photoKey(photo)
  if (thumbs[key] || loading[key] || failed[key]) return
  loading[key] = true
  void datingService
    .getPhotoForViewer(props.ownerPubkey, photo, 'thumb')
    .then((url) => {
      thumbs[key] = url
    })
    .catch(() => {
      failed[key] = true
    })
    .finally(() => {
      loading[key] = false
    })
}

function ensurePreview(photo: DatingPhotoEntry): void {
  const key = photoKey(photo)
  if (previews[key] || loading[`p:${key}`] || failed[`p:${key}`]) return
  loading[`p:${key}`] = true
  void datingService
    .getPhotoForViewer(props.ownerPubkey, photo, 'preview')
    .then((url) => {
      previews[key] = url
    })
    .catch(() => {
      failed[`p:${key}`] = true
    })
    .finally(() => {
      loading[`p:${key}`] = false
    })
}

const mainPreview = computed(() => {
  const photo = photos.value.find((item) => item.photo.id === activePhotoId.value)?.photo
  return photo ? previews[photoKey(photo)] ?? thumbs[photoKey(photo)] ?? '' : ''
})

watch(
  () => [props.ownerPubkey, props.card.updatedAt, photos.value.map((p) => p.photo.id).join('|')].join(','),
  () => {
    for (const { photo } of photos.value) {
      ensureThumb(photo)
      ensurePreview(photo)
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="dating-card-public" data-testid="profile-dating-card">
    <div class="dating-public-photos" v-if="photos.length">
      <div class="dating-public-main-photo">
        <img v-if="mainPreview" :src="mainPreview" :alt="`${card.displayName} Dating photo`" />
        <span v-else class="dating-photo-placeholder"><UserRound :size="34" /></span>
      </div>
      <div v-if="photos.length > 1" class="dating-public-thumbs">
        <span v-for="{ photo } in photos" :key="photo.id" class="dating-public-thumb" :title="photo.caption || 'Dating photo'">
          <img v-if="thumbs[photoKey(photo)]" :src="thumbs[photoKey(photo)]" :alt="photo.caption || 'Dating photo thumb'" />
          <span v-else class="dating-thumb-placeholder"><UserRound :size="14" /></span>
        </span>
      </div>
    </div>
    <div class="dating-public-info">
      <div class="dating-public-title">
        <h3>{{ card.displayName }}<span v-if="card.age" class="muted">, {{ card.age }}</span></h3>
        <span class="badge badge-violet"><Heart :size="11" /> Dating profile</span>
      </div>
      <p v-if="card.bio" class="dating-public-bio" data-testid="profile-dating-bio">{{ card.bio }}</p>
      <div class="dating-public-meta">
        <span v-if="card.locationLabel || card.location" class="meta-pill">
          <MapPin :size="12" /> {{ card.locationLabel || 'Approximate location shared' }}
        </span>
        <span v-if="card.occupation" class="meta-pill"><Briefcase :size="12" /> {{ card.occupation }}</span>
        <span v-if="card.languages?.length" class="meta-pill"><Languages :size="12" /> {{ card.languages.join(', ') }}</span>
      </div>
      <div v-if="card.interests?.length" class="dating-public-tags">
        <span class="field-label"><Sparkles :size="11" /> Interests</span>
        <span v-for="tag in card.interests" :key="`i-${tag}`" class="badge">{{ tag }}</span>
      </div>
      <div v-if="card.hobbies?.length" class="dating-public-tags">
        <span class="field-label">Hobbies</span>
        <span v-for="tag in card.hobbies" :key="`h-${tag}`" class="badge">{{ tag }}</span>
      </div>
      <div v-if="card.lifestyle?.length" class="dating-public-tags">
        <span class="field-label">Lifestyle</span>
        <span v-for="tag in card.lifestyle" :key="`l-${tag}`" class="badge">{{ tag }}</span>
      </div>
      <p v-if="card.personalInfo" class="dating-public-bio small">{{ card.personalInfo }}</p>
    </div>
  </div>
</template>

<style scoped>
.dating-card-public { display: grid; grid-template-columns: minmax(0, 170px) minmax(0, 1fr); gap: 14px; align-items: start; }
.dating-public-photos { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dating-public-main-photo { width: 100%; aspect-ratio: 4 / 5; border-radius: 14px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.04); display: flex; align-items: center; justify-content: center; }
.dating-public-main-photo img { width: 100%; height: 100%; object-fit: cover; display: block; }
.dating-photo-placeholder, .dating-thumb-placeholder { color: var(--faint); display: inline-flex; align-items: center; justify-content: center; }
.dating-public-thumbs { display: flex; gap: 5px; flex-wrap: wrap; }
.dating-public-thumb { width: 34px; height: 34px; border-radius: 8px; overflow: hidden; border: 1px solid var(--border); background: rgba(255,255,255,0.04); display: inline-flex; align-items: center; justify-content: center; }
.dating-public-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.dating-public-info { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dating-public-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dating-public-title h3 { font-size: 17px; }
.dating-public-bio { white-space: pre-wrap; color: var(--text-soft); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.dating-public-bio.small { font-size: 12px; color: var(--muted); }
.dating-public-meta { display: flex; gap: 6px; flex-wrap: wrap; }
.meta-pill { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--text-soft); padding: 3px 8px; border-radius: 99px; border: 1px solid var(--border); background: rgba(255,255,255,0.03); }
.dating-public-tags { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.dating-public-tags .field-label { display: inline-flex; align-items: center; gap: 4px; margin-right: 2px; }
@media (max-width: 560px) {
  .dating-card-public { grid-template-columns: 1fr; }
  .dating-public-main-photo { max-width: 190px; }
}
</style>
