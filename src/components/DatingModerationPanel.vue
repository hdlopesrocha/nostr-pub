<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  Clock,
  EyeOff,
  FileText,
  Flag,
  Info,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  Scale,
  ShieldCheck,
  TriangleExclamationPoint,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
} from '@lucide/vue'
import { datingService, type DatingAppealModerationView, type DatingModerationActionInput, type DatingModerationCaseView } from '../lib/datingService'
import {
  DATING_REPORT_CATEGORIES,
  DATING_REPORT_CATEGORY_LABELS,
  DATING_REPORT_STATUSES,
  DATING_REPORT_STATUS_LABELS,
  type DatingReportCategory,
  type DatingReportStatus,
} from '../lib/datingProtocol'
import { nostr } from '../lib/nostr'
import { describeError, toast } from '../lib/ui'

type SubTab = 'reports' | 'appeals' | 'governance' | 'audit'

const activeSub = ref<SubTab>('reports')
const isModerator = computed(() => datingService.isModerator.value)
const me = computed(() => nostr.pubkey.value.toLowerCase())
const roots = computed(() => datingService.trustedRoots.value)
const isRoot = computed(() => !!me.value && roots.value.includes(me.value))

const filters = reactive({
  status: 'all' as DatingReportStatus | 'all',
  category: 'all' as DatingReportCategory | 'all',
  assigned: 'all' as 'all' | 'me' | 'unassigned',
  openOnly: false,
})

const cases = ref<DatingModerationCaseView[]>([])
const caseError = ref('')
const casesLoading = ref(false)
const selectedReportId = ref('')

const appeals = ref<DatingAppealModerationView[]>([])
const appealsError = ref('')
const appealsLoading = ref(false)

const actionError = ref('')
const actionSuccess = ref('')
const actionBusy = ref(false)
const decisionReason = ref('')
const suspendHours = ref(24)
const restrictHours = ref(72)
const restrictionPermanent = ref(false)
const noteText = ref('')
const noteBusy = ref(false)

const evidencePreview = ref<{ name: string; mime: string; dataUrl: string } | null>(null)
const evidenceLoadingId = ref('')
const evidenceError = ref('')

const newModeratorInput = ref('')
const governanceBusy = ref(false)
const governanceError = ref('')

const reviewDrafts = reactive<
  Record<string, { decision: 'upheld' | 'overturned' | 'modified'; reason: string; expiryLocal: string }>
>({})

const selectedCase = computed(() => cases.value.find((c) => c.reportId === selectedReportId.value) ?? null)

const activeModerators = computed(() => {
  void datingService.clock.value
  void datingService.moderationRevision.value
  return datingService.activeModerators()
})

const auditLog = computed(() => {
  void datingService.moderationRevision.value
  return datingService.moderationAuditLog()
})

const governanceInfo = computed(() => datingService.governance.value)

function shortHex(pk: string | null | undefined): string {
  if (!pk) return '—'
  return pk.length > 16 ? `${pk.slice(0, 8)}…${pk.slice(-4)}` : pk
}

function formatWhen(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return String(ts)
  }
}

function remainingLabel(until: number | null | undefined): string {
  if (!until) return 'no expiry'
  const diff = until - Date.now()
  if (diff <= 0) return 'expired'
  const hours = Math.ceil(diff / 3_600_000)
  return hours > 48 ? `${Math.ceil(hours / 24)} days remaining` : `${hours} h remaining`
}

async function loadCases(): Promise<void> {
  if (!isModerator.value) {
    cases.value = []
    selectedReportId.value = ''
    return
  }
  casesLoading.value = true
  caseError.value = ''
  try {
    const list = await datingService.moderationCases({
      status: filters.status,
      category: filters.category,
      assigned: filters.assigned,
      ...(filters.openOnly ? { open: true } : {}),
    })
    cases.value = list
    if (!selectedReportId.value || !list.some((c) => c.reportId === selectedReportId.value)) {
      selectedReportId.value = list[0]?.reportId ?? ''
    }
  } catch (err) {
    caseError.value = describeError(err)
  } finally {
    casesLoading.value = false
  }
}

async function loadAppeals(): Promise<void> {
  if (!isModerator.value) {
    appeals.value = []
    return
  }
  appealsLoading.value = true
  appealsError.value = ''
  try {
    await datingService.refreshModerationData()
    appeals.value = datingService.appealsForModeration()
  } catch (err) {
    appealsError.value = describeError(err)
  } finally {
    appealsLoading.value = false
  }
}

async function refreshCurrent(): Promise<void> {
  if (activeSub.value === 'reports') await loadCases()
  else if (activeSub.value === 'appeals') await loadAppeals()
  else if (activeSub.value === 'audit') datingService.moderationRevision.value++
}

function selectSub(tab: SubTab): void {
  activeSub.value = tab
  actionError.value = ''
  actionSuccess.value = ''
  evidencePreview.value = null
  if (tab === 'reports') void loadCases()
  else if (tab === 'appeals') void loadAppeals()
}

watch(selectedReportId, () => {
  decisionReason.value = ''
  noteText.value = ''
  actionError.value = ''
  actionSuccess.value = ''
  evidencePreview.value = null
  evidenceError.value = ''
  suspendHours.value = 24
  restrictHours.value = 72
  restrictionPermanent.value = false
})

watch(
  () => isModerator.value,
  (value) => {
    if (!value) {
      cases.value = []
      appeals.value = []
      selectedReportId.value = ''
      evidencePreview.value = null
    } else if (activeSub.value === 'reports') {
      void loadCases()
    }
  },
)

onMounted(() => {
  if (isModerator.value) void loadCases()
})

async function runAction(input: Omit<DatingModerationActionInput, 'reportId' | 'targetPubkey'> & { requireReason?: boolean }): Promise<void> {
  const current = selectedCase.value
  if (!current) return
  actionError.value = ''
  actionSuccess.value = ''
  if (input.requireReason && !decisionReason.value.trim()) {
    actionError.value = 'Write a moderation reason before recording this decision.'
    return
  }
  if ((input.action === 'suspend' || input.action === 'restrict') && input.requireReason) {
    const hours = input.action === 'suspend' ? Number(suspendHours.value) : Number(restrictHours.value)
    if (!Number.isFinite(hours) || hours < 1) {
      actionError.value = 'Enter a valid duration in hours.'
      return
    }
  }
  actionBusy.value = true
  try {
    const { requireReason: _ignore, ...payload } = input
    await datingService.moderateReport({
      reportId: current.reportId,
      targetPubkey: current.targetPubkey,
      category: current.category,
      ...payload,
      reason: decisionReason.value.trim() || payload.reason || '',
    })
    actionSuccess.value = `Recorded moderation action: ${payload.action}. Signed and published to the audit trail.`
    decisionReason.value = ''
    toast(`Moderation action "${payload.action}" recorded.`, 'success')
    await loadCases()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = false
  }
}

function assignToMe(): Promise<void> {
  return runAction({ action: 'assign', assignedModeratorPubkey: me.value })
}

function requestInfo(): Promise<void> {
  decisionReason.value = decisionReason.value.trim() || 'Please provide additional information or evidence.'
  return runAction({ action: 'request-info' })
}

function dismiss(): Promise<void> {
  return runAction({ action: 'dismiss', requireReason: true })
}

function warn(): Promise<void> {
  return runAction({ action: 'warning', requireReason: true })
}

function suspend(): Promise<void> {
  return runAction({ action: 'suspend', durationHours: Number(suspendHours.value), requireReason: true })
}

function removeProfile(): Promise<void> {
  return runAction({ action: 'remove', requireReason: true })
}

function restrict(): Promise<void> {
  return runAction({
    action: 'restrict',
    requireReason: true,
    ...(restrictionPermanent.value ? {} : { durationHours: Number(restrictHours.value) }),
  })
}

function reopen(): Promise<void> {
  return runAction({ action: 'reopen', requireReason: true })
}

async function addNote(): Promise<void> {
  const current = selectedCase.value
  if (!current || !noteText.value.trim()) return
  noteBusy.value = true
  actionError.value = ''
  try {
    await datingService.addModerationNote(current.reportId, noteText.value)
    noteText.value = ''
    toast('Internal note sealed to active moderators.', 'success')
    await loadCases()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    noteBusy.value = false
  }
}

async function viewEvidence(reportId: string, fileId: string): Promise<void> {
  evidenceError.value = ''
  evidenceLoadingId.value = fileId
  try {
    evidencePreview.value = await datingService.getEvidenceDataUrl(reportId, fileId)
  } catch (err) {
    evidenceError.value = describeError(err)
  } finally {
    evidenceLoadingId.value = ''
  }
}

function appealDraft(appealId: string) {
  if (!reviewDrafts[appealId]) {
    reviewDrafts[appealId] = { decision: 'upheld', reason: '', expiryLocal: '' }
  }
  return reviewDrafts[appealId]
}

async function claimAppeal(appeal: DatingAppealModerationView): Promise<void> {
  actionBusy.value = true
  actionError.value = ''
  try {
    await datingService.claimAppeal(appeal.appealId)
    toast('Appeal claimed for review.', 'success')
    await loadAppeals()
    await loadCases()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = false
  }
}

async function submitAppealReview(appeal: DatingAppealModerationView): Promise<void> {
  const draft = appealDraft(appeal.appealId)
  actionError.value = ''
  if (!draft.reason.trim()) {
    actionError.value = 'Write a reason for the appeal decision.'
    return
  }
  let expiresAt: number | undefined
  if (draft.decision === 'modified') {
    if (!draft.expiryLocal) {
      actionError.value = 'Choose a new expiry for a modified decision.'
      return
    }
    expiresAt = new Date(draft.expiryLocal).getTime()
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      actionError.value = 'The modified expiry must be a future date and time.'
      return
    }
  }
  actionBusy.value = true
  try {
    await datingService.reviewAppeal({
      appealId: appeal.appealId,
      decision: draft.decision,
      reason: draft.reason,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    })
    toast(`Appeal ${draft.decision}. Original decision preserved in the audit trail.`, 'success')
    delete reviewDrafts[appeal.appealId]
    await loadAppeals()
    await loadCases()
  } catch (err) {
    actionError.value = describeError(err)
  } finally {
    actionBusy.value = false
  }
}

async function addModerator(): Promise<void> {
  governanceError.value = ''
  governanceBusy.value = true
  try {
    await datingService.addModerator(newModeratorInput.value)
    newModeratorInput.value = ''
    toast('Moderator added through signed governance event.', 'success')
  } catch (err) {
    governanceError.value = describeError(err)
  } finally {
    governanceBusy.value = false
  }
}

async function removeModerator(pubkey: string): Promise<void> {
  governanceError.value = ''
  governanceBusy.value = true
  try {
    await datingService.removeModerator(pubkey)
    toast('Moderator removed. Their protected actions are rejected immediately.', 'success')
    await loadCases()
  } catch (err) {
    governanceError.value = describeError(err)
  } finally {
    governanceBusy.value = false
  }
}

function actionTone(action: string): string {
  if (['remove', 'suspend', 'restrict', 'warning'].includes(action)) return 'badge-red'
  if (['dismiss', 'reopen', 'request-info'].includes(action)) return 'badge-cyan'
  if (['appeal-decision', 'appeal-claim'].includes(action)) return 'badge-amber'
  return 'badge-violet'
}
</script>

<template>
  <div class="moderation-panel" data-testid="dating-moderation-panel">
    <div v-if="!isModerator" class="denied panel" data-testid="dating-moderation-denied">
      <LockKeyhole :size="26" />
      <h2>Moderator access required</h2>
      <p>
        Only currently active Dating moderators (or configured governance roots) can open the moderation dashboard.
        Your role is checked against the latest signed governance event on every load and every action.
      </p>
    </div>

    <template v-else>
      <div class="mod-head">
        <div>
          <span class="eyebrow"><ShieldCheck :size="13" /> Dating moderation</span>
          <h2>Moderator dashboard</h2>
          <p class="muted">
            Reports, selected messages and evidence are sealed to active moderators only. Moderators cannot decrypt
            match messages outside reports; reporter identity is never disclosed to the reported member.
          </p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" :disabled="casesLoading || appealsLoading" @click="refreshCurrent">
          <RefreshCw :size="14" :class="{ spin: casesLoading || appealsLoading }" /> Refresh
        </button>
      </div>

      <div class="mod-tabs" role="tablist">
        <button type="button" class="mod-tab" :class="{ active: activeSub === 'reports' }" @click="selectSub('reports')">
          <Flag :size="15" /> Reports
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeSub === 'appeals' }" @click="selectSub('appeals')">
          <Scale :size="15" /> Appeals
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeSub === 'governance' }" @click="selectSub('governance')">
          <Users :size="15" /> Governance
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeSub === 'audit' }" @click="selectSub('audit')">
          <FileText :size="15" /> Audit log
        </button>
      </div>

      <div v-if="actionError" class="mod-error" data-testid="dating-moderation-error">
        <TriangleExclamationPoint :size="15" /> {{ actionError }}
      </div>
      <div v-if="actionSuccess" class="mod-success" data-testid="dating-moderation-success">
        <Check :size="15" /> {{ actionSuccess }}
      </div>

      <!-- Reports -->
      <div v-if="activeSub === 'reports'" class="reports-layout">
        <aside class="cases-pane panel">
          <div class="filters">
            <div class="field">
              <label class="field-label" for="mod-filter-status">Status</label>
              <select id="mod-filter-status" v-model="filters.status" class="select" @change="loadCases">
                <option value="all">All statuses</option>
                <option v-for="s in DATING_REPORT_STATUSES" :key="s" :value="s">{{ DATING_REPORT_STATUS_LABELS[s] }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="mod-filter-category">Category</label>
              <select id="mod-filter-category" v-model="filters.category" class="select" @change="loadCases">
                <option value="all">All categories</option>
                <option v-for="cat in DATING_REPORT_CATEGORIES" :key="cat" :value="cat">
                  {{ DATING_REPORT_CATEGORY_LABELS[cat] }}
                </option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="mod-filter-assigned">Assignment</label>
              <select id="mod-filter-assigned" v-model="filters.assigned" class="select" @change="loadCases">
                <option value="all">All cases</option>
                <option value="me">Assigned to me</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </div>
            <label class="check-line">
              <input v-model="filters.openOnly" type="checkbox" @change="loadCases" /> Open cases only
            </label>
          </div>
          <div class="case-list-head">
            <strong>{{ cases.length }} case{{ cases.length === 1 ? '' : 's' }}</strong>
          </div>
          <div v-if="caseError" class="mod-error"><TriangleExclamationPoint :size="14" /> {{ caseError }}</div>
          <div v-if="casesLoading && !cases.length" class="case-empty">
            <LoaderCircle :size="18" class="spin" /> Loading sealed reports…
          </div>
          <div v-else-if="!cases.length" class="case-empty">
            <Flag :size="18" /> No reports match these filters.
          </div>
          <div v-else class="case-list" data-testid="dating-moderation-case-list">
            <button
              v-for="c in cases"
              :key="c.reportId"
              type="button"
              class="case-item"
              :class="{ active: c.reportId === selectedReportId }"
              data-testid="dating-moderation-case-item"
              @click="selectedReportId = c.reportId"
            >
              <span class="case-item-top">
                <strong>{{ c.categoryLabel }}</strong>
                <span class="badge" :class="c.status.startsWith('resolved_') ? 'badge-green' : 'badge-amber'">
                  {{ c.statusLabel }}
                </span>
              </span>
              <span class="case-item-sub">
                Target {{ shortHex(c.targetPubkey) }} · {{ formatWhen(c.createdAt) }}
              </span>
            </button>
          </div>
        </aside>

        <section v-if="selectedCase" class="case-detail panel" data-testid="dating-moderation-case-detail">
          <header class="case-head">
            <div>
              <h3>{{ selectedCase.categoryLabel }}</h3>
              <span class="muted small">
                Case {{ selectedCase.reportId }} · {{ formatWhen(selectedCase.createdAt) }} · Reporter
                {{ shortHex(selectedCase.reporterPubkey) }} (never shared with target)
              </span>
            </div>
            <span class="badge badge-amber">{{ selectedCase.statusLabel }}</span>
          </header>

          <div v-if="selectedCase.possibleCoordinatedReporting" class="warn-banner">
            <TriangleExclamationPoint :size="15" />
            {{ selectedCase.reportCount24h }} reports against this member in 24h — possible coordinated reporting; do
            not act on volume alone.
          </div>

          <div class="case-grid">
            <div class="case-block">
              <h4>Report description</h4>
              <p class="report-text">{{ selectedCase.description }}</p>
              <p v-if="selectedCase.context" class="muted small"><strong>Context:</strong> {{ selectedCase.context }}</p>
              <p v-if="selectedCase.matchId" class="muted small mono">Match: {{ selectedCase.matchId }}</p>
            </div>

            <div class="case-block">
              <h4>Target profile &amp; enforcement</h4>
              <div class="target-line">
                <strong>{{ selectedCase.targetProfile?.displayName ?? 'Profile unavailable or hidden' }}</strong>
                <span v-if="selectedCase.targetProfile" class="muted small">
                  · {{ selectedCase.targetProfile.age ?? '—' }} · {{ selectedCase.targetProfile.locationLabel || 'no location' }}
                </span>
              </div>
              <p v-if="selectedCase.targetProfile?.bio" class="muted small target-bio">{{ selectedCase.targetProfile.bio }}</p>
              <div class="enforcement-badges">
                <span class="badge" :class="selectedCase.targetEnforcement?.removed ? 'badge-red' : 'badge-green'">
                  {{ selectedCase.targetEnforcement?.removed ? 'Removed permanently' : 'Not removed' }}
                </span>
                <span class="badge" :class="selectedCase.targetEnforcement?.suspended ? 'badge-red' : 'badge-green'">
                  {{
                    selectedCase.targetEnforcement?.suspended
                      ? `Suspended (${remainingLabel(selectedCase.targetEnforcement.suspensionExpiresAt)})`
                      : 'Not suspended'
                  }}
                </span>
                <span class="badge" :class="selectedCase.targetEnforcement?.restricted ? 'badge-red' : 'badge-green'">
                  {{
                    selectedCase.targetEnforcement?.restricted
                      ? `Restricted (${remainingLabel(selectedCase.targetEnforcement.restrictionExpiresAt)})`
                      : 'Not restricted'
                  }}
                </span>
                <span class="badge badge-amber">Warnings: {{ selectedCase.targetEnforcement?.warningCount ?? 0 }}</span>
                <span class="badge">Reports 24h: {{ selectedCase.reportCount24h }}</span>
              </div>
              <p class="muted small mono">Target pubkey: {{ shortHex(selectedCase.targetPubkey) }}</p>
            </div>
          </div>

          <div v-if="selectedCase.selectedMessages.length" class="case-block">
            <h4>Selected messages (encrypted in report envelope: {{ selectedCase.selectedMessages.length }})</h4>
            <div class="selected-messages">
              <div v-for="m in selectedCase.selectedMessages" :key="m.id" class="selected-message">
                <span class="muted small">{{ shortHex(m.fromPubkey) }} · {{ formatWhen(m.createdAt) }}</span>
                <p>{{ m.text || '[image attachment]' }}</p>
              </div>
            </div>
          </div>

          <div class="case-block">
            <h4>Evidence ({{ selectedCase.files.length }})</h4>
            <p class="muted small">
              Retention until {{ formatWhen(selectedCase.evidenceRetentionUntil) }}
              <span v-if="selectedCase.evidenceExpired" class="badge badge-red">Expired</span>
            </p>
            <div v-if="selectedCase.files.length" class="evidence-list">
              <button
                v-for="file in selectedCase.files"
                :key="file.id"
                type="button"
                class="btn btn-outline btn-sm"
                :disabled="evidenceLoadingId === file.id || selectedCase.evidenceExpired"
                @click="viewEvidence(selectedCase.reportId, file.id)"
              >
                <LoaderCircle v-if="evidenceLoadingId === file.id" :size="13" class="spin" />
                <FileText v-else :size="13" />
                {{ file.name }} · {{ Math.round(file.size / 1024) }} KB
              </button>
            </div>
            <p v-else class="muted small">No evidence files attached.</p>
            <div v-if="evidenceError" class="mod-error"><TriangleExclamationPoint :size="14" /> {{ evidenceError }}</div>
            <div v-if="evidencePreview" class="evidence-viewer">
              <div class="evidence-viewer-head">
                <strong>{{ evidencePreview.name }}</strong>
                <a class="btn btn-soft btn-sm" :href="evidencePreview.dataUrl" :download="evidencePreview.name">
                  Download
                </a>
              </div>
              <img v-if="evidencePreview.mime.startsWith('image/')" :src="evidencePreview.dataUrl" :alt="evidencePreview.name" />
            </div>
          </div>

          <div class="case-block">
            <h4>Record moderation decision / action</h4>
            <div class="field">
              <label class="field-label" for="mod-decision-reason">Reason (required for decisions, written to audit trail)</label>
              <textarea
                id="mod-decision-reason"
                v-model="decisionReason"
                class="textarea"
                rows="2"
                maxlength="2000"
                placeholder="Explain the decision with reference to the policy and evidence."
                data-testid="dating-moderation-reason"
              ></textarea>
            </div>
            <div class="action-grid">
              <button type="button" class="btn btn-outline btn-sm" :disabled="actionBusy" data-testid="dating-mod-assign" @click="assignToMe">
                <UserCheck :size="13" /> Assign to me
              </button>
              <button type="button" class="btn btn-outline btn-sm" :disabled="actionBusy" @click="requestInfo">
                Request info
              </button>
              <button type="button" class="btn btn-outline btn-sm" :disabled="actionBusy" data-testid="dating-mod-dismiss" @click="dismiss">
                Dismiss — no violation
              </button>
              <button type="button" class="btn btn-soft btn-sm" :disabled="actionBusy" data-testid="dating-mod-warning" @click="warn">
                Issue warning
              </button>
              <button type="button" class="btn btn-danger btn-sm" :disabled="actionBusy" data-testid="dating-mod-suspend" @click="suspend">
                Suspend temporarily
              </button>
              <button type="button" class="btn btn-danger btn-sm" :disabled="actionBusy" data-testid="dating-mod-remove" @click="removeProfile">
                Remove permanently
              </button>
              <button type="button" class="btn btn-danger btn-sm" :disabled="actionBusy" data-testid="dating-mod-restrict" @click="restrict">
                Restrict repeat offender
              </button>
              <button type="button" class="btn btn-outline btn-sm" :disabled="actionBusy" data-testid="dating-mod-reopen" @click="reopen">
                Reopen
              </button>
            </div>
            <div class="duration-row">
              <div class="field">
                <label class="field-label" for="mod-suspend-hours">Suspension duration (hours)</label>
                <select id="mod-suspend-hours" v-model.number="suspendHours" class="select">
                  <option :value="2">2 hours</option>
                  <option :value="24">24 hours</option>
                  <option :value="72">3 days</option>
                  <option :value="168">7 days</option>
                  <option :value="720">30 days</option>
                </select>
              </div>
              <div class="field">
                <label class="field-label" for="mod-restrict-hours">Restriction duration (hours)</label>
                <select id="mod-restrict-hours" v-model.number="restrictHours" class="select" :disabled="restrictionPermanent">
                  <option :value="24">24 hours</option>
                  <option :value="72">3 days</option>
                  <option :value="168">7 days</option>
                  <option :value="720">30 days</option>
                </select>
              </div>
              <label class="check-line">
                <input v-model="restrictionPermanent" type="checkbox" /> Permanent restriction
              </label>
            </div>
            <p class="field-hint">
              Suspensions automatically end at their signed expiresAt; expiry is enforced by every Dating client.
              Permanent removal and restrictions are only reversed by an appeal decision.
            </p>
          </div>

          <div class="case-block">
            <h4>Internal moderator notes (sealed, never shown to reporter or target)</h4>
            <div class="note-composer">
              <textarea
                v-model="noteText"
                class="textarea"
                rows="2"
                placeholder="Add an internal note for the moderation team…"
                data-testid="dating-mod-note-input"
              ></textarea>
              <button type="button" class="btn btn-soft btn-sm" :disabled="noteBusy || !noteText.trim()" data-testid="dating-mod-note-add" @click="addNote">
                Add note
              </button>
            </div>
            <div v-if="selectedCase.internalNotes.length" class="notes-list">
              <div v-for="note in selectedCase.internalNotes" :key="note.noteId" class="note-item">
                <span class="muted small">{{ shortHex(note.moderatorPubkey) }} · {{ formatWhen(note.createdAt) }}</span>
                <p>{{ note.text }}</p>
              </div>
            </div>
            <p v-else class="muted small">No internal notes yet.</p>
          </div>

          <div class="case-block">
            <h4>Appeals for this case ({{ selectedCase.appeals.length }})</h4>
            <div v-if="!selectedCase.appeals.length" class="muted small">No appeals filed for this case.</div>
            <div v-for="appeal in selectedCase.appeals" :key="appeal.appealId" class="appeal-card">
              <div class="appeal-head">
                <strong>Appeal {{ appeal.appealId }}</strong>
                <span class="badge" :class="appeal.status === 'decided' ? 'badge-green' : 'badge-amber'">{{ appeal.status }}</span>
              </div>
              <p class="small muted">
                Appellant {{ shortHex(appeal.appellantPubkey) }} · original moderator {{ shortHex(appeal.originalModeratorPubkey) }}
                · decision {{ shortHex(appeal.targetDecisionEventId) }}
              </p>
              <p class="report-text">{{ appeal.explanation }}</p>
              <div v-if="appeal.outcome" class="muted small">
                Outcome: <strong>{{ appeal.outcome }}</strong> by {{ shortHex(appeal.reviewerPubkey) }} · {{ formatWhen(appeal.decidedAt) }}.
                {{ appeal.outcomeReason }}
              </div>
            </div>
          </div>
        </section>
        <aside v-else class="case-detail panel case-placeholder">
          <Flag :size="22" />
          <p>Select a report case to review its sealed details, evidence and moderation actions.</p>
        </aside>
      </div>

      <!-- Appeals -->
      <div v-if="activeSub === 'appeals'" class="appeals-layout">
        <div v-if="appealsError" class="mod-error"><TriangleExclamationPoint :size="15" /> {{ appealsError }}</div>
        <div v-if="appealsLoading && !appeals.length" class="case-empty panel">
          <LoaderCircle :size="18" class="spin" /> Loading sealed appeals…
        </div>
        <div v-else-if="!appeals.length" class="case-empty panel">
          <Scale :size="20" /> No appeals are currently visible to your moderator key.
        </div>
        <article v-for="appeal in appeals" :key="appeal.appealId" class="appeal-panel panel" data-testid="dating-moderation-appeal">
          <header class="appeal-head">
            <div>
              <h3>Appeal {{ appeal.appealId }}</h3>
              <span class="muted small">
                Appellant {{ shortHex(appeal.appellantPubkey) }} · filed {{ formatWhen(appeal.createdAt) }} · original
                action <strong>{{ appeal.originalAction ?? 'unknown' }}</strong> by {{ shortHex(appeal.originalModeratorPubkey) }}
              </span>
            </div>
            <span class="badge" :class="appeal.status === 'decided' ? 'badge-green' : 'badge-amber'">{{ appeal.status }}</span>
          </header>
          <p class="report-text">{{ appeal.explanation }}</p>
          <p class="muted small mono">Decision event: {{ appeal.targetDecisionEventId }}</p>

          <div v-if="appeal.files.length" class="appeal-files">
            <span class="field-label">Appeal evidence files: {{ appeal.files.length }}</span>
            <p class="muted small">Appeal evidence is sealed with the appeal envelope for active moderators.</p>
          </div>

          <div v-if="appeal.status === 'decided'" class="decision-done">
            <strong>Outcome: {{ appeal.outcome }}</strong> · reviewer {{ shortHex(appeal.reviewerPubkey) }} ·
            {{ formatWhen(appeal.decidedAt) }}
            <p>{{ appeal.outcomeReason }}</p>
          </div>
          <div v-else class="appeal-review">
            <p v-if="appeal.originalModeratorPubkey === me" class="warn-banner">
              <Info :size="15" /> You issued the original decision. Where another active moderator exists, they must
              review the appeal; the reducer rejects a same-moderator decision in that case.
            </p>
            <div class="appeal-review-row">
              <button
                v-if="appeal.status === 'pending'"
                type="button"
                class="btn btn-soft btn-sm"
                :disabled="actionBusy"
                data-testid="dating-appeal-claim"
                @click="claimAppeal(appeal)"
              >
                Claim for review
              </button>
              <template v-if="appeal.status === 'under_review'">
                <select
                  v-model="appealDraft(appeal.appealId).decision"
                  class="select appeal-decision-select"
                  aria-label="Appeal outcome"
                  data-testid="dating-appeal-decision"
                >
                  <option value="upheld">Uphold original decision</option>
                  <option value="overturned">Overturn and undo enforcement</option>
                  <option value="modified">Modify expiry (suspensions/restrictions)</option>
                </select>
                <input
                  v-if="appealDraft(appeal.appealId).decision === 'modified'"
                  v-model="appealDraft(appeal.appealId).expiryLocal"
                  type="datetime-local"
                  class="input appeal-expiry-input"
                  aria-label="New expiry"
                />
              </template>
            </div>
            <template v-if="appeal.status === 'under_review'">
              <textarea
                v-model="appealDraft(appeal.appealId).reason"
                class="textarea"
                rows="2"
                placeholder="Written appeal decision reason (required)"
                data-testid="dating-appeal-reason"
              ></textarea>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                :disabled="actionBusy"
                data-testid="dating-appeal-submit"
                @click="submitAppealReview(appeal)"
              >
                Submit appeal decision
              </button>
            </template>
          </div>
        </article>
      </div>

      <!-- Governance -->
      <div v-if="activeSub === 'governance'" class="governance-layout">
        <div class="panel governance-card">
          <h3><Users :size="17" /> Governance roots</h3>
          <p class="field-hint">
            Governance roots are configured locally/environmentally as the platform trust anchor. Only root-signed
            kind-30095 governance events can add or remove Dating moderators.
          </p>
          <div class="key-list">
            <span v-for="root in roots" :key="root" class="mono key-chip">{{ root }}</span>
          </div>
          <p v-if="!isRoot" class="muted small">Your identity is not a governance root; moderator list changes are read-only here.</p>
        </div>

        <div class="panel governance-card">
          <h3>Active moderators ({{ activeModerators.length }})</h3>
          <p class="muted small">
            Latest governance event:
            <template v-if="governanceInfo">
              sequence #{{ governanceInfo.payload.sequence }} · updated {{ formatWhen(governanceInfo.payload.updatedAt) }}
            </template>
            <template v-else>none published yet — governance roots act as initial moderators.</template>
          </p>
          <div v-if="governanceError" class="mod-error"><TriangleExclamationPoint :size="14" /> {{ governanceError }}</div>
          <div class="moderator-list">
            <div v-for="mod in activeModerators" :key="mod" class="moderator-row">
              <span class="mono">{{ mod }}</span>
              <span class="badge" :class="roots.includes(mod) ? 'badge-violet' : 'badge-green'">
                {{ roots.includes(mod) ? 'Root' : 'Moderator' }}
              </span>
              <button
                v-if="isRoot && !roots.includes(mod)"
                type="button"
                class="btn btn-danger btn-sm"
                :disabled="governanceBusy"
                data-testid="dating-mod-remove-moderator"
                @click="removeModerator(mod)"
              >
                <UserMinus :size="13" /> Remove
              </button>
            </div>
          </div>
          <div v-if="isRoot" class="add-moderator-row">
            <input
              v-model="newModeratorInput"
              class="input mono"
              placeholder="64-hex moderator public key"
              data-testid="dating-mod-add-input"
            />
            <button type="button" class="btn btn-soft btn-sm" :disabled="governanceBusy || !newModeratorInput.trim()" data-testid="dating-mod-add-moderator" @click="addModerator">
              <UserPlus :size="14" /> Add moderator
            </button>
          </div>
          <p class="field-hint">
            Removing a moderator takes effect immediately: every protected local API call re-checks the latest
            governance event and rejects actions signed after removal.
          </p>
        </div>
      </div>

      <!-- Audit -->
      <div v-if="activeSub === 'audit'" class="audit-layout panel">
        <h3><FileText :size="17" /> Signed moderation audit trail</h3>
        <p class="muted small">
          Every moderation action is an immutable signed event. Decisions are never edited or deleted; appeals are
          appended separately and preserve the original decision.
        </p>
        <div v-if="!auditLog.length" class="case-empty">No moderation actions have been published yet.</div>
        <div v-else class="audit-list" data-testid="dating-moderation-audit">
          <div v-for="entry in auditLog" :key="entry.eventId" class="audit-row">
            <span class="badge" :class="actionTone(entry.action)">{{ entry.action }}</span>
            <div class="audit-copy">
              <strong>{{ shortHex(entry.actorPubkey) }} · {{ formatWhen(entry.createdAt) }}</strong>
              <p>{{ entry.reason || 'No reason recorded.' }}</p>
              <span class="muted small mono">
                {{ entry.reportId ? `report ${entry.reportId}` : '' }}
                {{ entry.appealId ? ` · appeal ${entry.appealId}` : '' }}
                {{ entry.targetPubkey ? ` · target ${shortHex(entry.targetPubkey)}` : '' }}
                {{ entry.decision ? ` · outcome ${entry.decision}` : '' }}
                {{ entry.expiresAt ? ` · expires ${formatWhen(entry.expiresAt)}` : '' }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.moderation-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.denied {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 42px 24px;
  border-radius: 16px;
  border: 1px solid var(--border);
}
.denied h2 {
  font-size: 21px;
}
.denied p {
  max-width: 520px;
  color: var(--muted);
  font-size: 13.5px;
}
.mod-head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.mod-head h2 {
  font-size: 23px;
  margin: 4px 0 5px;
}
.mod-head p {
  max-width: 760px;
  font-size: 13px;
}
.mod-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
}
.mod-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
}
.mod-tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.04);
}
.mod-tab.active {
  background: rgba(212, 164, 95, 0.16);
  border-color: rgba(212, 164, 95, 0.32);
  color: #f6ead8;
}
.mod-error,
.mod-success {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
}
.mod-error {
  border: 1px solid rgba(217, 122, 108, 0.38);
  background: var(--red-soft);
  color: #f0c6bf;
}
.mod-success {
  border: 1px solid rgba(143, 184, 138, 0.38);
  background: var(--green-soft);
  color: #d6e8d2;
}
.reports-layout {
  display: grid;
  grid-template-columns: minmax(260px, 340px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.cases-pane {
  padding: 14px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
  position: sticky;
  top: 78px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
.filters {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.filters .select {
  padding: 7px 9px;
  font-size: 12.5px;
}
.check-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-soft);
  cursor: pointer;
}
.check-line input {
  accent-color: var(--accent);
}
.case-list-head {
  font-size: 12px;
  color: var(--muted);
  border-top: 1px solid var(--border);
  padding-top: 9px;
}
.case-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.case-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  text-align: left;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  color: var(--text);
}
.case-item:hover {
  border-color: var(--border-strong);
  background: rgba(255, 255, 255, 0.045);
}
.case-item.active {
  border-color: rgba(212, 164, 95, 0.55);
  background: rgba(212, 164, 95, 0.11);
}
.case-item-top {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  align-items: center;
  font-size: 12.5px;
}
.case-item-top .badge {
  height: 20px;
  font-size: 10px;
  padding: 0 6px;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.case-item-sub {
  font-size: 11.5px;
  color: var(--muted);
}
.case-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 18px;
  color: var(--muted);
  font-size: 13px;
  justify-content: center;
  text-align: center;
}
.case-detail {
  padding: 18px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.case-placeholder {
  align-items: center;
  justify-content: center;
  min-height: 220px;
  color: var(--muted);
  text-align: center;
  gap: 8px;
}
.case-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.case-head h3 {
  font-size: 19px;
  margin-bottom: 3px;
}
.case-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.case-block {
  padding: 12px 13px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.018);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.case-block h4 {
  font-size: 12.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent-2);
  font-weight: 700;
}
.report-text {
  font-size: 13.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-soft);
}
.target-line {
  font-size: 14px;
}
.target-bio {
  white-space: pre-wrap;
}
.enforcement-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.selected-messages {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 260px;
  overflow-y: auto;
}
.selected-message {
  padding: 8px 9px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border);
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-word;
}
.evidence-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.evidence-viewer {
  margin-top: 4px;
  border: 1px solid var(--border);
  border-radius: 11px;
  padding: 9px;
  background: rgba(15, 11, 8, 0.45);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.evidence-viewer-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  font-size: 12.5px;
}
.evidence-viewer img {
  max-width: 100%;
  max-height: 360px;
  border-radius: 8px;
  object-fit: contain;
  align-self: flex-start;
}
.action-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.duration-row {
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 10px;
  align-items: end;
}
.duration-row .select {
  padding: 7px 9px;
  font-size: 12.5px;
}
.note-composer {
  display: flex;
  gap: 8px;
  align-items: flex-start;
}
.note-composer .textarea {
  flex: 1;
}
.notes-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.note-item {
  padding: 8px 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  font-size: 12.5px;
  white-space: pre-wrap;
}
.warn-banner {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(224, 179, 109, 0.35);
  background: var(--amber-soft);
  color: #f3d59f;
  font-size: 12.5px;
  line-height: 1.45;
}
.warn-banner svg {
  flex: none;
  margin-top: 2px;
}
.appeal-card {
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.appeal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}
.appeal-head h3 {
  font-size: 18px;
  margin-bottom: 3px;
}
.appeals-layout {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.appeal-panel {
  padding: 16px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.appeal-review {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.appeal-review-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.appeal-decision-select {
  max-width: 250px;
}
.appeal-expiry-input {
  max-width: 210px;
}
.decision-done {
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid rgba(143, 184, 138, 0.3);
  background: var(--green-soft);
  color: #d6e8d2;
  font-size: 13px;
}
.governance-layout {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.governance-card {
  padding: 18px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.governance-card h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17px;
}
.key-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.key-chip {
  font-size: 11.5px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  word-break: break-all;
}
.moderator-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.moderator-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  padding: 8px 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  font-size: 11.5px;
}
.moderator-row .mono {
  flex: 1;
  min-width: 160px;
  word-break: break-all;
}
.add-moderator-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.add-moderator-row .input {
  flex: 1;
  min-width: 190px;
  font-size: 12px;
}
.audit-layout {
  padding: 18px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.audit-layout h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17px;
}
.audit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.audit-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
}
.audit-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 12.5px;
}
.audit-copy p {
  color: var(--text-soft);
  white-space: pre-wrap;
  word-break: break-word;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
@media (max-width: 960px) {
  .reports-layout {
    grid-template-columns: 1fr;
  }
  .cases-pane {
    position: static;
    max-height: none;
  }
  .governance-layout {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 700px) {
  .case-grid {
    grid-template-columns: 1fr;
  }
  .duration-row {
    grid-template-columns: 1fr;
  }
  .note-composer {
    flex-direction: column;
  }
  .moderation-panel {
    font-size: 13px;
  }
}
</style>
