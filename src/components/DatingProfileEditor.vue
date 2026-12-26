<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Heart,
  Image,
  Info,
  LoaderCircle,
  LockKeyhole,
  MapPin,
  Save,
  Trash2,
  TriangleExclamationPoint,
  Upload,
  UserCheck,
} from '@lucide/vue'
import { datingService } from '../lib/datingService'
import {
  DATING_FIELD_VISIBILITIES,
  DATING_LIFESTYLE_SUGGESTIONS,
  DATING_LIMITS,
  DATING_VISIBILITIES,
  DATING_VISIBILITY_LABELS,
  DATING_PHOTO_VISIBILITIES,
  DATING_PHOTO_VISIBILITY_LABELS,
  type DatingApproxLocation,
  type DatingFieldKey,
  type DatingPhotoVisibility,
  type DatingVisibility,
} from '../lib/datingProtocol'
import type { DatingAgeCredential } from '../lib/datingZk'
import { describeError, toast } from '../lib/ui'

const emit = defineEmits<{ (e: 'saved'): void }>()

const FIELD_LABELS: Record<DatingFieldKey, string> = {
  age: 'Age',
  location: 'Approximate location',
  bio: 'Bio',
  interests: 'Interests',
  hobbies: 'Hobbies',
  lifestyle: 'Lifestyle',
  occupation: 'Occupation',
  personalInfo: 'Personal details',
}

const profile = computed(() => datingService.profile.value)
const trustedIssuerCount = computed(() => datingService.trustedAgeIssuers.value.length)
const busy = ref(false)
const error = ref('')
const loadingLocation = ref(false)
const deleteArmed = ref(false)
const photoBusy = ref(false)
const photoError = ref('')
const addVisibility = ref<DatingPhotoVisibility>('matches')
const uploading = ref(false)
const photoThumbs = reactive<Record<string, string>>({})
const thumbLoading = reactive<Record<string, boolean>>({})

const form = reactive({
  displayName: '',
  dateOfBirth: '',
  bio: '',
  locationLabel: '',
  approxLocation: null as DatingApproxLocation | null,
  languages: '',
  interests: '',
  hobbies: '',
  lifestyle: '',
  occupation: '',
  personalInfo: '',
  visibility: 'discoverable' as DatingVisibility,
  fieldVisibility: { ...{
    age: true,
    location: true,
    bio: true,
    interests: true,
    hobbies: true,
    lifestyle: true,
    occupation: true,
    personalInfo: false,
  } } as Record<DatingFieldKey, boolean>,
  ageCredentialText: '',
})

function splitList(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function joinList(list: string[] | undefined): string {
  return (list ?? []).join(', ')
}

function loadForm(): void {
  const p = profile.value
  if (!p) {
    form.displayName = ''
    form.dateOfBirth = ''
    form.bio = ''
    form.locationLabel = ''
    form.approxLocation = null
    form.languages = ''
    form.interests = ''
    form.hobbies = ''
    form.lifestyle = ''
    form.occupation = ''
    form.personalInfo = ''
    form.visibility = 'discoverable'
    form.fieldVisibility = {
      age: true,
      location: true,
      bio: true,
      interests: true,
      hobbies: true,
      lifestyle: true,
      occupation: true,
      personalInfo: false,
    }
    form.ageCredentialText = ''
    return
  }
  form.displayName = p.displayName
  form.dateOfBirth = p.dateOfBirth
  form.bio = p.bio
  form.locationLabel = p.locationLabel
  form.approxLocation = p.approxLocation ? { ...p.approxLocation } : null
  form.languages = joinList(p.languages)
  form.interests = joinList(p.interests)
  form.hobbies = joinList(p.hobbies)
  form.lifestyle = joinList(p.lifestyle)
  form.occupation = p.occupation
  form.personalInfo = p.personalInfo
  form.visibility = p.visibility
  form.fieldVisibility = { ...p.fieldVisibility }
  form.ageCredentialText = p.ageCredential ? JSON.stringify(p.ageCredential, null, 2) : ''
}

async function loadPhotoThumb(photoId: string): Promise<void> {
  const p = profile.value
  const photo = p?.photos.find((x) => x.id === photoId)
  if (!photo || photoThumbs[photoId] || thumbLoading[photoId]) return
  thumbLoading[photoId] = true
  try {
    photoThumbs[photoId] = await datingService.getPhotoDataUrl(photo, 'thumb')
  } catch {
    /* thumbnail unavailable */
  } finally {
    thumbLoading[photoId] = false
  }
}

function refreshThumbs(): void {
  for (const photo of profile.value?.photos ?? []) {
    void loadPhotoThumb(photo.id)
  }
}

watch(
  () => profile.value?.profileId,
  () => {
    loadForm()
    refreshThumbs()
  },
  { immediate: true },
)

watch(
  () => (profile.value?.photos ?? []).map((p) => p.id).join('|'),
  () => refreshThumbs(),
)

watch(
  () => datingService.clock.value,
  () => {
    if (deleteArmed.value) {
      // Keep two-step confirmation short-lived.
      const now = Date.now()
      if (now - armedAt > 4000) deleteArmed.value = false
    }
  },
)
let armedAt = 0

onMounted(() => {
  refreshThumbs()
})

async function useGeo(): Promise<void> {
  loadingLocation.value = true
  error.value = ''
  try {
    const coarse = await datingService.requestLocationCoarsening()
    form.approxLocation = { lat: coarse.lat, lng: coarse.lng, precision: 'coarse' }
    toast('Approximate location coarsened to 1 decimal degree (~11 km). Exact coordinates are discarded.', 'info')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    loadingLocation.value = false
  }
}

function clearGeo(): void {
  form.approxLocation = null
}

async function save(): Promise<void> {
  error.value = ''
  busy.value = true
  try {
    let ageCredential: DatingAgeCredential | undefined
    if (form.ageCredentialText.trim()) {
      let parsed: unknown
      try {
        parsed = JSON.parse(form.ageCredentialText)
      } catch {
        throw new Error('Age credential must be valid JSON')
      }
      if (!parsed || typeof parsed !== 'object') throw new Error('Age credential must be a JSON object')
      ageCredential = parsed as DatingAgeCredential
    }
    await datingService.saveProfile({
      displayName: form.displayName,
      dateOfBirth: form.dateOfBirth,
      bio: form.bio,
      locationLabel: form.locationLabel,
      approxLocation: form.approxLocation,
      languages: splitList(form.languages),
      interests: splitList(form.interests),
      hobbies: splitList(form.hobbies),
      lifestyle: splitList(form.lifestyle),
      occupation: form.occupation,
      personalInfo: form.personalInfo,
      visibility: form.visibility,
      fieldVisibility: { ...form.fieldVisibility },
      ...(ageCredential ? { ageCredential } : {}),
    })
    toast('Optional Dating info saved and encrypted for the selected audience.', 'success')
    emit('saved')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}

async function onPhotoPicked(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  photoError.value = ''
  uploading.value = true
  try {
    const added = await datingService.addPhoto(file, addVisibility.value)
    toast('Photo re-encoded (metadata stripped), encrypted and published.', 'success')
    await loadPhotoThumb(added.id)
  } catch (err) {
    photoError.value = describeError(err)
  } finally {
    uploading.value = false
  }
}

async function setPhotoVisibility(photoId: string, visibility: DatingPhotoVisibility): Promise<void> {
  photoError.value = ''
  photoBusy.value = true
  try {
    await datingService.updatePhoto(photoId, { visibility })
    toast('Photo visibility updated.', 'success')
  } catch (err) {
    photoError.value = describeError(err)
  } finally {
    photoBusy.value = false
  }
}

async function makeMain(photoId: string): Promise<void> {
  photoError.value = ''
  photoBusy.value = true
  try {
    await datingService.setMainPhoto(photoId)
  } catch (err) {
    photoError.value = describeError(err)
  } finally {
    photoBusy.value = false
  }
}

async function movePhoto(photoId: string, direction: -1 | 1): Promise<void> {
  const photos = profile.value?.photos ?? []
  const index = photos.findIndex((p) => p.id === photoId)
  const target = index + direction
  if (index < 0 || target < 0 || target >= photos.length) return
  const ids = photos.map((p) => p.id)
  ;[ids[index], ids[target]] = [ids[target], ids[index]]
  photoError.value = ''
  photoBusy.value = true
  try {
    await datingService.reorderPhotos(ids)
  } catch (err) {
    photoError.value = describeError(err)
  } finally {
    photoBusy.value = false
  }
}

async function removePhoto(photoId: string): Promise<void> {
  photoError.value = ''
  photoBusy.value = true
  try {
    await datingService.deletePhoto(photoId)
    delete photoThumbs[photoId]
    toast('Photo removed and deletion requested for its encrypted chunks.', 'success')
  } catch (err) {
    photoError.value = describeError(err)
  } finally {
    photoBusy.value = false
  }
}

async function setVisibilityQuick(visibility: DatingVisibility): Promise<void> {
  error.value = ''
  busy.value = true
  try {
    if (!profile.value) throw new Error('Create and save a profile first')
    await datingService.setVisibility(visibility)
    form.visibility = visibility
    toast(`Visibility set: ${DATING_VISIBILITY_LABELS[visibility]}`, 'success')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}

async function removeProfile(): Promise<void> {
  if (!deleteArmed.value) {
    deleteArmed.value = true
    armedAt = Date.now()
    return
  }
  deleteArmed.value = false
  error.value = ''
  busy.value = true
  try {
    await datingService.deleteProfile()
    toast('Optional Dating info deleted. A tombstone hides it; encrypted chunks were sent for best-effort deletion. Your normal profile, Loves and Matches are preserved.', 'success')
    loadForm()
    emit('saved')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}

function toggleLifestyle(tag: string): void {
  const current = splitList(form.lifestyle).map((x) => x.toLowerCase())
  const lower = tag.toLowerCase()
  if (current.includes(lower)) {
    form.lifestyle = current.filter((x) => x !== lower).join(', ')
  } else {
    form.lifestyle = [...current, lower].join(', ')
  }
}
</script>

<template>
  <div class="profile-editor" data-testid="dating-profile-editor">
    <div class="editor-head">
      <div>
        <span class="eyebrow"><Heart :size="13" /> Optional Dating info</span>
        <h2>{{ profile ? 'Edit optional Dating info' : 'Add optional Dating info' }}</h2>
        <p class="muted">
          Completely optional extra details for Dating discovery. Love, mutual matching and match messages work
          with your normal Nostr profile without enabling anything here. Your date of birth stays in your
          self-encrypted state; only a zero-knowledge proof and selected card fields are shared.
        </p>
      </div>
      <span v-if="profile" class="badge badge-green" data-testid="dating-profile-status">
        <UserCheck :size="13" /> {{ DATING_VISIBILITY_LABELS[profile.visibility] }}
      </span>
    </div>

    <div class="editor-grid">
      <section class="panel editor-card">
        <h3>Basics</h3>
        <div class="field">
          <label class="field-label" for="dating-display-name">Display name *</label>
          <input
            id="dating-display-name"
            v-model="form.displayName"
            class="input"
            :maxlength="DATING_LIMITS.displayName"
            placeholder="How you want to appear in Dating"
            data-testid="dating-display-name"
          />
        </div>
        <div class="field">
          <label class="field-label" for="dating-dob">Date of birth * (private, 18+ only)</label>
          <input id="dating-dob" v-model="form.dateOfBirth" class="input" type="date" data-testid="dating-dob" />
          <span class="field-hint">
            Kept only in your NIP-44 self-encrypted state. A real secp256k1 zero-knowledge range proof shows you
            are 18+ without revealing the date.
            <template v-if="trustedIssuerCount > 0">
              This deployment requires a trusted-issuer age credential ({{ trustedIssuerCount }} issuer configured).
            </template>
            <template v-else>
              This deployment has no trusted age issuer configured, so the proof is <strong>self-attested</strong> and
              does not prove the date itself is truthful.
            </template>
          </span>
        </div>
        <div class="field">
          <label class="field-label" for="dating-bio">
            Bio
            <span class="muted small">{{ form.bio.length }}/{{ DATING_LIMITS.bio }}</span>
          </label>
          <textarea
            id="dating-bio"
            v-model="form.bio"
            class="textarea"
            rows="4"
            :maxlength="DATING_LIMITS.bio"
            placeholder="Tell people a little about yourself"
            data-testid="dating-bio"
          ></textarea>
        </div>
        <div class="field-row">
          <div class="field">
            <label class="field-label" for="dating-occupation">Occupation</label>
            <input id="dating-occupation" v-model="form.occupation" class="input" maxlength="80" placeholder="Optional" />
          </div>
          <div class="field">
            <label class="field-label" for="dating-visibility">Profile visibility</label>
            <select id="dating-visibility" v-model="form.visibility" class="select" data-testid="dating-visibility">
              <option v-for="v in DATING_VISIBILITIES" :key="v" :value="v">{{ DATING_VISIBILITY_LABELS[v] }}</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="dating-personal-info">
            Personal details
            <span class="muted small">{{ form.personalInfo.length }}/{{ DATING_LIMITS.about }}</span>
          </label>
          <textarea
            id="dating-personal-info"
            v-model="form.personalInfo"
            class="textarea"
            rows="2"
            :maxlength="DATING_LIMITS.about"
            placeholder="Optional details (hidden by default)"
          ></textarea>
        </div>
      </section>

      <section class="panel editor-card">
        <h3>Location &amp; privacy</h3>
        <div class="field">
          <label class="field-label" for="dating-location-label">General location label</label>
          <input
            id="dating-location-label"
            v-model="form.locationLabel"
            class="input"
            maxlength="80"
            placeholder="e.g. Berlin, Germany"
            data-testid="dating-location-label"
          />
        </div>
        <div class="field">
          <span class="field-label">Approximate location (coarse ~11 km)</span>
          <div class="geo-row">
            <button type="button" class="btn btn-soft btn-sm" :disabled="loadingLocation" @click="useGeo">
              <MapPin :size="14" />
              {{ loadingLocation ? 'Locating…' : form.approxLocation ? 'Refresh approximate location' : 'Use approximate location' }}
            </button>
            <button v-if="form.approxLocation" type="button" class="btn btn-ghost btn-sm" @click="clearGeo">
              Clear
            </button>
          </div>
          <span v-if="form.approxLocation" class="field-hint mono" data-testid="dating-approx-location">
            {{ form.approxLocation.lat.toFixed(1) }}, {{ form.approxLocation.lng.toFixed(1) }} · rounded before saving
          </span>
          <span v-else class="field-hint">Optional. Exact coordinates are never stored or published.</span>
        </div>

        <div class="field">
          <span class="field-label">What your card shares</span>
          <div class="visibility-grid">
            <label v-for="key in DATING_FIELD_VISIBILITIES" :key="key" class="check-chip visibility-chip">
              <input v-model="form.fieldVisibility[key]" type="checkbox" />
              <span>{{ FIELD_LABELS[key] }}</span>
            </label>
          </div>
          <span class="field-hint">Only enabled fields are placed in your discoverable or matches-only encrypted card.</span>
        </div>

        <div class="privacy-box">
          <Info :size="15" />
          <p>
            Discoverable cards are encrypted with a per-hashtag directory key so generic relay clients cannot read
            them. They are intentionally readable by Dating clients. Match messages, likes, reports and photos use
            end-to-end keys that relays, admins and moderators cannot decrypt.
          </p>
        </div>
      </section>

      <section class="panel editor-card">
        <h3>Interests, hobbies &amp; lifestyle</h3>
        <div class="field">
          <label class="field-label" for="dating-languages">Languages (comma separated)</label>
          <input
            id="dating-languages"
            v-model="form.languages"
            class="input"
            placeholder="English, Portuguese, Spanish"
            data-testid="dating-languages"
          />
        </div>
        <div class="field">
          <label class="field-label" for="dating-interests">Interests (comma separated)</label>
          <input
            id="dating-interests"
            v-model="form.interests"
            class="input"
            placeholder="music, hiking, cooking"
            data-testid="dating-interests"
          />
        </div>
        <div class="field">
          <label class="field-label" for="dating-hobbies">Hobbies (comma separated)</label>
          <input id="dating-hobbies" v-model="form.hobbies" class="input" placeholder="photography, chess, cycling" />
        </div>
        <div class="field">
          <label class="field-label" for="dating-lifestyle">Lifestyle (comma separated)</label>
          <input id="dating-lifestyle" v-model="form.lifestyle" class="input" placeholder="non-smoker, active" />
          <div class="chip-row">
            <button
              v-for="tag in DATING_LIFESTYLE_SUGGESTIONS"
              :key="tag"
              type="button"
              class="suggestion-chip"
              :class="{ on: splitList(form.lifestyle).map((x) => x.toLowerCase()).includes(tag) }"
              @click="toggleLifestyle(tag)"
            >
              {{ tag }}
            </button>
          </div>
        </div>
        <details class="advanced-box">
          <summary>Optional trusted age credential (advanced)</summary>
          <div class="field">
            <label class="field-label" for="dating-age-credential">Issuer credential JSON</label>
            <textarea
              id="dating-age-credential"
              v-model="form.ageCredentialText"
              class="textarea mono"
              rows="4"
              placeholder='{"v":1,"type":"dating-age-credential",...}'
            ></textarea>
            <span class="field-hint">
              A credential binds the issuer's verification of your age to this pubkey and proof commitment. It does
              not reveal your birth date. Paste credentials issued by a configured trusted issuer.
            </span>
          </div>
        </details>
      </section>

      <section class="panel editor-card photo-card">
        <h3>Photos</h3>
        <p class="field-hint">
          Up to {{ DATING_LIMITS.photos }} photos. Images are validated, stripped of metadata via canvas re-encode,
          encrypted with AES-256-GCM and stored as encrypted chunks. Per-photo visibility controls who gets the key.
        </p>
        <div class="photo-upload-row">
          <select v-model="addVisibility" class="select photo-vis-select" aria-label="New photo visibility">
            <option v-for="v in DATING_PHOTO_VISIBILITIES" :key="v" :value="v">
              {{ DATING_PHOTO_VISIBILITY_LABELS[v] }}
            </option>
          </select>
          <label class="btn btn-soft btn-sm photo-upload-btn" :class="{ disabled: uploading || !profile }">
            <LoaderCircle v-if="uploading" :size="14" class="spin" />
            <Upload v-else :size="14" />
            {{ uploading ? 'Encrypting…' : 'Add photo' }}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              hidden
              :disabled="uploading || !profile"
              data-testid="dating-photo-input"
              @change="onPhotoPicked"
            />
          </label>
        </div>
        <div v-if="!profile" class="field-hint">Save your optional Dating info once before uploading photos.</div>
        <div v-if="profile?.photos.length" class="photo-grid">
          <div v-for="(photo, index) in profile.photos" :key="photo.id" class="photo-item" data-testid="dating-photo-item">
            <div class="photo-thumb">
              <img v-if="photoThumbs[photo.id]" :src="photoThumbs[photo.id]" :alt="`Photo ${index + 1}`" />
              <LoaderCircle v-else :size="18" class="spin muted" />
              <span v-if="photo.main" class="photo-main-badge">Main</span>
            </div>
            <select
              class="select photo-visibility"
              :value="photo.visibility"
              :disabled="photoBusy"
              aria-label="Photo visibility"
              @change="setPhotoVisibility(photo.id, ($event.target as HTMLSelectElement).value as DatingPhotoVisibility)"
            >
              <option v-for="v in DATING_PHOTO_VISIBILITIES" :key="v" :value="v">
                {{ DATING_PHOTO_VISIBILITY_LABELS[v] }}
              </option>
            </select>
            <div class="photo-actions">
              <button
                v-if="!photo.main"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="photoBusy"
                title="Set as main photo"
                @click="makeMain(photo.id)"
              >
                Main
              </button>
              <button
                type="button"
                class="icon-btn photo-icon-btn"
                :disabled="photoBusy || index === 0"
                aria-label="Move photo up"
                @click="movePhoto(photo.id, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="icon-btn photo-icon-btn"
                :disabled="photoBusy || index === profile.photos.length - 1"
                aria-label="Move photo down"
                @click="movePhoto(photo.id, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="icon-btn photo-icon-btn danger"
                :disabled="photoBusy"
                aria-label="Delete photo"
                @click="removePhoto(photo.id)"
              >
                <Trash2 :size="14" />
              </button>
            </div>
          </div>
        </div>
        <div v-else-if="profile" class="photo-empty">
          <Image :size="18" />
          <span>No photos yet. Add a JPEG, PNG, WebP or GIF image.</span>
        </div>
        <div v-if="photoError" class="error-box" data-testid="dating-photo-error">
          <TriangleExclamationPoint :size="15" /> {{ photoError }}
        </div>
      </section>

      <section v-if="profile" class="panel editor-card">
        <h3>Visibility controls</h3>
        <p class="field-hint">
          Switching visibility publishes an encrypted tombstone or refreshed card immediately. Existing matches
          always receive a matches-only profile card (private photos stay private).
        </p>
        <div class="quick-vis-grid">
          <button
            v-for="v in DATING_VISIBILITIES"
            :key="v"
            type="button"
            class="btn btn-sm"
            :class="profile.visibility === v ? 'btn-primary' : 'btn-outline'"
            :disabled="busy"
            data-testid="dating-quick-visibility"
            @click="setVisibilityQuick(v)"
          >
            {{ DATING_VISIBILITY_LABELS[v] }}
          </button>
        </div>
        <div class="danger-zone">
          <button type="button" class="btn btn-danger btn-sm" :disabled="busy" data-testid="dating-delete-profile" @click="removeProfile">
            <Trash2 :size="14" />
            {{ deleteArmed ? 'Click again to delete optional Dating info' : 'Delete optional Dating info' }}
          </button>
          <span class="field-hint">
            Publishes a tombstone, clears matches locally and sends best-effort deletion requests for encrypted photo
            chunks. Relays or peers that already downloaded encrypted data may retain copies.
          </span>
        </div>
      </section>
    </div>

    <div v-if="error" class="error-box" data-testid="dating-profile-error">
      <TriangleExclamationPoint :size="16" /> {{ error }}
    </div>

    <div class="editor-actions">
      <button type="button" class="btn btn-primary btn-lg" :disabled="busy" data-testid="dating-profile-save" @click="save">
        <LoaderCircle v-if="busy" :size="16" class="spin" />
        <Save v-else :size="16" />
        {{ busy ? 'Encrypting & publishing…' : 'Save optional info' }}
      </button>
      <span class="field-hint">
        <LockKeyhole :size="14" /> Profile state is NIP-44 encrypted to your own key; only permitted card fields go to discovery.
      </span>
    </div>
  </div>
</template>

<style scoped>
.profile-editor {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.editor-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  flex-wrap: wrap;
}
.editor-head h2 {
  font-size: 24px;
  margin: 4px 0 6px;
}
.editor-head p {
  max-width: 760px;
  font-size: 13.5px;
  line-height: 1.55;
}
.editor-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.editor-card {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 18px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--panel);
}
.editor-card h3 {
  font-size: 16px;
  font-weight: 700;
}
.photo-card {
  grid-column: 1 / -1;
}
.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.geo-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.visibility-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.visibility-chip {
  height: 32px;
  padding: 0 10px;
  font-size: 12px;
}
.visibility-chip input {
  accent-color: var(--accent);
}
.privacy-box {
  display: flex;
  gap: 9px;
  padding: 11px 12px;
  border-radius: 11px;
  border: 1px solid rgba(103,232,249, 0.28);
  background: rgba(103,232,249, 0.08);
  color: #cffafe;
  font-size: 12.5px;
  line-height: 1.5;
}
.privacy-box svg {
  flex: none;
  margin-top: 2px;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}
.suggestion-chip {
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--muted);
  border-radius: 99px;
  padding: 3px 9px;
  font-size: 11.5px;
}
.suggestion-chip.on {
  border-color: rgba(255,255,255, 0.5);
  background: rgba(255,255,255, 0.14);
  color: #e4e4e7;
}
.advanced-box summary {
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-soft);
  margin-bottom: 8px;
}
.photo-upload-row {
  display: flex;
  gap: 9px;
  flex-wrap: wrap;
  align-items: center;
}
.photo-vis-select {
  max-width: 270px;
}
.photo-upload-btn {
  cursor: pointer;
}
.photo-upload-btn.disabled {
  opacity: 0.5;
  pointer-events: none;
}
.photo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 12px;
}
.photo-item {
  border: 1px solid var(--border);
  border-radius: 13px;
  padding: 8px;
  background: rgba(255, 255, 255, 0.025);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.photo-thumb {
  position: relative;
  aspect-ratio: 1;
  border-radius: 10px;
  overflow: hidden;
  background: rgba(9,9,11, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
}
.photo-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.photo-main-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 2px 7px;
  border-radius: 99px;
  background: var(--accent-grad);
  color: #0c0c0f;
  font-size: 10px;
  font-weight: 800;
}
.photo-visibility {
  padding: 7px 8px;
  font-size: 11.5px;
}
.photo-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.photo-icon-btn {
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  font-size: 13px;
}
.photo-icon-btn.danger {
  color: #fca5a5;
}
.photo-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--muted);
  padding: 12px;
  border: 1px dashed var(--border-strong);
  border-radius: 11px;
}
.quick-vis-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.danger-zone {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.error-box {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 11px;
  border: 1px solid rgba(248,113,113, 0.4);
  background: var(--red-soft);
  color: #fca5a5;
  font-size: 13px;
}
.editor-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.editor-actions .field-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 600px;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
@media (max-width: 820px) {
  .editor-grid {
    grid-template-columns: 1fr;
  }
  .field-row {
    grid-template-columns: 1fr;
  }
}
</style>
