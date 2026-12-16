<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleX, Flag, Info, LoaderCircle, ShieldCheck } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { storeService, type StoreSummary } from '../lib/storeService'
import type { StoreProduct } from '../lib/storeProtocol'
import {
  REPORT_CATEGORIES,
  REPORT_CATEGORY_HINTS,
  REPORT_CATEGORY_LABELS,
  type ReportCategory,
} from '../lib/reportProtocol'
import { reportService } from '../lib/reportService'
import { TIMINGS } from '../lib/timings'
import { nostr } from '../lib/nostr'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{
  store: StoreSummary
  product?: StoreProduct | null
}>()

const emit = defineEmits<{ (e: 'close'): void; (e: 'reported'): void }>()

const category = ref<ReportCategory>('spam')
const note = ref('')
const submitting = ref(false)
const error = ref('')

const storeName = computed(() => storeService.payloadFor(props.store)?.name ?? props.store.name)
const isOwn = computed(() => props.store.pubkey === nostr.pubkey.value)
const targetTitle = computed(() => (props.product ? props.product.name : storeName.value))
const targetKind = computed(() => (props.product ? 'Product' : 'Store'))
const categoryLabel = computed(() => REPORT_CATEGORY_LABELS[category.value])

async function submit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  if (isOwn.value) {
    error.value = 'You cannot report your own store or products.'
    return
  }
  submitting.value = true
  try {
    await reportService.submitReport(props.store, props.product ?? null, category.value, note.value)
    toast(
      `Report published (${categoryLabel.value}) — ${TIMINGS.reportThreshold} independent reports hide a listing`,
      'success',
    )
    emit('reported')
    emit('close')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    :title="`Report ${targetKind.toLowerCase()}`"
    subtitle="Reports are public NIP-56 (kind 1984) events signed by your Nostr identity. They help hide spam, unavailable products and inactive sellers from Nostr Hall."
    :close-disabled="submitting"
    @close="emit('close')"
  >
    <div class="report-target">
      <span class="report-target-icon"><Flag :size="17" /></span>
      <div>
        <span class="report-target-kind">{{ targetKind }}</span>
        <strong>{{ targetTitle }}</strong>
        <span class="mono">{{ storeName }} · {{ store.address.slice(0, 46) }}…</span>
      </div>
    </div>

    <div class="report-categories" role="group" aria-label="Report reason">
      <button
        v-for="cat in REPORT_CATEGORIES"
        :key="cat"
        type="button"
        class="report-category-btn"
        :class="{ active: category === cat }"
        :data-category="cat"
        :aria-pressed="category === cat"
        @click="category = cat"
      >
        <strong>{{ REPORT_CATEGORY_LABELS[cat] }}</strong>
        <span>{{ REPORT_CATEGORY_HINTS[cat] }}</span>
      </button>
    </div>

    <label class="field">
      <span class="field-label">Note for moderators (optional)</span>
      <textarea
        v-model="note"
        class="textarea"
        rows="3"
        maxlength="500"
        placeholder="What is wrong with this listing? e.g. duplicated spam, product sold out, seller never replied…"
      ></textarea>
    </label>

    <div class="banner banner-info">
      <Info :size="16" />
      <span>
        {{ TIMINGS.reportThreshold }} independent reports hide a store or product for everyone. A single
        <strong>Seller inactive / never updated</strong> report hides listings not updated for
        {{ TIMINGS.reportStaleDays }} days. Your own report hides the item from your view immediately. Relays only
        accept deletions from the event author, so hidden listings are excluded by clients rather than erased from
        relays.
      </span>
    </div>

    <div v-if="error" class="banner banner-error">
      <CircleX :size="16" />
      <span>{{ error }}</span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button
        type="button"
        class="btn btn-primary"
        data-testid="submit-report-btn"
        :disabled="submitting || isOwn"
        @click="submit"
      >
        <LoaderCircle v-if="submitting" :size="16" class="spin" />
        <ShieldCheck v-else :size="16" />
        <span>{{ submitting ? 'Publishing report…' : 'Publish report' }}</span>
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.report-target {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 11px 12px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.report-target-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: rgba(251, 113, 133, 0.14);
  color: var(--red);
  flex: none;
}
.report-target > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.report-target-kind {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}
.report-target strong {
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.report-target .mono {
  font-size: 10.5px;
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.report-categories {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.report-category-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 11px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  color: var(--text-soft);
  text-align: left;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}
.report-category-btn:hover {
  border-color: var(--border-strong);
  background: rgba(255, 255, 255, 0.05);
}
.report-category-btn.active {
  border-color: rgba(251, 113, 133, 0.55);
  background: rgba(251, 113, 133, 0.11);
  color: #fff1f2;
}
.report-category-btn strong {
  font-size: 12.5px;
  font-weight: 700;
}
.report-category-btn span {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.4;
}
@media (max-width: 560px) {
  .report-categories {
    grid-template-columns: 1fr;
  }
}
</style>
