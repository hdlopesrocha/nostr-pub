<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  ArrowRight,
  CircleCheck,
  CircleX,
  FileText,
  LoaderCircle,
  Scale,
  Send,
  ShieldCheck,
  UserCheck,
} from '@lucide/vue'
import PaymentTrackingCard from './PaymentTrackingCard.vue'
import { disputeService, type EvidenceAttachmentInput } from '../lib/disputeService'
import { escrowService } from '../lib/escrowService'
import { orderService } from '../lib/orderService'
import { arbitratorService } from '../lib/arbitratorService'
import {
  DISPUTE_REASON_LABELS,
  type DisputeMessageRecord,
  type DisputeRecord,
} from '../lib/disputeProtocol'
import { formatMinor } from '../lib/fx'
import { nostr } from '../lib/nostr'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'
import { platformModerationService } from '../lib/platformModerationService'

const me = computed(() => nostr.pubkey.value)
const disputes = computed(() => disputeService.records.value)
const selectedDisputeId = ref('')
const selectedDispute = computed<DisputeRecord | null>(() => {
  if (selectedDisputeId.value) return disputeService.get(selectedDisputeId.value) ?? disputes.value[0] ?? null
  return disputes.value[0] ?? null
})
const selectedOrder = computed(() => (selectedDispute.value ? orderService.get(selectedDispute.value.orderId) ?? null : null))
const selectedEscrow = computed(() => (selectedDispute.value ? escrowService.recordFor(selectedDispute.value.orderId) ?? null : null))
const selectedTracked = computed(() =>
  selectedDispute.value ? (awaitPaymentState(selectedDispute.value.orderId)) : null,
)
void selectedOrder
void selectedTracked
function awaitPaymentState(orderId: string) {
  const order = orderService.get(orderId)
  return order?.state ?? null
}

const pendingArbitratorContracts = computed(() => {
  const pk = me.value
  if (!pk) return []
  return escrowService.records.value.filter(
    (record) =>
      record.contract?.v === 2 &&
      record.contract.arbitratorPubkey === pk &&
      record.sellerSigned &&
      !record.arbitratorSigned,
  )
})

const busy = ref('')
const error = ref('')
const evidenceText = ref('')
const messageText = ref('')
const attachments = ref<EvidenceAttachmentInput[]>([])
const fileError = ref('')

const decisionReason = ref('')
const quorumReason = ref('')
const selectedQuorum = computed(() => {
  void platformModerationService.clock.value
  void platformModerationService.moderationRevision.value
  const record = selectedDispute.value
  if (!record) return null
  return platformModerationService.disputeQuorum('dispute', record.orderId)
})
const canApproveQuorum = computed(() => {
  return !!me.value && platformModerationService.canModerateTarget('dispute', me.value)
})

async function approveQuorumDecision(decision: 'release' | 'refund'): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run(
    `quorum-${decision}`,
    async () => {
      const contract = selectedEscrow.value?.contract
      const conflictPubkeys = contract
        ? [record.buyerPubkey, record.sellerPubkey, ...(contract.arbitratorPubkey ? [contract.arbitratorPubkey] : [])]
        : [record.buyerPubkey, record.sellerPubkey, record.arbitratorPubkey]
      await platformModerationService.approveDisputeDecision(record.orderId, decision, quorumReason.value.trim() || 'Moderator quorum approval', {
        targetType: 'dispute',
        conflictPubkeys,
      })
      quorumReason.value = ''
    },
    'Moderator quorum approval recorded',
  )
}
const reviewRating = ref(5)
const reviewComment = ref('')

const profileForm = reactive({
  name: '',
  description: '',
  payoutAddress: '',
  contact: '',
  feeType: 'flat' as 'flat' | 'percent',
  flatFeeSats: 2000,
  percentBps: 100,
  minFeeSats: 1000,
  maxFeeSats: 100000,
  mainnet: true,
  testnet: true,
})

const arbitrators = computed(() => arbitratorService.list())

function selectDispute(record: DisputeRecord): void {
  selectedDisputeId.value = record.disputeId
  error.value = ''
}

function isArbitratorFor(record: DisputeRecord): boolean {
  return record.arbitratorPubkey === me.value
}

function isBuyerFor(record: DisputeRecord): boolean {
  return record.buyerPubkey === me.value
}

function isSellerFor(record: DisputeRecord): boolean {
  return record.sellerPubkey === me.value
}

function messageLabel(message: DisputeMessageRecord): string {
  const role = message.actorPubkey === selectedDispute.value?.buyerPubkey
    ? 'Buyer'
    : message.actorPubkey === selectedDispute.value?.sellerPubkey
      ? 'Seller'
      : 'Arbitrator'
  return role
}

async function run(key: string, fn: () => Promise<unknown>, success: string): Promise<void> {
  if (busy.value) return
  error.value = ''
  busy.value = key
  try {
    await fn()
    toast(success, 'success')
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    busy.value = ''
  }
}

async function submitEvidence(): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run(
    'evidence',
    async () => {
      await disputeService.submitEvidence(record.orderId, evidenceText.value, attachments.value)
      evidenceText.value = ''
      attachments.value = []
    },
    'Evidence encrypted and sent to dispute participants',
  )
}

async function sendMessage(): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run(
    'message',
    async () => {
      await disputeService.sendDisputeMessage(record.orderId, messageText.value)
      messageText.value = ''
    },
    'Encrypted dispute message sent',
  )
}

async function acceptDispute(): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run('accept', () => disputeService.acceptArbitration(record.orderId), 'Arbitration accepted')
}

async function decide(decision: 'release' | 'refund'): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run(
    'decide',
    async () => {
      await disputeService.decideDispute(record.orderId, decision, decisionReason.value)
      decisionReason.value = ''
    },
    `Arbitrator decision recorded: ${decision}`,
  )
}

async function signArbitratorContract(orderId: string): Promise<void> {
  await run('sign-contract', () => escrowService.signEscrowContract(orderId), 'Arbitrator co-signed the 2-of-3 contract')
}

async function onPickEvidenceFiles(event: Event): Promise<void> {
  fileError.value = ''
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  for (const file of files.slice(0, 6)) {
    if (file.size > 650_000) {
      fileError.value = `“${file.name}” is too large for an encrypted DM attachment (max ~650 KB) — describe it and include a hash instead.`
      continue
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('Could not read file'))
      reader.readAsDataURL(file)
    })
    if (dataUrl.length > 90_000) {
      fileError.value = `“${file.name}” exceeds the encrypted DM size budget (90,000 chars); add a smaller preview or text description.`
      continue
    }
    attachments.value.push({ name: file.name, mime: file.type || 'application/octet-stream', size: file.size, dataUrl })
  }
  input.value = ''
}

async function publishProfile(): Promise<void> {
  await run(
    'profile',
    async () => {
      const networks: Array<'mainnet' | 'testnet'> = []
      if (profileForm.mainnet) networks.push('mainnet')
      if (profileForm.testnet) networks.push('testnet')
      if (!networks.length) throw new Error('Select at least one supported Bitcoin network')
      const feePolicy =
        profileForm.feeType === 'flat'
          ? { type: 'flat' as const, flatFeeSats: Number(profileForm.flatFeeSats) }
          : {
              type: 'percent' as const,
              percentBps: Number(profileForm.percentBps),
              minFeeSats: Number(profileForm.minFeeSats),
              maxFeeSats: Number(profileForm.maxFeeSats),
            }
      await arbitratorService.publishProfile({
        name: profileForm.name,
        description: profileForm.description,
        payoutAddress: profileForm.payoutAddress,
        feePolicy,
        networks,
        ...(profileForm.contact ? { contact: profileForm.contact } : {}),
      })
    },
    'Arbitrator profile published — buyers can now verify and select you',
  )
}

async function submitReview(): Promise<void> {
  const record = selectedDispute.value
  if (!record) return
  await run(
    'review',
    () =>
      arbitratorService.submitReview({
        arbitratorPubkey: record.arbitratorPubkey,
        orderId: record.orderId,
        rating: Number(reviewRating.value),
        ...(record.decision ? { outcome: record.decision === 'release' ? 'release' : 'refund' } : {}),
        ...(reviewComment.value.trim() ? { comment: reviewComment.value.trim() } : {}),
      }),
    'Signed arbitrator review published',
  )
}

function attachmentUrl(message: DisputeMessageRecord, index: number): string | null {
  return message.attachments?.[index]?.dataUrl ?? null
}

onMounted(() => {
  arbitratorService.refresh()
})
</script>

<template>
  <div class="disputes-view">
    <section class="disputes-page container">
      <div class="disputes-head">
        <div>
          <span class="eyebrow"><Scale :size="13" /> Decentralised arbitration</span>
          <h1 class="page-title">Disputes &amp; <span class="grad-text">arbitration.</span></h1>
          <p class="page-lead">
            Independent arbitrators are selected by the buyer before escrow. Evidence and discussions stay encrypted in
            Nostr DMs; only minimal coordination events are public. Arbitrator decisions require an on-chain 2-of-3
            signature together with one party.
          </p>
        </div>
        <div class="disputes-head-actions">
          <a class="btn btn-outline btn-sm" href="#/orders"><ArrowRight :size="14" /> Back to orders</a>
        </div>
      </div>

      <div v-if="error" class="banner banner-error"><CircleX :size="15" /><span>{{ error }}</span></div>

      <section v-if="pendingArbitratorContracts.length" class="panel disputes-section" data-testid="pending-arbitrator-contracts">
        <h2><UserCheck :size="17" /> Escrow contracts awaiting your arbitrator co-signature</h2>
        <p class="muted">Verify the buyer/seller keys, arbitrator Bitcoin key, fee and escrow address before co-signing.</p>
        <div class="pending-list">
          <article v-for="record in pendingArbitratorContracts" :key="record.orderId" class="pending-card">
            <div>
              <strong class="mono">{{ record.orderId }}</strong>
              <span class="muted block small">
                Buyer {{ shortNpub(record.contract?.buyerPubkey ?? '', 18, 6) }} · Seller {{ shortNpub(record.contract?.sellerPubkey ?? '', 18, 6) }}
              </span>
              <span class="mono small block">Escrow: {{ record.contract?.escrowAddress }}</span>
              <span class="mono small block">
                Amount {{ (record.contract?.amountSats ?? 0).toLocaleString('en-US') }} sats · your fee {{ (record.contract?.arbitratorFeeSats ?? 0).toLocaleString('en-US') }} sats
              </span>
            </div>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="arbitrator-cosign-btn"
              :disabled="busy === 'sign-contract'"
              @click="signArbitratorContract(record.orderId)"
            >
              <ShieldCheck :size="14" /> Co-sign 2-of-3 contract
            </button>
          </article>
        </div>
      </section>

      <div class="disputes-layout">
        <aside class="panel disputes-list" data-testid="disputes-list">
          <h2><Scale :size="16" /> Disputes <span class="count-pill">{{ disputes.length }}</span></h2>
          <div v-if="!disputes.length" class="muted small">
            No disputes synced yet. Open a dispute from a funded order; if you are an arbitrator, encrypted dispute
            messages will appear here after the buyer or seller opens one.
          </div>
          <button
            v-for="record in disputes"
            :key="record.disputeId"
            type="button"
            class="dispute-list-btn"
            :class="{ active: selectedDispute?.disputeId === record.disputeId }"
            :data-dispute-id="record.disputeId"
            @click="selectDispute(record)"
          >
            <div class="dlb-top">
              <strong>{{ DISPUTE_REASON_LABELS[record.reason] }}</strong>
              <span class="badge" :class="record.status === 'resolved' ? 'badge-green' : 'badge-red'">{{ record.status.replace('_', ' ') }}</span>
            </div>
            <span class="mono small">{{ record.orderId }}</span>
            <span class="muted small">
              {{ record.arbitratorPubkey === me ? 'You are arbitrator' : record.buyerPubkey === me ? 'You are buyer' : 'You are seller' }}
              · {{ record.messages.length }} encrypted message(s)
            </span>
          </button>
        </aside>

        <main v-if="selectedDispute" class="panel dispute-detail" data-testid="dispute-detail">
          <div class="dd-head">
            <div>
              <span class="eyebrow">Dispute <code class="mono">{{ selectedDispute.disputeId }}</code></span>
              <h2>{{ DISPUTE_REASON_LABELS[selectedDispute.reason] }}</h2>
              <div class="dd-badges">
                <span class="badge" :class="selectedDispute.status === 'resolved' ? 'badge-green' : 'badge-red'">
                  {{ selectedDispute.status.replace('_', ' ') }}
                </span>
                <span v-if="selectedDispute.decision" class="badge badge-amber">Decision: {{ selectedDispute.decision }}</span>
                <span class="badge"><ShieldCheck :size="11" /> Encrypted evidence via NIP-04 DMs</span>
              </div>
            </div>
            <a class="btn btn-outline btn-sm" :href="`#/orders?order=${encodeURIComponent(selectedDispute.orderId)}`">Order details</a>
          </div>

          <div class="dd-grid">
            <div class="dd-card">
              <span class="field-label">Order</span>
              <strong class="mono">{{ selectedDispute.orderId }}</strong>
              <span v-if="selectedOrder" class="muted small">
                {{ selectedOrder.snapshot.items.map((i) => `${i.quantity}× ${i.name}`).join(', ') }} ·
                {{ selectedOrder.snapshot.totalSats.toLocaleString('en-US') }} sats
              </span>
            </div>
            <div class="dd-card">
              <span class="field-label">Escrow amount</span>
              <strong class="mono">{{ selectedOrder?.snapshot.escrowAmountSats.toLocaleString('en-US') ?? '—' }} sats</strong>
              <span class="muted small">{{ selectedOrder ? formatMinor(selectedOrder.snapshot.totalMinor, selectedOrder.snapshot.currency) : '' }} + arbitrator fee</span>
            </div>
            <div class="dd-card">
              <span class="field-label">Buyer</span>
              <strong>{{ selectedOrder?.snapshot.buyerName ?? 'Buyer' }}</strong>
              <span class="mono small">{{ shortNpub(selectedDispute.buyerPubkey, 22, 8) }}</span>
            </div>
            <div class="dd-card">
              <span class="field-label">Seller</span>
              <strong>{{ selectedOrder?.snapshot.storeName ?? 'Seller' }}</strong>
              <span class="mono small">{{ shortNpub(selectedDispute.sellerPubkey, 22, 8) }}</span>
            </div>
            <div class="dd-card">
              <span class="field-label">Arbitrator</span>
              <strong>{{ selectedOrder?.snapshot.arbitrator.name ?? 'Arbitrator' }}</strong>
              <span class="mono small">{{ shortNpub(selectedDispute.arbitratorPubkey, 22, 8) }}</span>
              <span class="muted small">Fee: {{ selectedOrder?.snapshot.arbitrator.feeSats.toLocaleString('en-US') ?? '—' }} sats (disclosed at checkout)</span>
            </div>
            <div class="dd-card">
              <span class="field-label">Required escrow signatures</span>
              <template v-if="selectedEscrow?.contract">
                <span class="small">
                  Buyer key: {{ selectedEscrow.buyerSigned ? '✓ signed' : 'pending' }} ·
                  Seller key: {{ selectedEscrow.sellerSigned ? '✓ signed' : 'pending' }} ·
                  Arbitrator key: {{ selectedEscrow.arbitratorSigned ? '✓ signed' : 'pending' }}
                </span>
                <span v-if="selectedEscrow.state.releasePsbt" class="small">
                  Release PSBT signed by {{ shortNpub(selectedEscrow.state.releasePsbt.actorPubkey, 16, 6) }} — needs one more co-signature.
                </span>
                <span v-else-if="selectedEscrow.state.refundPsbt" class="small">
                  Refund PSBT signed by {{ shortNpub(selectedEscrow.state.refundPsbt.actorPubkey, 16, 6) }} — needs one more co-signature.
                </span>
                <span v-else class="small muted">2 of 3 signatures required for any spend.</span>
              </template>
              <span v-else class="small muted">Escrow contract not loaded yet.</span>
            </div>
          </div>

          <div v-if="selectedEscrow" class="dd-escrow-links">
            <a class="btn btn-outline btn-sm" href="#/orders">Open escrow action panel in Order details</a>
          </div>

          <div v-if="selectedOrder" class="dd-section">
            <h3><ShieldCheck :size="15" /> Blockchain payment state</h3>
            <PaymentTrackingCard :order-id="selectedOrder.snapshot.orderId" />
          </div>

          <div v-if="isBuyerFor(selectedDispute) || isSellerFor(selectedDispute)" class="dd-section">
            <h3><FileText :size="15" /> Submit private evidence</h3>
            <p class="muted small">
              Evidence is encrypted with NIP-04 and sent only to the buyer, seller and arbitrator. It is never published
              to public Nostr events. Public chain data remains the source of truth for payments.
            </p>
            <textarea v-model="evidenceText" class="textarea" rows="3" maxlength="4000" placeholder="Describe evidence, delivery facts, links or hashes…" data-testid="dispute-evidence-text"></textarea>
            <div class="evidence-attach-row">
              <input type="file" multiple accept="image/*,application/pdf,text/plain" data-testid="dispute-evidence-files" @change="onPickEvidenceFiles" />
              <span class="muted small">{{ attachments.length }} attachment(s) ready · each encrypted inside the DM</span>
            </div>
            <div v-if="fileError" class="banner banner-warn"><span>{{ fileError }}</span></div>
            <button type="button" class="btn btn-primary btn-sm" data-testid="dispute-evidence-submit" :disabled="busy === 'evidence'" @click="submitEvidence">
              <LoaderCircle v-if="busy === 'evidence'" :size="14" class="spin" />
              <Send v-else :size="14" />
              Encrypt &amp; submit evidence
            </button>
          </div>

          <div v-if="selectedQuorum" class="dd-section quorum-gov-panel" data-testid="dispute-quorum-panel">
            <h3><Scale :size="15" /> Moderator governance quorum — ceil(N/2)</h3>
            <p class="muted small">
              Escrow and dispute decisions require <strong>ceil(N/2)</strong> approvals from currently eligible active
              moderators with the disputes scope (separate from 1-of-N ordinary content moderation). N =
              {{ selectedQuorum.eligibleModerators.length }} currently eligible; required =
              {{ selectedQuorum.requiredApprovals }}. Demoted/suspended moderators are excluded and duplicate approvals
              count once. The selected arbitrator still publishes the matching escrow action after the quorum finalizes;
              2-of-3 Bitcoin release/refund signing is unchanged.
            </p>
            <div class="quorum-summary-line">
              <span class="badge" :class="selectedQuorum.finalized ? 'badge-green' : 'badge-amber'">
                {{ selectedQuorum.finalized ? `Quorum finalized: ${selectedQuorum.finalizedDecision}` : `Pending — ${selectedQuorum.counts.release} release / ${selectedQuorum.counts.refund} refund of ${selectedQuorum.requiredApprovals} required` }}
              </span>
              <span class="small muted">Eligible: {{ selectedQuorum.eligibleModerators.map((p) => shortNpub(p, 10, 4)).join(', ') || '—' }}</span>
            </div>
            <div v-if="selectedQuorum.approvals.length" class="quorum-approvals-list">
              <div v-for="a in selectedQuorum.approvals" :key="a.eventId" class="quorum-approval-line">
                <span class="badge badge-violet">{{ a.decision }}</span>
                <span class="small">{{ shortNpub(a.actorPubkey, 12, 4) }} · {{ a.reason }}</span>
              </div>
            </div>
            <template v-if="canApproveQuorum && !selectedQuorum.finalized && selectedDispute.status !== 'resolved'">
              <textarea v-model="quorumReason" class="textarea" rows="2" maxlength="1000" placeholder="Reason for your quorum approval (audited)"></textarea>
              <div class="decision-actions">
                <button type="button" class="btn btn-soft btn-sm" :disabled="busy === 'quorum-release'" data-testid="dispute-quorum-release-btn" @click="approveQuorumDecision('release')">
                  Approve release quorum
                </button>
                <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'quorum-refund'" data-testid="dispute-quorum-refund-btn" @click="approveQuorumDecision('refund')">
                  Approve refund quorum
                </button>
              </div>
            </template>
          </div>

          <div v-if="isArbitratorFor(selectedDispute)" class="dd-section arbitrator-controls" data-testid="arbitrator-controls">
            <h3><Scale :size="15" /> Arbitrator decision</h3>
            <p class="muted small">
              Your decision is recorded as a public coordination action (no evidence details) and must then be executed
              by a matching 2-of-3 release/refund PSBT co-signed with one party. Never decide without reviewing the
              encrypted evidence and verifying the order/escrow state.
            </p>
            <div v-if="selectedDispute.status === 'open'">
              <button type="button" class="btn btn-primary btn-sm" data-testid="arbitrator-accept-dispute-btn" :disabled="busy === 'accept'" @click="acceptDispute">
                <ShieldCheck :size="14" /> Accept dispute &amp; begin arbitration
              </button>
            </div>
            <template v-else-if="selectedDispute.status !== 'resolved'">
              <textarea v-model="decisionReason" class="textarea" rows="2" maxlength="300" placeholder="Public short decision rationale (no sensitive evidence)"></textarea>
              <div class="decision-actions">
                <button type="button" class="btn btn-primary btn-sm" data-testid="arbitrator-decide-release-btn" :disabled="busy === 'decide'" @click="decide('release')">
                  <CircleCheck :size="14" /> Decide: release to seller
                </button>
                <button type="button" class="btn btn-outline btn-sm" data-testid="arbitrator-decide-refund-btn" :disabled="busy === 'decide'" @click="decide('refund')">
                  <ArrowRight :size="14" /> Decide: refund buyer
                </button>
              </div>
            </template>
            <div v-else class="banner banner-info">
              Decision recorded: <strong>{{ selectedDispute.decision }}</strong>. A matching release/refund PSBT must still
              be co-signed by a second participant and confirmed on-chain.
            </div>
          </div>

          <div class="dd-section">
            <h3>Communication &amp; evidence history</h3>
            <div v-if="!selectedDispute.messages.length" class="muted small">No encrypted messages yet.</div>
            <div class="message-list" data-testid="dispute-messages">
              <article
                v-for="message in selectedDispute.messages"
                :key="message.id"
                class="dispute-message"
                :class="{ mine: message.actorPubkey === me }"
                :data-message-kind="message.kind"
              >
                <div class="dm-head">
                  <strong>{{ messageLabel(message) }}</strong>
                  <span class="badge">{{ message.kind }}</span>
                  <span class="mono small muted">{{ new Date(message.at).toLocaleString() }}</span>
                </div>
                <p v-if="message.text" class="dm-text">{{ message.text }}</p>
                <div v-if="message.attachments?.length" class="dm-attachments">
                  <div v-for="(att, index) in message.attachments" :key="`${message.id}-${index}`" class="dm-attachment">
                    <span class="small"><strong>{{ att.name }}</strong> · {{ att.mime }} · {{ att.size }} bytes</span>
                    <code class="mono small">sha256 {{ att.sha256 }}</code>
                    <img v-if="attachmentUrl(message, index)?.startsWith('data:image/')" :src="attachmentUrl(message, index) ?? ''" :alt="att.name" class="dm-image" />
                  </div>
                </div>
                <span v-if="message.evidenceHashes?.length" class="mono small muted">evidence hashes: {{ message.evidenceHashes.join(', ') }}</span>
              </article>
            </div>
            <div v-if="selectedDispute.status !== 'resolved'" class="message-compose">
              <input v-model="messageText" class="input" placeholder="Encrypted message to buyer, seller and arbitrator…" maxlength="4000" @keydown.enter.prevent="sendMessage" />
              <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'message'" @click="sendMessage">
                <Send :size="14" /> Send encrypted
              </button>
            </div>
          </div>

          <div v-if="selectedDispute.status === 'resolved' && (isBuyerFor(selectedDispute) || isSellerFor(selectedDispute))" class="dd-section">
            <h3>Review the arbitrator</h3>
            <div class="review-row">
              <select v-model.number="reviewRating" class="input">
                <option v-for="n in 5" :key="n" :value="n">{{ n }} / 5</option>
              </select>
              <input v-model="reviewComment" class="input" placeholder="Optional signed review comment" maxlength="400" />
              <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'review'" @click="submitReview">Publish review</button>
            </div>
          </div>
        </main>

        <main v-else class="panel dispute-detail empty-dispute">
          <Scale :size="28" />
          <h3>Select a dispute</h3>
          <p class="muted">Disputes opened by you or sent to you as arbitrator appear in the list.</p>
        </main>
      </div>

      <section class="panel disputes-section" data-testid="arbitrator-directory">
        <h2><UserCheck :size="17" /> Arbitrator directory &amp; profiles</h2>
        <p class="muted small">
          Profiles are self-signed kind-30075 events; identity is verified by signature, d tag and p tag. Reputation is
          aggregated from signed kind-30076 reviews. Anyone can publish a profile — the platform operator has no special
          arbitrator role.
        </p>
        <div v-if="arbitrators.length" class="directory-list">
          <article v-for="entry in arbitrators" :key="entry.profile.pubkey" class="directory-card">
            <div class="dlb-top">
              <strong>{{ entry.profile.name }}</strong>
              <span class="badge badge-green">Verified</span>
            </div>
            <span class="mono small">{{ shortNpub(entry.npub, 26, 10) }}</span>
            <span class="small">{{ entry.profile.description || 'Independent arbitrator' }}</span>
            <span class="small muted">
              {{ entry.profile.feePolicy.type === 'flat' ? `${entry.profile.feePolicy.flatFeeSats ?? 0} sats flat` : `${(entry.profile.feePolicy.percentBps ?? 0) / 100}% (min ${entry.profile.feePolicy.minFeeSats ?? 0} / max ${entry.profile.feePolicy.maxFeeSats ?? '∞'})` }}
              · {{ entry.profile.networks.join(', ') }}
            </span>
            <span class="small muted mono">payout {{ entry.profile.payoutAddress }}</span>
            <span class="small">
              {{ entry.reputation ? `Rating ${entry.reputation.averageRating}/5 (${entry.reputation.reviewCount} reviews)` : 'No reviews yet' }}
            </span>
          </article>
        </div>
        <div v-else class="banner banner-info">No arbitrator profiles discovered on the current relays yet.</div>

        <details class="profile-form">
          <summary>Publish / update my arbitrator profile (optional — anyone can arbitrate)</summary>
          <div class="form-grid">
            <label class="field"><span class="field-label">Display name</span><input v-model="profileForm.name" class="input" maxlength="80" /></label>
            <label class="field"><span class="field-label">Contact (optional)</span><input v-model="profileForm.contact" class="input" maxlength="160" /></label>
            <label class="field span-2"><span class="field-label">Description / experience</span><textarea v-model="profileForm.description" class="textarea" rows="2" maxlength="600"></textarea></label>
            <label class="field"><span class="field-label">Bitcoin payout address (leave empty to use key-derived wallet)</span><input v-model="profileForm.payoutAddress" class="input mono" /></label>
            <label class="field">
              <span class="field-label">Fee policy</span>
              <select v-model="profileForm.feeType" class="input">
                <option value="flat">Flat fee (sats)</option>
                <option value="percent">Percent of escrow (basis points)</option>
              </select>
            </label>
            <template v-if="profileForm.feeType === 'flat'">
              <label class="field"><span class="field-label">Flat fee (sats)</span><input v-model.number="profileForm.flatFeeSats" class="input" type="number" min="0" step="1" /></label>
            </template>
            <template v-else>
              <label class="field"><span class="field-label">Percent (basis points, 100 = 1%)</span><input v-model.number="profileForm.percentBps" class="input" type="number" min="0" max="10000" step="1" /></label>
              <label class="field"><span class="field-label">Minimum fee (sats)</span><input v-model.number="profileForm.minFeeSats" class="input" type="number" min="0" step="1" /></label>
              <label class="field"><span class="field-label">Maximum fee (sats)</span><input v-model.number="profileForm.maxFeeSats" class="input" type="number" min="0" step="1" /></label>
            </template>
            <div class="field span-2 networks-row">
              <span class="field-label">Supported networks</span>
              <label class="checkbox-row"><input v-model="profileForm.mainnet" type="checkbox" /> Mainnet</label>
              <label class="checkbox-row"><input v-model="profileForm.testnet" type="checkbox" /> Testnet</label>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-testid="publish-arbitrator-profile-btn" :disabled="busy === 'profile'" @click="publishProfile">
            <LoaderCircle v-if="busy === 'profile'" :size="14" class="spin" />
            <UserCheck v-else :size="14" />
            Publish signed arbitrator profile
          </button>
        </details>
      </section>
    </section>
  </div>
</template>

<style scoped>
.disputes-view { padding-bottom: 72px; }
.disputes-page { padding-top: 30px; display: flex; flex-direction: column; gap: 15px; }
.disputes-head { display: flex; justify-content: space-between; gap: 18px; flex-wrap: wrap; align-items: flex-end; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent-2); }
.page-title { margin-top: 8px; font-size: clamp(28px, 3.6vw, 42px); font-weight: 800; letter-spacing: -0.03em; }
.grad-text { background: var(--accent-grad); -webkit-background-clip: text; background-clip: text; color: transparent; }
.page-lead { margin-top: 10px; max-width: 760px; color: var(--text-soft); font-size: 14px; line-height: 1.6; }
.disputes-section { display: flex; flex-direction: column; gap: 9px; padding: 15px; border-radius: 16px; }
.disputes-section h2 { display: inline-flex; align-items: center; gap: 7px; font-size: 17px; font-weight: 750; }
.disputes-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; align-items: start; }
.disputes-list { display: flex; flex-direction: column; gap: 7px; padding: 12px; border-radius: 16px; }
.dispute-list-btn { text-align: left; display: flex; flex-direction: column; gap: 3px; padding: 9px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); color: var(--text-soft); cursor: pointer; }
.dispute-list-btn.active { border-color: rgba(217,122,108,0.5); background: rgba(217,122,108,0.08); }
.dlb-top { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
.dl-top strong, .dlb-top strong { font-size: 12.5px; color: var(--text); }
.dispute-detail { display: flex; flex-direction: column; gap: 13px; padding: 16px; border-radius: 17px; min-width: 0; }
.empty-dispute { align-items: center; justify-content: center; min-height: 240px; text-align: center; color: var(--faint); }
.dd-head { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; align-items: flex-start; }
.dd-head h2 { font-size: 20px; font-weight: 750; margin-top: 4px; }
.dd-badges { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 5px; }
.dd-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.dd-card { display: flex; flex-direction: column; gap: 3px; padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); font-size: 12.5px; }
.dd-card strong { color: var(--text); }
.field-label { font-size: 10.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.muted { color: var(--faint); }
.small { font-size: 11.5px; }
.block { display: block; }
.dd-section { display: flex; flex-direction: column; gap: 8px; padding-top: 10px; border-top: 1px solid var(--border); }
.dd-section h3 { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 720; }
.evidence-attach-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.decision-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.message-list { display: flex; flex-direction: column; gap: 8px; }
.dispute-message { padding: 9px 11px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); display: flex; flex-direction: column; gap: 4px; }
.dispute-message.mine { border-color: rgba(212,164,95,0.35); background: rgba(212,164,95,0.07); }
.dm-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.dm-text { font-size: 12.5px; color: var(--text-soft); white-space: pre-wrap; line-height: 1.5; }
.dm-attachments { display: flex; flex-direction: column; gap: 5px; }
.dm-attachment { display: flex; flex-direction: column; gap: 2px; }
.dm-image { max-width: 240px; max-height: 180px; border-radius: 9px; border: 1px solid var(--border); }
.message-compose { display: flex; gap: 7px; flex-wrap: wrap; }
.message-compose .input { flex: 1; min-width: 200px; }
.review-row { display: flex; gap: 7px; flex-wrap: wrap; }
.review-row .input { flex: 1; min-width: 140px; }
.pending-list { display: flex; flex-direction: column; gap: 8px; }
.pending-card { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; align-items: center; padding: 10px; border-radius: 11px; border: 1px solid var(--border); }
.directory-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
.directory-card { display: flex; flex-direction: column; gap: 3px; padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); font-size: 12px; }
.directory-card strong { color: var(--text); }
.profile-form summary { cursor: pointer; color: var(--text-soft); font-size: 13px; font-weight: 650; margin-top: 6px; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin: 10px 0; }
.span-2 { grid-column: 1 / -1; }
.field { display: flex; flex-direction: column; gap: 4px; }
.checkbox-row { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; }
.networks-row { flex-direction: row; align-items: center; gap: 14px; flex-wrap: wrap; }
.networks-row .field-label { width: 100%; }
.inline-link { color: #d6e6e2; text-decoration: underline; }
@media (max-width: 960px) {
  .disputes-layout { grid-template-columns: 1fr; }
  .dd-grid, .directory-list, .form-grid { grid-template-columns: 1fr; }
}
.quorum-gov-panel { display: flex; flex-direction: column; gap: 8px; }
.quorum-summary-line { display: flex; flex-direction: column; gap: 4px; }
.quorum-approvals-list { display: flex; flex-direction: column; gap: 5px; }
.quorum-approval-line { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); }
</style>
