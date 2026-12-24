<script setup lang="ts">
import { computed, ref } from 'vue'
import { Flag, ShieldCheck, Trash2, TriangleExclamationPoint, Upload } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { platformModerationService } from '../lib/platformModerationService'
import {
  PLATFORM_REPORT_CATEGORIES,
  PLATFORM_REPORT_CATEGORY_LABELS,
  PLATFORM_REPORT_LIMITS,
  type PlatformReportCategory,
  type PlatformReportTargetType,
} from '../lib/platformModerationProtocol'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{
  targetType: PlatformReportTargetType
  targetId: string
  targetPubkey?: string
  storeAddress?: string
  productId?: string
  targetLabel: string
}>()

const emit = defineEmits<{ (e: 'close'): void; (e: 'submitted', reportId: string): void }>()

const category = ref<PlatformReportCategory>('harassment')
const description = ref('')
const context = ref('')
const evidenceFiles = ref<Array<{ name: string; mime: string; dataUrl: string; kind: 'image' }>>([])
const confirmed = ref(false)
const submitting = ref(false)
const preparing = ref(false)
const error = ref('')

const canSubmit = computed(
  () => description.value.trim().length > 0 && confirmed.value && !submitting.value && !preparing.value,
)

async function onEvidencePicked(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (!files.length) return
  if (evidenceFiles.value.length + files.length > PLATFORM_REPORT_LIMITS.maxEvidenceFiles) {
    error.value = `At most ${PLATFORM_REPORT_LIMITS.maxEvidenceFiles} evidence images can be attached.`
    return
  }
  preparing.value = true
  error.value = ''
  try {
    for (const file of files) {
      evidenceFiles.value = [...evidenceFiles.value, await platformModerationService.prepareEvidenceUpload(file)]
    }
  } catch (err) {
    error.value = describeError(err)
  } finally {
    preparing.value = false
  }
}

function removeEvidence(index: number): void {
  evidenceFiles.value = evidenceFiles.value.filter((_, i) => i !== index)
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = ''
  try {
    const result = await platformModerationService.submitReport({
      targetType: props.targetType,
      targetId: props.targetId,
      ...(props.targetPubkey ? { targetPubkey: props.targetPubkey } : {}),
      ...(props.storeAddress ? { storeAddress: props.storeAddress } : {}),
      ...(props.productId ? { productId: props.productId } : {}),
      category: category.value,
      description: description.value,
      ...(context.value.trim() ? { context: context.value } : {}),
      evidenceFiles: evidenceFiles.value,
    })
    toast('Confidential report submitted to active moderators. The reported member does not receive your identity or report content.', 'success')
    emit('submitted', result.reportId)
  } catch (err) {
    error.value = describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    title="Report to platform moderators"
    :subtitle="`Reporting ${targetLabel}. Reports are encrypted to active moderators with the relevant scope and are not shown to the reported member.`"
    size="lg"
    :close-disabled="submitting"
    @close="emit('close')"
  >
    <div class="report-note">
      <ShieldCheck :size="16" />
      <p>
        Your identity is confidential from the reported member by default. Only active moderators can decrypt this
        report. Any evidence you attach is optional and deliberately submitted by you; private messages or content
        you did not select are not exposed automatically. Evidence is retained for {{ PLATFORM_REPORT_LIMITS.evidenceRetentionDays }} days.
      </p>
    </div>

    <div class="field">
      <label class="field-label" for="platform-report-category">Reason category</label>
      <select id="platform-report-category" v-model="category" class="select" data-testid="platform-report-category">
        <option v-for="cat in PLATFORM_REPORT_CATEGORIES" :key="cat" :value="cat">
          {{ PLATFORM_REPORT_CATEGORY_LABELS[cat] }}
        </option>
      </select>
    </div>

    <div class="field">
      <label class="field-label" for="platform-report-description">
        What happened?
        <span class="muted small">{{ description.length }}/{{ PLATFORM_REPORT_LIMITS.description }}</span>
      </label>
      <textarea
        id="platform-report-description"
        v-model="description"
        class="textarea"
        rows="4"
        :maxlength="PLATFORM_REPORT_LIMITS.description"
        placeholder="Describe the issue with enough context for a moderator to review it."
        data-testid="platform-report-description"
      ></textarea>
    </div>

    <div class="field">
      <label class="field-label" for="platform-report-context">Context (optional)</label>
      <input
        id="platform-report-context"
        v-model="context"
        class="input"
        :maxlength="PLATFORM_REPORT_LIMITS.context"
        placeholder="Where did this happen, or any other relevant context"
      />
    </div>

    <div class="field">
      <span class="field-label">Evidence images (optional, max {{ PLATFORM_REPORT_LIMITS.maxEvidenceFiles }})</span>
      <p class="field-hint">Screenshots are re-encoded to strip metadata and encrypted before upload.</p>
      <label class="btn btn-outline btn-sm evidence-pick">
        <Upload :size="14" />
        {{ preparing ? 'Preparing…' : 'Add screenshot' }}
        <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden @change="onEvidencePicked" />
      </label>
      <div v-if="evidenceFiles.length" class="evidence-previews">
        <div v-for="(file, index) in evidenceFiles" :key="index" class="evidence-preview">
          <img :src="file.dataUrl" :alt="file.name" />
          <button type="button" class="icon-btn evidence-remove" aria-label="Remove evidence image" @click="removeEvidence(index)">
            <Trash2 :size="14" />
          </button>
        </div>
      </div>
    </div>

    <label class="confirm-row">
      <input v-model="confirmed" type="checkbox" data-testid="platform-report-confirm" />
      <span>I confirm this report is accurate and understand moderators will review the submitted details and selected evidence.</span>
    </label>

    <div v-if="error" class="report-error" data-testid="platform-report-error">
      <TriangleExclamationPoint :size="15" /> {{ error }}
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button type="button" class="btn btn-danger" :disabled="!canSubmit" data-testid="platform-report-submit" @click="submit">
        <Flag :size="15" /> {{ submitting ? 'Encrypting & submitting…' : 'Submit confidential report' }}
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.report-note {
  display: flex;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(127, 168, 160, 0.3);
  background: rgba(127, 168, 160, 0.1);
  color: #cfe1dd;
  font-size: 12.5px;
  line-height: 1.5;
}
.report-note svg { flex: none; margin-top: 2px; }
.evidence-pick { cursor: pointer; align-self: flex-start; }
.evidence-previews { display: flex; gap: 8px; flex-wrap: wrap; }
.evidence-preview { position: relative; width: 78px; height: 78px; border-radius: 10px; overflow: hidden; border: 1px solid var(--border-strong); }
.evidence-preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
.evidence-remove { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; background: rgba(15, 11, 8, 0.8); color: #f0c6bf; }
.confirm-row { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; color: var(--text-soft); cursor: pointer; }
.confirm-row input { margin-top: 3px; accent-color: var(--accent); flex: none; }
.report-error { display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(217, 122, 108, 0.35); background: var(--red-soft); color: #f0c6bf; font-size: 13px; }
.muted { color: var(--muted); }
.small { font-size: 11.5px; }
</style>
