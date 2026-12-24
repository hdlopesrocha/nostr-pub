<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  Clock,
  FileText,
  Flag,
  Info,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  Store,
  TriangleExclamationPoint,
  UserMinus,
  UserPlus,
  Users,
} from '@lucide/vue'
import { platformModerationService, type PlatformReportCase } from '../lib/platformModerationService'
import { ALL_MODERATOR_SCOPES, MODERATOR_SCOPES, type ModeratorScope } from '../lib/datingProtocol'
import { storeBanIsActive, type StorePublishBanState } from '../lib/datingGovernance'
import { PLATFORM_REPORT_CATEGORIES, PLATFORM_REPORT_CATEGORY_LABELS } from '../lib/platformModerationProtocol'
import { socialService } from '../lib/socialService'
import { storeService } from '../lib/storeService'
import { disputeService } from '../lib/disputeService'
import { escrowService } from '../lib/escrowService'
import { nostr } from '../lib/nostr'
import { describeError, toast } from '../lib/ui'

type Tab = 'reports' | 'content' | 'bans' | 'disputes' | 'governance' | 'audit'

const service = platformModerationService
const activeTab = ref<Tab>('reports')
const actionError = ref('')
const actionSuccess = ref('')
const busy = ref('')

const me = computed(() => nostr.pubkey.value?.toLowerCase() ?? '')
const isModerator = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  return !!me.value && service.isModeratorNow(me.value)
})
const governanceStatus = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  return service.governanceStatus()
})
const myScopes = computed(() => {
  void service.moderationRevision.value
  return service.moderatorScopesFor(me.value)
})
const rootsDraft = ref('')
const rootsNotice = ref('')

watch(
  () => service.trustedRoots.value,
  (roots) => {
    if (!rootsDraft.value) rootsDraft.value = roots.join('\n')
  },
  { immediate: true },
)

function shortHex(pk: string | null | undefined): string {
  if (!pk) return '—'
  return pk.length > 16 ? `${pk.slice(0, 8)}…${pk.slice(-4)}` : pk
}

function formatWhen(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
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

function setResult(message: string): void {
  actionError.value = ''
  actionSuccess.value = message
}

function setError(err: unknown): void {
  actionSuccess.value = ''
  actionError.value = describeError(err)
}

// ---------------------------------------------------------------------------
// Setup / bootstrap / roots
// ---------------------------------------------------------------------------

async function saveRoots(): Promise<void> {
  actionError.value = ''
  rootsNotice.value = ''
  busy.value = 'roots'
  try {
    const list = rootsDraft.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
    const normalized = service.configureGovernanceRoots(list)
    rootsDraft.value = normalized.join('\n')
    rootsNotice.value = normalized.length
      ? `Governance roots saved (${normalized.length}). Only root-signed changes are accepted when roots are configured.`
      : 'Root list cleared: open first-run bootstrap mode is active until a first moderator is appointed.'
    toast('Governance roots updated.', 'success')
  } catch (err) {
    rootsNotice.value = describeError(err)
  } finally {
    busy.value = ''
  }
}

async function bootstrapFirstModerator(): Promise<void> {
  const targetInput = newModeratorInput.value.trim()
  busy.value = 'bootstrap'
  try {
    await service.bootstrapFirstModerator(targetInput || undefined)
    newModeratorInput.value = ''
    setResult('First moderator appointed through signed governance; initial setup is now closed.')
    toast('First moderator appointed.', 'success')
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

// ---------------------------------------------------------------------------
// Reports dashboard
// ---------------------------------------------------------------------------

const caseFilter = reactive({
  targetType: 'all',
  status: 'all',
  category: 'all',
  assigned: 'all' as 'all' | 'me' | 'unassigned',
  openOnly: false,
})
const selectedReportId = ref('')
const decisionReason = ref('')
const editFields = reactive({ name: '', description: '', category: '', price: '' })
const noteText = ref('')
const viewingEvidence = ref<{ reportId: string; fileId: string; name: string; mime: string; dataUrl: string } | null>(null)
const evidenceLoading = ref('')

const cases = computed<PlatformReportCase[]>(() => {
  void service.moderationRevision.value
  void service.clock.value
  if (!isModerator.value) return []
  try {
    return service.listCases({
      targetType: caseFilter.targetType,
      status: caseFilter.status,
      category: caseFilter.category,
      assigned: caseFilter.assigned,
      ...(caseFilter.openOnly ? { open: true } : {}),
    })
  } catch {
    return []
  }
})

const selectedCase = computed(() => cases.value.find((c) => c.reportId === selectedReportId.value) ?? null)

watch(
  () => [selectedCase.value?.reportId, caseFilter.targetType, caseFilter.status, caseFilter.category, caseFilter.assigned, caseFilter.openOnly].join('|'),
  () => {
    if (!selectedReportId.value || !cases.value.some((c) => c.reportId === selectedReportId.value)) {
      selectedReportId.value = cases.value[0]?.reportId ?? ''
    }
  },
  { immediate: true },
)

watch(
  () => selectedReportId.value,
  () => {
    decisionReason.value = ''
    noteText.value = ''
    viewingEvidence.value = null
    editFields.name = ''
    editFields.description = ''
    editFields.category = ''
    editFields.price = ''
  },
)

async function refreshModeration(): Promise<void> {
  busy.value = 'refresh'
  actionError.value = ''
  try {
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function runModeration(extra: Record<string, unknown>): Promise<void> {
  const c = selectedCase.value
  if (!c) return
  actionError.value = ''
  actionSuccess.value = ''
  busy.value = 'action'
  try {
    await service.moderate({
      reportId: c.reportId,
      targetType: c.targetType === 'dating' ? 'dating' : c.targetType,
      targetId: c.targetId,
      ...(c.targetPubkey ? { targetPubkey: c.targetPubkey } : {}),
      ...(c.storeAddress ? { storeAddress: c.storeAddress } : {}),
      ...(c.productId ? { productId: c.productId } : {}),
      reason: decisionReason.value.trim() || (extra.action === 'approve' || extra.action === 'assign' ? 'Moderator review' : ''),
      ...extra,
    } as Parameters<typeof service.moderate>[0])
    setResult(`Recorded "${String(extra.action)}" — one authorized moderator decision is final for ordinary moderation.`)
    decisionReason.value = ''
    await service.refreshCases()
    toast(`Moderation action "${String(extra.action)}" recorded.`, 'success')
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

function assignToMe(): Promise<void> {
  return runModeration({ action: 'assign', assignedModeratorPubkey: me.value })
}

function dismissReport(): Promise<void> {
  return runModeration({ action: 'dismiss' })
}

function requestInfo(): Promise<void> {
  return runModeration({ action: 'request-info', reason: decisionReason.value.trim() || 'Please provide additional information.' })
}

function reopenReport(): Promise<void> {
  return runModeration({ action: 'reopen' })
}

function warnTarget(): Promise<void> {
  return runModeration({ action: 'warning' })
}

function suspendTarget(durationHours: number): Promise<void> {
  return runModeration({ action: 'suspend', durationHours })
}

function restrictTarget(durationHours: number): Promise<void> {
  return runModeration({ action: 'restrict', durationHours })
}

function removeTarget(): Promise<void> {
  return runModeration({ action: 'remove' })
}

function approveContent(): Promise<void> {
  return runModeration({ action: 'approve' })
}

function rejectContent(): Promise<void> {
  return runModeration({ action: 'reject' })
}

function restoreContent(): Promise<void> {
  return runModeration({ action: 'restore' })
}

async function editProductFromCase(): Promise<void> {
  const edits: Record<string, string | number> = {}
  if (editFields.name.trim()) edits.name = editFields.name.trim()
  if (editFields.description.trim()) edits.description = editFields.description.trim()
  if (editFields.category.trim()) edits.category = editFields.category.trim()
  if (editFields.price.trim() && Number.isFinite(Number(editFields.price))) edits.price = Number(editFields.price)
  if (!Object.keys(edits).length) {
    setError(new Error('Enter at least one product field to edit.'))
    return
  }
  await runModeration({ action: 'edit', edits })
  editFields.name = ''
  editFields.description = ''
  editFields.category = ''
  editFields.price = ''
}

async function addCaseNote(): Promise<void> {
  const c = selectedCase.value
  if (!c || !noteText.value.trim()) return
  busy.value = 'note'
  actionError.value = ''
  try {
    await service.addModerationNote(c.reportId, noteText.value)
    noteText.value = ''
    await service.refreshCases()
    setResult('Internal note sealed to active moderators. It is never shown to the reporter or target.')
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function viewEvidence(fileId: string): Promise<void> {
  const c = selectedCase.value
  if (!c) return
  evidenceLoading.value = fileId
  actionError.value = ''
  try {
    const res = await service.getEvidenceDataUrl(c.reportId, fileId)
    viewingEvidence.value = { reportId: c.reportId, fileId, ...res }
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    evidenceLoading.value = ''
  }
}

// ---------------------------------------------------------------------------
// Direct content moderation tab
// ---------------------------------------------------------------------------

const contentReason = ref('')
const directEdit = reactive<Record<string, { name: string; description: string; category: string; price: string }>>({})

function editDraft(storeAddress: string, productId: string) {
  const key = `${storeAddress}:${productId}`
  if (!directEdit[key]) directEdit[key] = { name: '', description: '', category: '', price: '' }
  return directEdit[key]
}

const allPosts = computed(() => {
  void service.moderationRevision.value
  void socialService.posts.value.length
  return socialService.allPosts().slice(0, 60)
})

const allStores = computed(() => {
  void service.moderationRevision.value
  void storeService.stores.value.length
  return storeService.stores.value.slice(0, 40)
})

function postState(eventId: string) {
  void service.moderationRevision.value
  return service.contentState('post', eventId)
}

function storeState(address: string) {
  void service.moderationRevision.value
  return service.contentState('store', address)
}

function productState(storeAddress: string, productId: string) {
  void service.moderationRevision.value
  const store = storeService.storeByAddress(storeAddress)
  return store ? service.contentState('product', `${storeAddress.toLowerCase()}#${productId}`) : null
}

async function directModerate(input: Parameters<typeof service.moderate>[0]): Promise<void> {
  actionError.value = ''
  actionSuccess.value = ''
  busy.value = 'direct'
  try {
    await service.moderate(input)
    setResult(`Recorded "${input.action}" for ${input.targetType}. A single authorized moderator decision is final.`)
    await service.refreshCases()
    toast(`Moderation action "${input.action}" recorded.`, 'success')
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

function directReasonOrError(requireReason = true): string {
  const reason = contentReason.value.trim()
  if (requireReason && !reason) {
    setError(new Error('Write a moderation reason above before taking this action.'))
    return ''
  }
  return reason || 'Moderation action'
}

async function moderatePostAction(eventId: string, action: 'approve' | 'reject' | 'remove' | 'restore'): Promise<void> {
  const reason = directReasonOrError(action !== 'approve')
  if (!reason) return
  const post = allPosts.value.find((p) => p.eventId === eventId)
  await directModerate({
    action,
    targetType: 'post',
    targetId: eventId,
    ...(post ? { targetPubkey: post.payload.authorPubkey } : {}),
    reason,
  })
}

async function moderateStoreAction(address: string, action: 'approve' | 'reject' | 'remove' | 'restore'): Promise<void> {
  const reason = directReasonOrError(action !== 'approve')
  if (!reason) return
  const store = storeService.storeByAddress(address)
  await directModerate({
    action,
    targetType: 'store',
    targetId: address,
    storeAddress: address,
    ...(store ? { targetPubkey: store.pubkey } : {}),
    reason,
  })
}

async function moderateProductAction(storeAddress: string, productId: string, action: 'approve' | 'reject' | 'remove' | 'restore' | 'edit'): Promise<void> {
  const reason = directReasonOrError(action !== 'approve')
  if (!reason) return
  const store = storeService.storeByAddress(storeAddress)
  if (action === 'edit') {
    const d = editDraft(storeAddress, productId)
    const edits: Record<string, string | number> = {}
    if (d.name.trim()) edits.name = d.name.trim()
    if (d.description.trim()) edits.description = d.description.trim()
    if (d.category.trim()) edits.category = d.category.trim()
    if (d.price.trim() && Number.isFinite(Number(d.price))) edits.price = Number(d.price)
    if (!Object.keys(edits).length) {
      setError(new Error('Enter at least one product edit field.'))
      return
    }
    await directModerate({ action, targetType: 'product', storeAddress, productId, ...(store ? { targetPubkey: store.pubkey } : {}), edits, reason })
    d.name = ''
    d.description = ''
    d.category = ''
    d.price = ''
    return
  }
  await directModerate({ action, targetType: 'product', storeAddress, productId, ...(store ? { targetPubkey: store.pubkey } : {}), reason })
}

// ---------------------------------------------------------------------------
// Store-specific publishing bans
// ---------------------------------------------------------------------------

const banForm = reactive({
  targetPubkey: '',
  storeAddress: '',
  reason: '',
  durationHours: '',
})
const activeBans = computed<StorePublishBanState[]>(() => {
  void service.moderationRevision.value
  void service.clock.value
  const now = Date.now()
  return Object.values(service.moderationState.value.storeBans)
    .filter((b) => storeBanIsActive(b, now))
    .sort((a, b) => b.updatedAt - a.updatedAt)
})

async function createStoreBan(): Promise<void> {
  actionError.value = ''
  actionSuccess.value = ''
  if (!banForm.targetPubkey.trim() || !banForm.storeAddress.trim() || !banForm.reason.trim()) {
    setError(new Error('Target pubkey, store address and reason are required.'))
    return
  }
  busy.value = 'ban'
  try {
    const hours = banForm.durationHours.trim() ? Number(banForm.durationHours) : undefined
    if (hours !== undefined && (!Number.isFinite(hours) || hours < 1)) throw new Error('Duration must be a positive number of hours (or leave blank for permanent).')
    await service.moderate({
      action: 'store-ban',
      targetType: 'store-publish',
      targetPubkey: banForm.targetPubkey.trim(),
      storeAddress: banForm.storeAddress.trim(),
      targetId: banForm.storeAddress.trim(),
      reason: banForm.reason.trim(),
      ...(hours !== undefined ? { durationHours: hours } : {}),
    })
    setResult('Store-scoped publishing ban recorded. Other stores and unrelated platform features are unaffected.')
    banForm.targetPubkey = ''
    banForm.storeAddress = ''
    banForm.reason = ''
    banForm.durationHours = ''
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function liftStoreBan(ban: StorePublishBanState): Promise<void> {
  busy.value = `unban:${ban.storeAddress}:${ban.targetPubkey}`
  actionError.value = ''
  try {
    await service.moderate({
      action: 'store-unban',
      targetType: 'store-publish',
      targetPubkey: ban.targetPubkey,
      storeAddress: ban.storeAddress,
      targetId: ban.storeAddress,
      reason: 'Store publishing ban lifted by moderator',
    })
    setResult('Store publishing ban lifted; the action is recorded in the audit trail.')
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

function banForSelectedCase(): void {
  const c = selectedCase.value
  if (!c) return
  banForm.targetPubkey = c.targetPubkey ?? (c.targetType === 'profile' ? c.targetId : '')
  banForm.storeAddress = c.storeAddress ?? (c.targetType === 'store' ? c.targetId : '')
  banForm.reason = decisionReason.value.trim()
  activeTab.value = 'bans'
}

// ---------------------------------------------------------------------------
// Disputes / escrow quorum
// ---------------------------------------------------------------------------

const quorumOrderInput = ref('')
const quorumTargetType = ref<'dispute' | 'escrow'>('dispute')
const selectedQuorumOrder = ref('')
const disputeApprovalReason = ref('')

const disputes = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  return disputeService.records.value
})

const selectedQuorum = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  const id = selectedQuorumOrder.value || quorumOrderInput.value.trim()
  if (!id) return null
  try {
    return service.disputeQuorum(quorumTargetType.value, id)
  } catch {
    return null
  }
})

function inspectOrderQuorum(orderId?: string): void {
  const id = orderId ?? quorumOrderInput.value.trim()
  if (!id) return
  selectedQuorumOrder.value = id
  quorumOrderInput.value = id
}

async function approveQuorum(orderId: string, decision: 'release' | 'refund'): Promise<void> {
  actionError.value = ''
  actionSuccess.value = ''
  busy.value = 'quorum'
  try {
    const contract = escrowService.recordFor(orderId)?.contract
    const conflictPubkeys = contract
      ? [contract.buyerPubkey, contract.sellerPubkey, ...(contract.arbitratorPubkey ? [contract.arbitratorPubkey] : [])]
      : []
    const rec = await service.approveDisputeDecision(orderId, decision, disputeApprovalReason.value.trim() || 'Moderator quorum approval', {
      targetType: quorumTargetType.value,
      conflictPubkeys,
    })
    const status = service.disputeQuorum(quorumTargetType.value, orderId)
    setResult(
      status.finalized
        ? `Quorum finalized: ${status.finalizedDecision} (${status.requiredApprovals} approvals from ${status.eligibleModerators.length} eligible moderators). Audit event ${rec.eventId.slice(0, 12)}…`
        : `Approval recorded (${status.counts.release} release / ${status.counts.refund} refund of ${status.requiredApprovals} required; ceil(N/2)).`,
    )
    disputeApprovalReason.value = ''
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

// ---------------------------------------------------------------------------
// Governance (moderators, scopes, suspension/removal)
// ---------------------------------------------------------------------------

const newModeratorInput = ref('')
const newModeratorScopes = ref<ModeratorScope[]>([...ALL_MODERATOR_SCOPES])
const moderatorReason = ref('')

function toggleNewModeratorScope(scope: ModeratorScope): void {
  if (newModeratorScopes.value.includes(scope)) {
    newModeratorScopes.value = newModeratorScopes.value.filter((s) => s !== scope)
  } else {
    newModeratorScopes.value = [...newModeratorScopes.value, scope]
  }
}

async function addModeratorUi(): Promise<void> {
  actionError.value = ''
  actionSuccess.value = ''
  if (!newModeratorInput.value.trim()) {
    setError(new Error('Enter a moderator public key.'))
    return
  }
  if (!newModeratorScopes.value.length) {
    setError(new Error('Choose at least one moderator scope.'))
    return
  }
  busy.value = 'governance'
  try {
    await service.addModerator(newModeratorInput.value.trim(), newModeratorScopes.value)
    setResult('Moderator appointed with selected scopes. Permissions are effective immediately on every protected action.')
    newModeratorInput.value = ''
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function removeModeratorUi(pubkey: string): Promise<void> {
  busy.value = `remove:${pubkey}`
  actionError.value = ''
  try {
    await service.removeModerator(pubkey, moderatorReason.value.trim() || 'Moderator removed')
    setResult('Moderator removed. Their stale session and previous client state no longer grant privileged access.')
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function suspendModeratorUi(pubkey: string): Promise<void> {
  busy.value = `suspend:${pubkey}`
  actionError.value = ''
  try {
    await service.suspendModerator(pubkey, 24, moderatorReason.value.trim() || 'Moderator temporarily suspended')
    setResult('Moderator suspended for 24 hours; eligibility checks exclude suspended moderators immediately.')
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

async function restoreModeratorUi(pubkey: string): Promise<void> {
  busy.value = `restore:${pubkey}`
  actionError.value = ''
  try {
    await service.restoreModerator(pubkey, moderatorReason.value.trim() || 'Moderator restored')
    setResult('Moderator suspension restored.')
    await service.refreshCases()
  } catch (err) {
    setError(err)
  } finally {
    busy.value = ''
  }
}

const moderatorEntries = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  const gov = governanceStatus.value.governance
  const now = Date.now()
  const map = new Map<string, { pubkey: string; scopes: ModeratorScope[]; status: string; addedAt: number; removedAt: number | null; suspendedUntil: number | null; isRoot: boolean }>()
  for (const root of governanceStatus.value.roots) {
    map.set(root, { pubkey: root, scopes: [...ALL_MODERATOR_SCOPES], status: 'root', addedAt: 0, removedAt: null, suspendedUntil: null, isRoot: true })
  }
  for (const entry of gov?.moderators ?? []) {
    const active = (entry.removedAt === null || now < entry.removedAt) &&
      !(entry.suspendedAt !== undefined && entry.suspendedAt !== null && entry.suspendedAt <= now &&
        (entry.suspendedUntil === null || entry.suspendedUntil === undefined || now < entry.suspendedUntil))
    const suspended = entry.suspendedAt !== undefined && entry.suspendedAt !== null && entry.suspendedAt <= now &&
      (entry.suspendedUntil === null || entry.suspendedUntil === undefined || now < entry.suspendedUntil)
    map.set(entry.pubkey, {
      pubkey: entry.pubkey,
      scopes: entry.scopes ?? ['dating'],
      status: entry.removedAt !== null && now >= entry.removedAt ? 'removed' : suspended ? 'suspended' : active ? 'active' : 'inactive',
      addedAt: entry.addedAt,
      removedAt: entry.removedAt,
      suspendedUntil: entry.suspendedUntil ?? null,
      isRoot: governanceStatus.value.roots.includes(entry.pubkey),
    })
  }
  return [...map.values()].sort((a, b) => Number(b.isRoot) - Number(a.isRoot) || a.pubkey.localeCompare(b.pubkey))
})

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

const auditEntries = computed(() => {
  void service.moderationRevision.value
  void service.clock.value
  void service.evidenceAccessLog.value
  if (!isModerator.value) return []
  try {
    return service.auditLog()
  } catch {
    return []
  }
})

const auditFilter = ref('')
const filteredAudit = computed(() => {
  const q = auditFilter.value.trim().toLowerCase()
  if (!q) return auditEntries.value
  return auditEntries.value.filter((e) =>
    [e.action, e.targetType, e.targetId, e.targetPubkey, e.reason, e.actorPubkey, e.decision, e.roleChange, e.kind]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q),
  )
})

// ---------------------------------------------------------------------------
// Affected user status (visible to everyone)
// ---------------------------------------------------------------------------

const myRestrictions = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  return me.value ? service.restrictionsFor(me.value) : null
})
const myDecisions = computed(() => {
  void service.clock.value
  void service.moderationRevision.value
  return me.value ? service.myDecisions(me.value) : []
})
const myReports = computed(() => {
  void service.moderationRevision.value
  void service.clock.value
  return service.myReports()
})
const appealDecisionId = ref('')
const appealText = ref('')
const appealBusy = ref(false)
const appealSuccess = ref('')

async function submitAppealUi(decisionId: string): Promise<void> {
  if (!appealText.value.trim()) {
    setError(new Error('Explain why you are appealing this moderation decision.'))
    return
  }
  appealBusy.value = true
  actionError.value = ''
  try {
    const res = await service.submitAppeal({ targetDecisionEventId: decisionId, explanation: appealText.value })
    appealSuccess.value = `Appeal ${res.appealId} sealed for active moderators.`
    appealDecisionId.value = ''
    appealText.value = ''
    toast('Appeal submitted confidentially.', 'success')
  } catch (err) {
    setError(err)
  } finally {
    appealBusy.value = false
  }
}

onMounted(async () => {
  rootsDraft.value = service.trustedRoots.value.join('\n')
  if (isModerator.value) await service.refreshCases().catch(() => undefined)
})
</script>

<template>
  <div class="moderation-view container" data-testid="moderation-view">
    <section class="mod-hero">
      <div>
        <span class="eyebrow"><ShieldCheck :size="13" /> Platform moderation &amp; governance</span>
        <h1>Moderation &amp; <span class="grad-text">Governance.</span></h1>
        <p class="page-lead">
          Unified 1-of-N content moderation for posts, products, stores, profiles and Dating, with a deliberately separate
          ceil(N/2) moderator quorum for escrow and dispute decisions. All authority is checked against the current signed
          governance state on every action — hiding a button is never the security boundary.
        </p>
        <div class="rule-chips">
          <span class="badge badge-green" data-testid="moderation-rule-content">Content/profile/Dating: 1-of-N — one authorized moderator decides</span>
          <span class="badge badge-amber" data-testid="moderation-rule-quorum">Escrow/disputes: ceil(N/2) active moderator approvals</span>
          <span class="badge badge-violet"><LockKeyhole :size="11" /> Audited &amp; immediate demotion</span>
        </div>
      </div>
      <aside class="panel mod-status-card" data-testid="moderation-status-card">
        <div class="status-row">
          <span class="status-icon"><ShieldCheck :size="16" /></span>
          <div>
            <strong>{{ isModerator ? 'Active moderator' : 'Member' }}</strong>
            <span>
              {{ isModerator ? `Scopes: ${myScopes.length ? myScopes.join(', ') : 'none'}` : 'No active moderator permissions' }}
            </span>
          </div>
        </div>
        <div class="status-row">
          <span class="status-icon"><Users :size="16" /></span>
          <div>
            <strong>{{ governanceStatus.appointedModerators.length }} appointed moderator{{ governanceStatus.appointedModerators.length === 1 ? '' : 's' }}</strong>
            <span>{{ governanceStatus.roots.length }} governance root{{ governanceStatus.roots.length === 1 ? '' : 's' }} · N eligible for quorum depends on scope</span>
          </div>
        </div>
        <div class="status-actions">
          <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'refresh'" @click="refreshModeration">
            <RefreshCw :size="14" :class="{ spin: busy === 'refresh' }" /> Refresh moderation data
          </button>
          <button v-if="!isModerator" type="button" class="btn btn-soft btn-sm" @click="activeTab = 'governance'">Open setup</button>
        </div>
      </aside>
    </section>

    <!-- Setup banner -->
    <section v-if="governanceStatus.setupMode" class="setup-banner panel" data-testid="moderation-setup-banner">
      <div class="setup-copy">
        <span class="badge badge-amber"><Info :size="12" /> Initial setup mode</span>
        <h2>No moderators have been appointed yet</h2>
        <p v-if="governanceStatus.bootstrapAuthority === 'open'">
          No governance root is configured, so first-run bootstrap is open to the first authenticated identity that
          completes the signed bootstrap flow. Concurrent attempts are resolved deterministically to a single winner, and
          bootstrap closes automatically once an active moderator exists. For production deployments, configure a
          trusted governance root below to gate first-moderator setup.
        </p>
        <p v-else>
          A governance root is configured as the deployment setup authority, so the unrestricted first-user bootstrap is
          disabled. A configured root must sign in and appoint the first moderator (or use the root-signed governance flow).
        </p>
        <div class="setup-actions">
          <template v-if="governanceStatus.bootstrapAuthority === 'root'">
            <input
              v-model="newModeratorInput"
              class="input mono setup-input"
              placeholder="First moderator public key (blank = your root identity)"
              data-testid="moderation-bootstrap-pubkey"
            />
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="busy === 'bootstrap' || !governanceStatus.roots.includes(me)"
              data-testid="moderation-bootstrap-btn"
              @click="bootstrapFirstModerator"
            >
              Appoint first moderator (root)
            </button>
            <span v-if="!governanceStatus.roots.includes(me)" class="muted small">Sign in with the configured governance root to complete setup.</span>
          </template>
          <template v-else>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="busy === 'bootstrap'"
              data-testid="moderation-bootstrap-btn"
              @click="bootstrapFirstModerator"
            >
              Claim first moderator (open bootstrap)
            </button>
          </template>
        </div>
      </div>
    </section>
    <section v-else class="setup-done panel" data-testid="moderation-setup-complete">
      <Check :size="16" /> Initial setup complete — {{ governanceStatus.appointedModerators.length }} active appointed moderator(s) govern the platform.
    </section>

    <div v-if="actionError" class="mod-error" data-testid="moderation-error">
      <TriangleExclamationPoint :size="16" /> {{ actionError }}
    </div>
    <div v-if="actionSuccess" class="mod-success" data-testid="moderation-success">
      <Check :size="16" /> {{ actionSuccess }}
    </div>

    <!-- User's own status / restrictions / appeals, available to every identity -->
    <section v-if="myRestrictions" class="panel own-status-card" data-testid="moderation-my-status">
      <div class="own-head">
        <div>
          <h2><Info :size="17" /> My moderation status</h2>
          <p class="muted small">Restrictions are scoped: a store-specific ban does not ban unrelated stores or platform features, and a Dating-only action does not delete your Nostr identity.</p>
        </div>
        <span class="badge" :class="myRestrictions.canPublish ? 'badge-green' : 'badge-red'">
          {{ myRestrictions.canPublish ? 'Publishing allowed' : myRestrictions.blockingReason || 'Publishing restricted' }}
        </span>
      </div>
      <div v-if="myRestrictions.profile.removed || myRestrictions.profile.suspended || myRestrictions.profile.restricted" class="own-grid">
        <div>
          <strong>Profile moderation</strong>
          <p class="small">
            {{ myRestrictions.profile.blockingReason }}
            <template v-if="myRestrictions.profile.suspensionExpiresAt"> · ends {{ formatWhen(myRestrictions.profile.suspensionExpiresAt) }}</template>
            <template v-if="myRestrictions.profile.restrictionExpiresAt"> · restriction ends {{ formatWhen(myRestrictions.profile.restrictionExpiresAt) }}</template>
          </p>
          <p class="small muted">Warnings: {{ myRestrictions.profile.warningCount }}. Your underlying Nostr identity and unrelated account data are not deleted.</p>
        </div>
      </div>
      <div v-if="myRestrictions.storeBans.length" class="own-bans">
        <strong>Store-specific publishing bans</strong>
        <div v-for="ban in myRestrictions.storeBans" :key="`${ban.storeAddress}:${ban.targetPubkey}`" class="own-ban-row">
          <span class="mono small">{{ ban.storeAddress }}</span>
          <span class="small">{{ ban.reason }} · {{ ban.expiresAt ? `expires ${formatWhen(ban.expiresAt)}` : 'permanent' }} · other stores unaffected · to appeal, submit an appeal or report with this store address and reason for active moderators</span>
        </div>
      </div>
      <div v-if="myDecisions.length" class="own-decisions">
        <strong>Moderation decisions affecting you</strong>
        <div v-for="d in myDecisions" :key="d.eventId" class="own-decision-row" :data-testid="`moderation-my-decision-${d.eventId.slice(0, 8)}`">
          <div>
            <span class="badge" :class="d.action === 'warning' ? 'badge-amber' : 'badge-red'">{{ d.action }}</span>
            <span class="small"> {{ d.targetType }} · {{ formatWhen(d.createdAt) }} · {{ d.reason }}</span>
            <span v-if="d.expiresAt" class="small muted"> · expires {{ formatWhen(d.expiresAt) }}</span>
            <span v-if="d.overturned" class="badge badge-green">overturned</span>
          </div>
          <button
            v-if="!d.overturned && d.targetType === 'profile'"
            type="button"
            class="btn btn-outline btn-sm"
            data-testid="moderation-start-appeal"
            @click="appealDecisionId = d.eventId"
          >
            Appeal
          </button>
        </div>
      </div>
      <div v-if="appealDecisionId" class="appeal-box" data-testid="moderation-appeal-form">
        <label class="field-label" for="mod-appeal-text">Explain your appeal (decision {{ shortHex(appealDecisionId) }})</label>
        <textarea id="mod-appeal-text" v-model="appealText" class="textarea" rows="2" maxlength="3000" data-testid="moderation-appeal-text"></textarea>
        <div class="row-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="appealBusy || !appealText.trim()" data-testid="moderation-submit-appeal" @click="submitAppealUi(appealDecisionId)">
            {{ appealBusy ? 'Sealing…' : 'Submit confidential appeal' }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="appealDecisionId = ''">Cancel</button>
        </div>
      </div>
      <div v-if="appealSuccess" class="mod-success"><Check :size="14" /> {{ appealSuccess }}</div>
      <div v-if="myReports.length" class="own-reports">
        <strong>My reports</strong>
        <div v-for="r in myReports" :key="r.reportId" class="own-report-row">
          <span class="small">{{ r.categoryLabel }} · {{ r.targetType }} {{ shortHex(r.targetId) }}</span>
          <span class="badge" :class="r.status.startsWith('resolved') ? 'badge-green' : 'badge-amber'">{{ r.statusLabel }}</span>
        </div>
      </div>
    </section>

    <template v-if="isModerator">
      <nav class="mod-tabs" aria-label="Moderation sections">
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'reports' }" data-testid="moderation-tab-reports" @click="activeTab = 'reports'">
          <Flag :size="15" /> Reports <span class="count-pill">{{ cases.length }}</span>
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'content' }" data-testid="moderation-tab-content" @click="activeTab = 'content'">
          <FileText :size="15" /> Posts, stores &amp; products
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'bans' }" data-testid="moderation-tab-bans" @click="activeTab = 'bans'">
          <Store :size="15" /> Store publishing bans <span v-if="activeBans.length" class="count-pill">{{ activeBans.length }}</span>
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'disputes' }" data-testid="moderation-tab-disputes" @click="activeTab = 'disputes'">
          <Scale :size="15" /> Escrow &amp; disputes (ceil(N/2))
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'governance' }" data-testid="moderation-tab-governance" @click="activeTab = 'governance'">
          <Users :size="15" /> Governance
        </button>
        <button type="button" class="mod-tab" :class="{ active: activeTab === 'audit' }" data-testid="moderation-tab-audit" @click="activeTab = 'audit'">
          <Clock :size="15" /> Audit history
        </button>
      </nav>

      <!-- Reports -->
      <section v-if="activeTab === 'reports'" class="mod-section reports-layout" data-testid="moderation-reports">
        <aside class="panel cases-pane">
          <div class="filters-grid">
            <div class="field">
              <label class="field-label" for="mod-case-target">Target</label>
              <select id="mod-case-target" v-model="caseFilter.targetType" class="select" data-testid="moderation-filter-target">
                <option value="all">All targets</option>
                <option value="post">Posts</option>
                <option value="store">Stores</option>
                <option value="product">Products</option>
                <option value="profile">Profiles</option>
                <option value="dating">Dating</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="mod-case-status">Status</label>
              <select id="mod-case-status" v-model="caseFilter.status" class="select">
                <option value="all">All statuses</option>
                <option value="pending">Pending</option>
                <option value="under_review">Under review</option>
                <option value="resolved_no_violation">Resolved — no violation</option>
                <option value="resolved_profile_removed">Resolved — rejected/removed</option>
                <option value="resolved_warning_issued">Resolved — warning issued</option>
                <option value="resolved_temporary_suspension">Resolved — suspension</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="mod-case-category">Category</label>
              <select id="mod-case-category" v-model="caseFilter.category" class="select">
                <option value="all">All categories</option>
                <option v-for="cat in PLATFORM_REPORT_CATEGORIES" :key="cat" :value="cat">{{ PLATFORM_REPORT_CATEGORY_LABELS[cat] }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="mod-case-assigned">Assignment</label>
              <select id="mod-case-assigned" v-model="caseFilter.assigned" class="select">
                <option value="all">All</option>
                <option value="me">Assigned to me</option>
                <option value="unassigned">Unassigned</option>
              </select>
            </div>
            <label class="check-line"><input v-model="caseFilter.openOnly" type="checkbox" /> Open only</label>
          </div>
          <div class="case-list-head">{{ cases.length }} case{{ cases.length === 1 ? '' : 's' }}</div>
          <div v-if="!cases.length" class="empty-box">
            <Flag :size="18" /> No reports match these filters. Legacy public NIP-56 reports and sealed platform/Dating reports appear here when relevant to your scopes.
          </div>
          <div v-else class="case-list" data-testid="moderation-case-list">
            <button
              v-for="c in cases"
              :key="c.reportId"
              type="button"
              class="case-item"
              :class="{ active: c.reportId === selectedReportId }"
              data-testid="moderation-case-item"
              @click="selectedReportId = c.reportId"
            >
              <span class="case-item-top">
                <strong>{{ c.categoryLabel }}</strong>
                <span class="badge" :class="c.status.startsWith('resolved') ? 'badge-green' : 'badge-amber'">{{ c.statusLabel }}</span>
              </span>
              <span class="case-item-sub">{{ c.targetType }} · {{ shortHex(c.targetId) }} · {{ formatWhen(c.createdAt) }}</span>
              <span class="case-item-sub">{{ c.legacyPublic ? 'Legacy public report (kind 1984)' : 'Sealed report — moderator-only' }}</span>
            </button>
          </div>
        </aside>

        <section v-if="selectedCase" class="panel case-detail" data-testid="moderation-case-detail">
          <header class="case-head">
            <div>
              <h2>{{ selectedCase.categoryLabel }}</h2>
              <span class="muted small">
                Case {{ selectedCase.reportId }} · {{ formatWhen(selectedCase.createdAt) }} · Reporter {{ shortHex(selectedCase.reporterPubkey) }}
                (confidential from reported party) · {{ selectedCase.legacyPublic ? 'public legacy report' : 'Sealed report — moderator-only' }}
              </span>
            </div>
            <span class="badge badge-amber">{{ selectedCase.statusLabel }}</span>
          </header>

          <div v-if="selectedCase.possibleCoordinatedReporting" class="warn-banner">
            <TriangleExclamationPoint :size="15" /> {{ selectedCase.reportCount24h }} reports against this target in 24h — possible coordinated reporting; never act on volume alone.
          </div>

          <div class="case-grid">
            <div class="case-block">
              <h3>Report description</h3>
              <p class="report-text">{{ selectedCase.description }}</p>
              <p v-if="selectedCase.context" class="muted small"><strong>Context:</strong> {{ selectedCase.context }}</p>
              <p class="small mono">target: {{ selectedCase.targetType }} · {{ selectedCase.targetId }}</p>
              <p v-if="selectedCase.targetPubkey" class="small mono">author/target pubkey: {{ shortHex(selectedCase.targetPubkey) }}</p>
              <div class="row-actions">
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-case-assign" @click="assignToMe">Assign to me</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-case-request-info" @click="requestInfo">Request info</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-case-dismiss" @click="dismissReport">Dismiss</button>
                <button type="button" class="btn btn-ghost btn-sm" :disabled="busy === 'action'" data-testid="moderation-case-reopen" @click="reopenReport">Reopen</button>
              </div>
            </div>

            <div class="case-block">
              <h3>Target state</h3>
              <div v-if="selectedCase.contentState" class="state-line">
                <span class="badge" :class="selectedCase.contentState.hidden ? 'badge-red' : 'badge-green'">
                  {{ selectedCase.contentState.hidden ? 'Hidden from public' : 'Visible' }} · {{ selectedCase.contentState.status }}
                </span>
                <span class="muted small">Content moderation is 1-of-N: one active moderator decision is final.</span>
              </div>
              <div v-if="selectedCase.targetProfileEnforcement?.removed || selectedCase.targetProfileEnforcement?.suspended || selectedCase.targetProfileEnforcement?.restricted" class="state-line">
                <span class="badge badge-red">{{ selectedCase.targetProfileEnforcement.blockingReason }}</span>
                <span class="muted small">Warnings: {{ selectedCase.targetProfileEnforcement.warningCount }}</span>
              </div>
              <div v-if="selectedCase.files.length" class="case-block-inner">
                <h4>Evidence ({{ selectedCase.files.length }}) · retention until {{ formatWhen(selectedCase.evidenceRetentionUntil) }}</h4>
                <p v-if="selectedCase.evidenceExpired" class="badge badge-red">Retention expired</p>
                <div class="evidence-list">
                  <button
                    v-for="file in selectedCase.files"
                    :key="file.id"
                    type="button"
                    class="btn btn-outline btn-sm"
                    :disabled="selectedCase.evidenceExpired || evidenceLoading === file.id"
                    :data-testid="`moderation-evidence-${file.id}`"
                    @click="viewEvidence(file.id)"
                  >
                    <LoaderCircle v-if="evidenceLoading === file.id" :size="13" class="spin" />
                    <FileText v-else :size="13" />
                    {{ file.name }}
                  </button>
                </div>
                <p class="muted small">Evidence access is limited to active moderators with the relevant scope and recorded in the audit log. Only content voluntarily attached to this report is available.</p>
              </div>
              <div v-if="viewingEvidence" class="evidence-viewer">
                <div class="evidence-viewer-head">
                  <strong>{{ viewingEvidence.name }}</strong>
                  <a class="btn btn-soft btn-sm" :href="viewingEvidence.dataUrl" :download="viewingEvidence.name">Download</a>
                </div>
                <img v-if="viewingEvidence.mime.startsWith('image/')" :src="viewingEvidence.dataUrl" :alt="viewingEvidence.name" />
              </div>
            </div>
          </div>

          <div v-if="selectedCase.selectedMessages.length" class="case-block">
            <h3>Voluntarily submitted evidence messages ({{ selectedCase.selectedMessages.length }})</h3>
            <div class="selected-messages">
              <div v-for="m in selectedCase.selectedMessages" :key="m.id" class="selected-message">
                <span class="muted small">{{ shortHex(m.fromPubkey) }} · {{ formatWhen(m.createdAt) }}</span>
                <p>{{ m.text }}</p>
              </div>
            </div>
          </div>

          <div class="case-block">
            <h3>Record moderation decision (1-of-N ordinary moderation)</h3>
            <div class="field">
              <label class="field-label" for="moderation-decision-reason">Reason (recorded in the audit trail)</label>
              <textarea
                id="moderation-decision-reason"
                v-model="decisionReason"
                class="textarea"
                rows="2"
                maxlength="2000"
                placeholder="Explain the decision with reference to policy and evidence."
                data-testid="moderation-reason"
              ></textarea>
            </div>

            <template v-if="selectedCase.targetType === 'post'">
              <div class="row-actions">
                <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'action'" data-testid="moderation-approve-content" @click="approveContent">Approve post</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-reject-content" @click="rejectContent">Reject post</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-remove-content" @click="removeTarget">Remove post</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-restore-content" @click="restoreContent">Restore post</button>
              </div>
            </template>
            <template v-else-if="selectedCase.targetType === 'store' || selectedCase.targetType === 'product'">
              <div class="row-actions">
                <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'action'" data-testid="moderation-approve-content" @click="approveContent">Approve</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-reject-content" @click="rejectContent">Reject</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-remove-content" @click="removeTarget">Remove</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-restore-content" @click="restoreContent">Restore</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-case-store-ban" @click="banForSelectedCase">Store-scoped ban…</button>
              </div>
              <div v-if="selectedCase.targetType === 'product'" class="edit-grid">
                <input v-model="editFields.name" class="input" placeholder="Corrected name" />
                <input v-model="editFields.description" class="input" placeholder="Corrected description" />
                <input v-model="editFields.category" class="input" placeholder="Corrected category" />
                <input v-model="editFields.price" class="input" type="number" step="0.01" min="0" placeholder="Price" />
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'action'" data-testid="moderation-edit-product" @click="editProductFromCase">Publish audited metadata correction</button>
              </div>
            </template>
            <template v-else>
              <div class="row-actions">
                <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'action'" data-testid="moderation-warning" @click="warnTarget">Issue warning</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-suspend" @click="suspendTarget(24)">Suspend 24h</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-restrict" @click="restrictTarget(72)">Restrict 72h</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'action'" data-testid="moderation-remove-profile" @click="removeTarget">Remove profile</button>
              </div>
              <p class="field-hint">
                Profile removal/disabling changes visibility and publishing permissions across feeds, stores and
                discovery without deleting the user's Nostr identity or unrelated account data. Dating-scope actions
                stay scoped to Dating.
              </p>
            </template>
          </div>

          <div class="case-block">
            <h3>Actions &amp; moderation history</h3>
            <div v-if="!selectedCase.actions.length" class="muted small">No moderation actions recorded yet.</div>
            <div v-for="a in selectedCase.actions" :key="a.eventId" class="action-row">
              <span class="badge badge-violet">{{ a.action }}</span>
              <div>
                <strong>{{ shortHex(a.actorPubkey) }} · {{ formatWhen(a.createdAt) }}</strong>
                <p>{{ a.reason }}</p>
                <span class="muted small mono">
                  {{ a.targetType ?? '' }} {{ a.targetId ? shortHex(a.targetId) : '' }}
                  {{ a.previousState ? ` · ${a.previousState} → ${a.resultingState ?? ''}` : '' }}
                  {{ a.expiresAt ? ` · expires ${formatWhen(a.expiresAt)}` : '' }}
                </span>
              </div>
            </div>
          </div>

          <div class="case-block">
            <h3>Internal moderator notes (sealed)</h3>
            <textarea v-model="noteText" class="textarea" rows="2" placeholder="Internal note for active moderators only…" data-testid="moderation-note-input"></textarea>
            <div class="row-actions">
              <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'note' || !noteText.trim()" data-testid="moderation-note-add" @click="addCaseNote">Add sealed note</button>
            </div>
            <div v-for="note in selectedCase.notes" :key="note.noteId" class="note-row">
              <span class="muted small">{{ shortHex(note.moderatorPubkey) }} · {{ formatWhen(note.createdAt) }}</span>
              <p>{{ note.text }}</p>
            </div>
          </div>
        </section>
        <aside v-else class="panel case-detail placeholder">
          <Flag :size="22" />
          <p>Select a report case to review its sealed details, evidence, notes and moderation actions.</p>
        </aside>
      </section>

      <!-- Direct content moderation -->
      <section v-if="activeTab === 'content'" class="mod-section" data-testid="moderation-content">
        <div class="panel content-toolbar">
          <div class="field">
            <label class="field-label" for="moderation-content-reason">Reason used for direct content moderation actions</label>
            <input id="moderation-content-reason" v-model="contentReason" class="input" placeholder="e.g. violates prohibited-content policy" data-testid="moderation-content-reason" />
          </div>
          <p class="field-hint">
            1-of-N: any one active moderator with the matching scope (posts / products / stores) can approve, reject,
            remove or restore content. Rejected/removed content stays hidden across stale replay and cache refresh until
            restored.
          </p>
        </div>

        <div class="panel content-panel">
          <h2><FileText :size="17" /> Posts</h2>
          <div v-if="!allPosts.length" class="muted small">No posts indexed yet.</div>
          <div v-for="post in allPosts" :key="post.eventId" class="content-row" :data-testid="`moderation-post-${post.eventId.slice(0, 8)}`">
            <div class="content-copy">
              <strong>{{ post.payload.title || post.payload.body.slice(0, 70) || '(empty post)' }}</strong>
              <span class="muted small">{{ shortHex(post.payload.authorPubkey) }} · {{ formatWhen(post.payload.createdAt) }} · kind 1 {{ shortHex(post.eventId) }}</span>
              <span class="small">{{ post.payload.body.slice(0, 140) }}</span>
            </div>
            <span class="badge" :class="postState(post.eventId)?.hidden ? 'badge-red' : 'badge-green'">
              {{ postState(post.eventId)?.status ?? 'visible' }}
            </span>
            <div class="content-actions">
              <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'direct'" @click="moderatePostAction(post.eventId, 'approve')">Approve</button>
              <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderatePostAction(post.eventId, 'reject')">Reject</button>
              <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderatePostAction(post.eventId, 'remove')">Remove</button>
              <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'direct'" @click="moderatePostAction(post.eventId, 'restore')">Restore</button>
            </div>
          </div>
        </div>

        <div class="panel content-panel">
          <h2><Store :size="17" /> Stores &amp; products</h2>
          <div v-if="!allStores.length" class="muted small">No stores indexed yet.</div>
          <div v-for="store in allStores" :key="store.address" class="store-mod-card" :data-testid="`moderation-store-${store.storeId}`">
            <div class="content-row">
              <div class="content-copy">
                <strong>{{ store.name }}</strong>
                <span class="muted small">{{ shortHex(store.pubkey) }} · {{ store.address }}</span>
              </div>
              <span class="badge" :class="storeState(store.address)?.hidden ? 'badge-red' : 'badge-green'">
                {{ storeState(store.address)?.status ?? 'visible' }}
              </span>
              <div class="content-actions">
                <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'direct'" @click="moderateStoreAction(store.address, 'approve')">Approve</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderateStoreAction(store.address, 'reject')">Reject</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderateStoreAction(store.address, 'remove')">Remove</button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'direct'" @click="moderateStoreAction(store.address, 'restore')">Restore</button>
              </div>
            </div>
            <div v-if="storeService.payloadFor(store)" class="product-mod-list">
              <div v-for="product in storeService.payloadFor(store)!.products" :key="product.id" class="product-mod-row">
                <div class="content-copy">
                  <strong>{{ product.name }}</strong>
                  <span class="muted small">{{ product.id }} · {{ product.category }} · {{ product.price }} {{ product.currency }}</span>
                </div>
                <span class="badge" :class="productState(store.address, product.id)?.hidden ? 'badge-red' : 'badge-green'">
                  {{ productState(store.address, product.id)?.status ?? 'visible' }}
                </span>
                <div class="content-actions">
                  <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'direct'" @click="moderateProductAction(store.address, product.id, 'approve')">Approve</button>
                  <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderateProductAction(store.address, product.id, 'reject')">Reject</button>
                  <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'direct'" @click="moderateProductAction(store.address, product.id, 'remove')">Remove</button>
                  <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'direct'" @click="moderateProductAction(store.address, product.id, 'restore')">Restore</button>
                </div>
                <div class="product-edit-row">
                  <input v-model="editDraft(store.address, product.id).name" class="input" placeholder="Name" />
                  <input v-model="editDraft(store.address, product.id).description" class="input" placeholder="Description" />
                  <input v-model="editDraft(store.address, product.id).category" class="input" placeholder="Category" />
                  <input v-model="editDraft(store.address, product.id).price" class="input" type="number" step="0.01" min="0" placeholder="Price" />
                  <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'direct'" @click="moderateProductAction(store.address, product.id, 'edit')">Save audited edit</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Store publishing bans -->
      <section v-if="activeTab === 'bans'" class="mod-section" data-testid="moderation-bans">
        <div class="panel ban-form-card">
          <h2><Store :size="17" /> Store-specific publishing ban</h2>
          <p class="field-hint">
            Scope is explicit: this prevents a user from creating, editing, republishing or submitting products to the
            selected store only. Other stores and unrelated platform features remain available unless a separate
            platform-wide profile sanction explicitly applies. Permanent (blank duration) and time-limited bans are
            enforced from signed expiry, not hidden by UI.
          </p>
          <div class="ban-grid">
            <div class="field">
              <label class="field-label" for="ban-target">Target user pubkey</label>
              <input id="ban-target" v-model="banForm.targetPubkey" class="input mono" placeholder="64-hex pubkey" data-testid="moderation-ban-user" />
            </div>
            <div class="field">
              <label class="field-label" for="ban-store">Store address</label>
              <input id="ban-store" v-model="banForm.storeAddress" class="input mono" placeholder="30070:<pubkey>:<storeId>" data-testid="moderation-ban-store" />
            </div>
            <div class="field">
              <label class="field-label" for="ban-reason">Reason</label>
              <input id="ban-reason" v-model="banForm.reason" class="input" placeholder="Policy reason shown to the user" data-testid="moderation-ban-reason" />
            </div>
            <div class="field">
              <label class="field-label" for="ban-duration">Duration in hours (blank = permanent)</label>
              <input id="ban-duration" v-model="banForm.durationHours" class="input" type="number" min="1" placeholder="e.g. 72" data-testid="moderation-ban-duration" />
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'ban'" data-testid="moderation-ban-submit" @click="createStoreBan">
              <UserMinus :size="14" /> Apply store-scoped ban
            </button>
          </div>
        </div>

        <div class="panel bans-list-card">
          <h2><Clock :size="17" /> Active store publishing bans ({{ activeBans.length }})</h2>
          <div v-if="!activeBans.length" class="muted small">No active store-scoped publishing bans.</div>
          <div v-for="ban in activeBans" :key="`${ban.storeAddress}:${ban.targetPubkey}`" class="ban-row" data-testid="moderation-active-ban">
            <div>
              <strong class="mono">{{ ban.storeAddress }}</strong>
              <span class="small"> · user {{ shortHex(ban.targetPubkey) }} · {{ ban.reason }}</span>
              <p class="muted small">Imposed {{ formatWhen(ban.createdAt) }} by {{ shortHex(ban.actorPubkey) }} · {{ ban.expiresAt ? `expires ${formatWhen(ban.expiresAt)} (${remainingLabel(ban.expiresAt)})` : 'permanent' }}</p>
            </div>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="busy === `unban:${ban.storeAddress}:${ban.targetPubkey}`"
              data-testid="moderation-lift-ban"
              @click="liftStoreBan(ban)"
            >
              Lift ban
            </button>
          </div>
        </div>
      </section>

      <!-- Escrow and disputes quorum -->
      <section v-if="activeTab === 'disputes'" class="mod-section" data-testid="moderation-disputes">
        <div class="panel quorum-info-card">
          <h2><Scale :size="17" /> Escrow &amp; dispute decisions — ceil(N/2) quorum (separate from 1-of-N content moderation)</h2>
          <p class="field-hint">
            Ordinary content moderation uses 1-of-N: one authorized moderator decides. Escrow and dispute decisions use a
            separate quorum: required approvals = <strong>ceil(N/2)</strong> where N is the number of currently eligible,
            active moderators with the disputes/escrow scope. Demoted, suspended, removed or unauthorized moderators are
            excluded immediately and their previous approvals are excluded when a pending quorum is evaluated/finalized.
            Duplicate approvals from the same moderator count once; conflicted moderators (buyer, seller, selected
            arbitrator) cannot approve. The selected arbitrator still publishes the on-chain escrow arbitration action
            after the quorum finalizes; 2-of-3 Bitcoin signing and release/refund safety are unchanged.
          </p>
          <div class="quorum-inspect-row">
            <select v-model="quorumTargetType" class="select quorum-select" aria-label="Quorum target type">
              <option value="dispute">Dispute</option>
              <option value="escrow">Escrow</option>
            </select>
            <input v-model="quorumOrderInput" class="input mono" placeholder="Order id (e.g. ord_…)" data-testid="moderation-quorum-order" />
            <button type="button" class="btn btn-soft btn-sm" data-testid="moderation-quorum-inspect" @click="inspectOrderQuorum()">Inspect quorum</button>
          </div>
        </div>

        <div v-if="selectedQuorum" class="panel quorum-detail" data-testid="moderation-quorum-detail">
          <header class="quorum-head">
            <div>
              <h3>{{ selectedQuorum.targetType }} {{ selectedQuorum.targetId }}</h3>
              <span class="muted small">
                N eligible = {{ selectedQuorum.eligibleModerators.length }} · required ceil(N/2) = {{ selectedQuorum.requiredApprovals }}
              </span>
            </div>
            <span class="badge" :class="selectedQuorum.finalized ? 'badge-green' : 'badge-amber'">
              {{ selectedQuorum.finalized ? `Finalized: ${selectedQuorum.finalizedDecision}` : 'Pending approvals' }}
            </span>
          </header>
          <div class="quorum-grid">
            <div>
              <strong>Eligible active moderators</strong>
              <div class="key-list">
                <span v-for="pk in selectedQuorum.eligibleModerators" :key="pk" class="mono key-chip">{{ pk }}</span>
              </div>
            </div>
            <div>
              <strong>Approvals</strong>
              <p class="small">Release: {{ selectedQuorum.counts.release }} · Refund: {{ selectedQuorum.counts.refund }}</p>
              <div v-for="a in selectedQuorum.approvals" :key="a.eventId" class="quorum-approval-row">
                <span class="badge badge-violet">{{ a.decision }}</span>
                <span class="small">{{ shortHex(a.actorPubkey) }} · {{ formatWhen(a.createdAt) }} · {{ a.reason }}</span>
              </div>
              <div v-if="selectedQuorum.finalized" class="small muted">
                Finalized {{ formatWhen(selectedQuorum.finalizedAt) }} by event {{ shortHex(selectedQuorum.finalizedEventId) }}.
                Valid approvals: {{ selectedQuorum.validApprovals?.map(shortHex).join(', ') || '—' }}
              </div>
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="quorum-reason">Approval reason (audited)</label>
            <input id="quorum-reason" v-model="disputeApprovalReason" class="input" placeholder="Reason for release/refund decision" data-testid="moderation-quorum-reason" />
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'quorum' || selectedQuorum.finalized" data-testid="moderation-quorum-release" @click="approveQuorum(selectedQuorum.targetId, 'release')">
              Approve release
            </button>
            <button type="button" class="btn btn-danger btn-sm" :disabled="busy === 'quorum' || selectedQuorum.finalized" data-testid="moderation-quorum-refund" @click="approveQuorum(selectedQuorum.targetId, 'refund')">
              Approve refund
            </button>
          </div>
        </div>

        <div class="panel disputes-list-card">
          <h2>Disputes ({{ disputes.length }})</h2>
          <div v-if="!disputes.length" class="muted small">No disputes synced in this browser yet. Use the order id inspector above or open the Disputes tab for byzantine participant flows.</div>
          <div v-for="d in disputes" :key="d.disputeId" class="dispute-quorum-row">
            <div>
              <strong>{{ d.orderId }}</strong>
              <span class="small muted"> · {{ d.status }} · arbitrator {{ shortHex(d.arbitratorPubkey) }}</span>
              <p class="small">Quorum: {{ service.disputeQuorum('dispute', d.orderId).counts.release }} release / {{ service.disputeQuorum('dispute', d.orderId).counts.refund }} refund of {{ service.disputeQuorum('dispute', d.orderId).requiredApprovals }} required (N={{ service.disputeQuorum('dispute', d.orderId).eligibleModerators.length }})</p>
            </div>
            <button type="button" class="btn btn-outline btn-sm" @click="inspectOrderQuorum(d.orderId)">Inspect quorum</button>
          </div>
        </div>
      </section>

      <!-- Governance -->
      <section v-if="activeTab === 'governance'" class="mod-section governance-layout" data-testid="moderation-governance">
        <div class="panel governance-card">
          <h2><ShieldCheck :size="17" /> Governance roots &amp; setup trust</h2>
          <p class="field-hint">
            Governance roots are the deployment trust anchor configured out-of-band. With roots configured, only
            root-signed governance changes are valid and root-only first-moderator bootstrap applies. If the root list is
            empty, open first-run bootstrap is available to the first authenticated identity; concurrent attempts resolve
            deterministically to a single winner and bootstrap closes after the first moderator exists.
          </p>
          <textarea v-model="rootsDraft" class="textarea mono" rows="3" placeholder="64-hex root pubkeys (one per line)" data-testid="moderation-roots-input"></textarea>
          <div class="row-actions">
            <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'roots'" data-testid="moderation-roots-save" @click="saveRoots">Save governance roots</button>
          </div>
          <p v-if="rootsNotice" class="small">{{ rootsNotice }}</p>
          <div class="key-list">
            <span v-for="root in governanceStatus.roots" :key="root" class="mono key-chip">{{ root }}</span>
          </div>
          <p class="muted small">Active governance snapshot: {{ governanceStatus.governance ? `sequence #${governanceStatus.governance.sequence} · updated ${formatWhen(governanceStatus.governance.updatedAt)}` : 'none yet' }}.</p>
        </div>

        <div class="panel governance-card">
          <h2><Users :size="17" /> Moderators &amp; scopes</h2>
          <p class="field-hint">
            Remove/suspend takes effect immediately on every privileged API call and reducer check. Old sessions, cached
            roles and stale events do not preserve access; actions timestamped after removal are rejected.
          </p>
          <div class="moderator-list">
            <div v-for="m in moderatorEntries" :key="m.pubkey" class="moderator-row" :data-testid="`moderation-moderator-${m.pubkey.slice(0, 8)}`">
              <span class="mono">{{ m.pubkey }}</span>
              <span class="badge" :class="m.isRoot ? 'badge-violet' : m.status === 'active' ? 'badge-green' : m.status === 'suspended' ? 'badge-amber' : 'badge-red'">
                {{ m.isRoot ? 'Root' : m.status }}
              </span>
              <span class="small muted">{{ m.scopes.join(', ') }}</span>
              <div v-if="!m.isRoot && m.status !== 'removed'" class="row-actions">
                <button v-if="m.status === 'active'" type="button" class="btn btn-outline btn-sm" :disabled="busy === `suspend:${m.pubkey}`" data-testid="moderation-moderator-suspend" @click="suspendModeratorUi(m.pubkey)">Suspend 24h</button>
                <button v-if="m.status === 'suspended'" type="button" class="btn btn-outline btn-sm" :disabled="busy === `restore:${m.pubkey}`" @click="restoreModeratorUi(m.pubkey)">Restore</button>
                <button type="button" class="btn btn-danger btn-sm" :disabled="busy === `remove:${m.pubkey}`" data-testid="moderation-moderator-remove" @click="removeModeratorUi(m.pubkey)">Remove</button>
              </div>
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="governance-mod-reason">Reason for moderator role change</label>
            <input id="governance-mod-reason" v-model="moderatorReason" class="input" placeholder="Recorded in the governance audit trail" />
          </div>
          <div class="field">
            <label class="field-label" for="governance-new-mod">Add moderator (public key)</label>
            <input id="governance-new-mod" v-model="newModeratorInput" class="input mono" placeholder="64-hex pubkey" data-testid="moderation-add-moderator-input" />
          </div>
          <div class="scope-grid">
            <label v-for="scope in MODERATOR_SCOPES" :key="scope" class="check-chip scope-chip">
              <input type="checkbox" :checked="newModeratorScopes.includes(scope)" @change="toggleNewModeratorScope(scope)" />
              <span>{{ scope }}</span>
            </label>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'governance' || !newModeratorInput.trim() || !newModeratorScopes.length" data-testid="moderation-add-moderator-btn" @click="addModeratorUi">
              <UserPlus :size="14" /> Add moderator
            </button>
          </div>
          <p class="muted small">
            Scope reminder: <strong>posts</strong>, <strong>products</strong>, <strong>stores</strong>,
            <strong>profiles</strong>, <strong>dating</strong>, <strong>escrow</strong>, <strong>disputes</strong>,
            <strong>governance</strong>. Legacy moderator entries without explicit scopes remain Dating-only.
          </p>
        </div>
      </section>

      <!-- Audit -->
      <section v-if="activeTab === 'audit'" class="mod-section panel audit-panel" data-testid="moderation-audit">
        <div class="audit-head">
          <div>
            <h2><Clock :size="17" /> Append-only audit history</h2>
            <p class="muted small">
              Ordinary actions show one authorized moderator decision (1-of-N). Escrow/dispute entries record eligible
              moderators, required ceil(N/2) threshold, valid approvals and final outcome. Governance promotions,
              demotions, suspensions, restorations and bootstrap are audited; evidence views are access-audited.
            </p>
          </div>
          <input v-model="auditFilter" class="input audit-search" placeholder="Filter audit history…" />
        </div>
        <div v-if="!filteredAudit.length" class="muted small">No audit records yet.</div>
        <div v-else class="audit-list" data-testid="moderation-audit-list">
          <div v-for="entry in filteredAudit" :key="`${entry.kind}:${entry.eventId}`" class="audit-row">
            <span class="badge" :class="entry.kind === 'quorum-finalized' ? 'badge-amber' : entry.kind === 'governance-update' ? 'badge-cyan' : 'badge-violet'">
              {{ entry.action }}
            </span>
            <div class="audit-copy">
              <strong>{{ shortHex(entry.actorPubkey) }} · {{ formatWhen(entry.createdAt) }} · {{ entry.kind }}</strong>
              <p>{{ entry.reason || 'No reason recorded.' }}</p>
              <span class="muted small mono">
                {{ entry.targetType ? `${entry.targetType} ` : '' }}{{ entry.targetId ? shortHex(entry.targetId) : '' }}
                {{ entry.previousState ? ` · ${entry.previousState} → ${entry.resultingState ?? ''}` : '' }}
                {{ entry.expiresAt ? ` · expires ${formatWhen(entry.expiresAt)}` : '' }}
                {{ entry.reportId ? ` · report ${entry.reportId}` : '' }}
                {{ entry.targetPubkey ? ` · target ${shortHex(entry.targetPubkey)}` : '' }}
                {{ entry.decision ? ` · decision ${entry.decision}` : '' }}
                {{ entry.roleChange ? ` · role ${entry.roleChange}` : '' }}
                {{ entry.moderatorScopes?.length ? ` · scopes ${entry.moderatorScopes.join(',')}` : '' }}
              </span>
              <span v-if="entry.eligibleModerators?.length || entry.requiredApprovals" class="muted small mono">
                quorum: threshold ceil(N/2)= {{ entry.requiredApprovals }} · eligible [{{ entry.eligibleModerators?.map(shortHex).join(', ') }}] · valid approvals [{{ entry.validApprovals?.map(shortHex).join(', ') }}]
              </span>
              <span v-if="entry.sequence" class="muted small mono">governance sequence #{{ entry.sequence }}</span>
            </div>
          </div>
        </div>
      </section>
    </template>

    <section v-else-if="!governanceStatus.setupMode" class="panel denied-card" data-testid="moderation-denied">
      <LockKeyhole :size="26" />
      <h2>Moderator access required</h2>
      <p>
        Only active moderators with an appropriate scope can open cases, review evidence, take moderation actions or
        view the audit history. Every protected API call re-checks the current governance snapshot on the server/verifier
        boundary; demoted or suspended moderators are rejected immediately.
      </p>
    </section>
  </div>
</template>

<style scoped>
.moderation-view {
  padding: 26px 24px 40px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.mod-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(280px, 0.8fr);
  gap: 20px;
  align-items: center;
}
.mod-hero h1 {
  font-size: clamp(30px, 4vw, 42px);
  line-height: 1.08;
  margin: 6px 0 10px;
}
.grad-text {
  background: linear-gradient(135deg, #f3d59f, #e0a95c 55%, #d97a6c);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.rule-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 12px;
}
.mod-status-card {
  padding: 16px;
  border-radius: 16px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.status-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.status-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(212, 164, 95, 0.13);
  border: 1px solid rgba(212, 164, 95, 0.26);
  color: #f3d59f;
  flex: none;
}
.status-row div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
}
.status-row span {
  color: var(--muted);
  font-size: 12px;
}
.status-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.setup-banner {
  padding: 16px 18px;
  border-radius: 15px;
  border: 1px solid rgba(224, 179, 109, 0.4);
  background: rgba(224, 179, 109, 0.08);
}
.setup-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.setup-copy h2 {
  font-size: 20px;
}
.setup-copy p {
  font-size: 13px;
  color: var(--text-soft);
  max-width: 850px;
  line-height: 1.55;
}
.setup-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 4px;
}
.setup-input {
  max-width: 430px;
}
.setup-done {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 13px;
  border-radius: 12px;
  border: 1px solid rgba(143, 184, 138, 0.32);
  background: var(--green-soft);
  color: #d6e8d2;
  font-size: 12.5px;
}
.mod-error,
.mod-success {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 11px;
  font-size: 13px;
}
.mod-error {
  border: 1px solid rgba(217, 122, 108, 0.4);
  background: var(--red-soft);
  color: #f0c6bf;
}
.mod-success {
  border: 1px solid rgba(143, 184, 138, 0.4);
  background: var(--green-soft);
  color: #d6e8d2;
}
.own-status-card {
  padding: 16px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.own-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.own-head h2 {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17px;
}
.own-grid,
.own-bans,
.own-decisions,
.own-reports {
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
}
.own-ban-row,
.own-decision-row,
.own-report-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
}
.appeal-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(212, 164, 95, 0.35);
  background: rgba(212, 164, 95, 0.07);
}
.mod-tabs {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  padding: 6px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(235, 213, 186, 0.04);
}
.mod-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 35px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.mod-tab:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
.mod-tab.active {
  background: rgba(212, 164, 95, 0.17);
  border-color: rgba(212, 164, 95, 0.32);
  color: #f6ead8;
}
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 99px;
  background: rgba(212, 164, 95, 0.22);
  color: #f3d59f;
  font-size: 10px;
  font-weight: 800;
}
.mod-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.reports-layout {
  display: grid;
  grid-template-columns: minmax(260px, 330px) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.cases-pane {
  padding: 13px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: calc(100vh - 110px);
  overflow-y: auto;
  position: sticky;
  top: 78px;
}
.filters-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.filters-grid .select {
  padding: 7px 8px;
  font-size: 12px;
}
.check-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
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
  padding-top: 8px;
}
.case-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.case-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-align: left;
  padding: 9px;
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
  font-size: 12px;
}
.case-item-top .badge {
  height: 20px;
  font-size: 10px;
  padding: 0 6px;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.case-item-sub {
  font-size: 11px;
  color: var(--muted);
}
.empty-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 18px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}
.case-detail {
  padding: 17px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.case-detail.placeholder {
  align-items: center;
  justify-content: center;
  min-height: 220px;
  color: var(--muted);
  text-align: center;
}
.case-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.case-head h2 {
  font-size: 19px;
  margin-bottom: 3px;
}
.case-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 13px;
}
.case-block {
  padding: 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.018);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.case-block h3,
.case-block h4 {
  font-size: 12.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent-2);
  font-weight: 700;
}
.case-block-inner {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 7px;
  border-top: 1px solid var(--border);
}
.report-text {
  font-size: 13.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-soft);
}
.state-line {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.row-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.evidence-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.evidence-viewer {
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
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.evidence-viewer img {
  max-width: 100%;
  max-height: 320px;
  border-radius: 8px;
  object-fit: contain;
  align-self: flex-start;
}
.selected-messages {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}
.selected-message,
.action-row,
.note-row,
.ban-row,
.dispute-quorum-row,
.quorum-approval-row {
  padding: 8px 9px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border);
  font-size: 12.5px;
  white-space: pre-wrap;
  word-break: break-word;
}
.action-row,
.ban-row,
.dispute-quorum-row {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
}
.action-row > div,
.ban-row > div,
.dispute-quorum-row > div {
  flex: 1;
  min-width: 200px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.edit-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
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
}
.content-toolbar,
.content-panel,
.ban-form-card,
.bans-list-card,
.quorum-info-card,
.quorum-detail,
.disputes-list-card,
.audit-panel,
.governance-card {
  padding: 16px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.content-panel h2,
.ban-form-card h2,
.bans-list-card h2,
.quorum-info-card h2,
.quorum-detail h2,
.disputes-list-card h2,
.audit-panel h2,
.governance-card h2 {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17px;
}
.content-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  flex-wrap: wrap;
  padding: 10px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
}
.content-copy {
  flex: 1;
  min-width: 190px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
}
.content-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.store-mod-card {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.product-mod-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-left: 10px;
  border-left: 2px solid var(--border);
}
.product-mod-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.018);
  border: 1px solid var(--border);
}
.product-edit-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 6px;
}
.product-edit-row .input,
.product-edit-row .btn {
  font-size: 12px;
  padding: 7px 8px;
  height: auto;
}
.ban-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.quorum-inspect-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.quorum-select {
  max-width: 140px;
}
.quorum-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.quorum-head h3 {
  font-size: 18px;
}
.quorum-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  font-size: 12.5px;
}
.key-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 5px;
}
.key-chip {
  font-size: 11px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  word-break: break-all;
}
.governance-layout {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  align-items: start;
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
  min-width: 170px;
  word-break: break-all;
}
.scope-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.scope-chip {
  height: 30px;
  padding: 0 9px;
  font-size: 11.5px;
}
.scope-chip input {
  accent-color: var(--accent);
}
.audit-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.audit-search {
  max-width: 240px;
}
.audit-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.audit-row {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.02);
  font-size: 12.5px;
}
.audit-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.audit-copy p {
  color: var(--text-soft);
  white-space: pre-wrap;
  word-break: break-word;
}
.denied-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 36px 22px;
  border-radius: 15px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--muted);
  font-size: 13px;
}
.denied-card h2 {
  color: var(--text);
  font-size: 20px;
}
.denied-card p {
  max-width: 560px;
  line-height: 1.55;
}
.muted {
  color: var(--muted);
}
.small {
  font-size: 11.5px;
}
.mono {
  font-family: var(--font-mono);
}
@media (max-width: 960px) {
  .mod-hero {
    grid-template-columns: 1fr;
  }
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
  .moderation-view {
    padding: 18px 14px 32px;
  }
  .case-grid,
  .quorum-grid,
  .ban-grid {
    grid-template-columns: 1fr;
  }
  .mod-tabs {
    overflow-x: auto;
    flex-wrap: nowrap;
    scrollbar-width: none;
  }
  .mod-tabs::-webkit-scrollbar {
    display: none;
  }
  .mod-tab {
    flex: none;
  }
}
</style>
