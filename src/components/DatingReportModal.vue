<script setup lang="ts">
import { computed, ref } from 'vue'
import { Flag, Image, ShieldCheck, Trash2, TriangleExclamationPoint, Upload } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { datingService, type DatingMessage, type DatingReportInput } from '../lib/datingService'
import {
  DATING_LIMITS,
  DATING_REPORT_CATEGORIES,
  DATING_REPORT_CATEGORY_LABELS,
  type DatingReportCategory,
} from '../lib/datingProtocol'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{
  targetPubkey: string
  targetName: string
  matchId?: string | null
  messages?: DatingMessage[]
  preselectedMessageIds?: string[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'submitted', payload: { reportId: string; status: string }): void
}>()

const category = ref<DatingReportCategory>('harassment')
const description = ref('')
const context = ref('')
const selectedMessageIds = ref<string[]>(props.preselectedMessageIds ? [...props.preselectedMessageIds] : [])
const evidenceFiles = ref<Array<{ name: string; mime: string; dataUrl: string; kind: 'image' }>>([])
const confirmed = ref(false)
const submitting = ref(false)
const error = ref('')
const preparing = ref(false)

const availableMessages = computed(() => (props.messages ?? []).slice(-DATING_LIMITS.maxEvidenceMessages))
const canSubmit = computed(
  () => !!description.value.trim() && confirmed.value && !submitting.value && !preparing.value,
)

function toggleMessage(id: string): void {
  if (selectedMessageIds.value.includes(id)) {
    selectedMessageIds.value = selectedMessageIds.value.filter((x) => x !== id)
  } else if (selectedMessageIds.value.length < DATING_LIMITS.maxEvidenceMessages) {
    selectedMessageIds.value = [...selectedMessageIds.value, id]
  }
}

async function onEvidencePicked(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  if (!files.length) return
  if (evidenceFiles.value.length + files.length > DATING_LIMITS.maxEvidenceFiles) {
    error.value = `At most ${DATING_LIMITS.maxEvidenceFiles} evidence images can be attached.`
    return
  }
  preparing.value = true
  error.value = ''
  try {
    for (const file of files) {
      const prepared = await datingService.prepareEvidenceUpload(file)
      evidenceFiles.value = [...evidenceFiles.value, prepared]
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

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = ''
  try {
    const payload: DatingReportInput = {
      targetPubkey: props.targetPubkey,
      category: category.value,
      description: description.value,
      ...(context.value.trim() ? { context: context.value } : {}),
      ...(props.matchId ? { matchId: props.matchId } : {}),
      selectedMessageIds: selectedMessageIds.value,
      evidenceFiles: evidenceFiles.value,
    }
    const result = await datingService.submitReport(payload)
    toast('Report submitted to Dating moderators. Reports are never shown to the reported member.', 'success')
    emit('submitted', { reportId: result.reportId, status: result.status })
  } catch (err) {
    error.value = describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    title="Report a Dating member"
    :subtitle="`Reporting ${targetName}. Reports are sealed to active Dating moderators and never shared with the reported member.`"
    size="lg"
    :close-disabled="submitting"
    @close="emit('close')"
  >
    <div class="report-note">
      <ShieldCheck :size="16" />
      <p>
        Your report description, selected messages and optional evidence are encrypted for active Dating moderators
        only. The reported member never receives your identity or report content. Evidence is retained for
        {{ DATING_LIMITS.evidenceRetentionDays }} days. False or abusive reports may be actioned.
      </p>
    </div>

    <div class="field">
      <label class="field-label" for="dating-report-category">Category</label>
      <select id="dating-report-category" v-model="category" class="select" data-testid="dating-report-category">
        <option v-for="cat in DATING_REPORT_CATEGORIES" :key="cat" :value="cat">
          {{ DATING_REPORT_CATEGORY_LABELS[cat] }}
        </option>
      </select>
    </div>

    <div class="field">
      <label class="field-label" for="dating-report-description">
        What happened?
        <span class="muted small">{{ description.length }}/{{ DATING_LIMITS.reportDescription }}</span>
      </label>
      <textarea
        id="dating-report-description"
        v-model="description"
        class="textarea"
        rows="4"
        :maxlength="DATING_LIMITS.reportDescription"
        placeholder="Describe the behaviour, content or safety concern with as much relevant detail as you can."
        data-testid="dating-report-description"
      ></textarea>
    </div>

    <div class="field">
      <label class="field-label" for="dating-report-context">Context (optional)</label>
      <input
        id="dating-report-context"
        v-model="context"
        class="input"
        :maxlength="DATING_LIMITS.reportContext"
        placeholder="For example: happened in a recent conversation or on their profile"
      />
    </div>

    <div v-if="availableMessages.length" class="field">
      <span class="field-label">Select relevant messages (optional, max {{ DATING_LIMITS.maxEvidenceMessages }})</span>
      <p class="field-hint">
        Only the messages you explicitly select are included in the encrypted evidence bundle.
      </p>
      <div class="report-messages">
        <label
          v-for="msg in availableMessages"
          :key="msg.id"
          class="report-message"
          :class="{ selected: selectedMessageIds.includes(msg.id) }"
        >
          <input
            type="checkbox"
            :checked="selectedMessageIds.includes(msg.id)"
            @change="toggleMessage(msg.id)"
          />
          <span class="report-message-meta">
            <strong>{{ msg.fromMe ? 'You' : targetName }}</strong>
            <em>{{ formatWhen(msg.createdAt) }}</em>
          </span>
          <span class="report-message-text">{{ msg.text || '[image attachment]' }}</span>
        </label>
      </div>
    </div>

    <div class="field">
      <span class="field-label">Evidence images (optional, max {{ DATING_LIMITS.maxEvidenceFiles }})</span>
      <p class="field-hint">
        Screenshots are re-encoded to strip metadata and encrypted before upload. Only image files are accepted.
      </p>
      <div class="report-evidence-row">
        <label class="btn btn-outline btn-sm evidence-pick">
          <Upload :size="14" />
          {{ preparing ? 'Preparing…' : 'Add screenshot' }}
          <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden @change="onEvidencePicked" />
        </label>
        <span class="muted small">{{ evidenceFiles.length }}/{{ DATING_LIMITS.maxEvidenceFiles }} attached</span>
      </div>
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
      <input v-model="confirmed" type="checkbox" data-testid="dating-report-confirm" />
      <span>
        I confirm this report is accurate to the best of my knowledge and understand moderators will review the
        selected messages and attached evidence.
      </span>
    </label>

    <div v-if="error" class="report-error" data-testid="dating-report-error">
      <TriangleExclamationPoint :size="15" />
      <span>{{ error }}</span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button
        type="button"
        class="btn btn-danger"
        :disabled="!canSubmit"
        data-testid="dating-report-submit"
        @click="submit"
      >
        <Flag :size="15" />
        {{ submitting ? 'Encrypting & submitting…' : 'Submit confidential report' }}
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
.report-note svg {
  flex: none;
  margin-top: 2px;
}
.report-messages {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 210px;
  overflow-y: auto;
  padding-right: 3px;
}
.report-message {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 9px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  cursor: pointer;
  font-size: 12.5px;
}
.report-message.selected {
  border-color: rgba(212, 164, 95, 0.5);
  background: rgba(212, 164, 95, 0.1);
}
.report-message input {
  grid-row: span 2;
  margin-top: 3px;
  accent-color: var(--accent);
}
.report-message-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-soft);
}
.report-message-meta em {
  font-style: normal;
  color: var(--muted);
  font-size: 11px;
}
.report-message-text {
  color: var(--text-soft);
  word-break: break-word;
  white-space: pre-wrap;
}
.report-evidence-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.evidence-pick {
  cursor: pointer;
}
.evidence-previews {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.evidence-preview {
  position: relative;
  width: 84px;
  height: 84px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
}
.evidence-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.evidence-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 24px;
  height: 24px;
  background: rgba(15, 11, 8, 0.8);
  color: #f0c6bf;
}
.confirm-row {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  font-size: 13px;
  color: var(--text-soft);
  line-height: 1.5;
  cursor: pointer;
}
.confirm-row input {
  margin-top: 3px;
  accent-color: var(--accent);
  flex: none;
}
.report-error {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(217, 122, 108, 0.35);
  background: var(--red-soft);
  color: #f0c6bf;
  font-size: 13px;
}
.report-error svg {
  flex: none;
  margin-top: 2px;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
</style>
