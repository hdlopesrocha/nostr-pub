<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  Bitcoin,
  CircleCheck,
  CircleX,
  Copy,
  LoaderCircle,
  LockKeyhole,
  Send,
  ShieldCheck,
  Wallet,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import PaymentTrackingCard from './PaymentTrackingCard.vue'
import { escrowService, type EscrowContractRecord } from '../lib/escrowService'
import { effectiveEscrowConfig, orderService } from '../lib/orderService'
import { disputeService } from '../lib/disputeService'
import { paymentTracker } from '../lib/paymentTracker'
import {
  ESCROW_DEFAULT_FEE_SATS,
  getConfiguredEscrowNetwork,
  isValidBitcoinAddress,
  type EscrowNetwork,
} from '../lib/escrowBitcoin'
import { formatFiat, satsAmount, type FiatCurrency } from '../lib/fx'
import { nostr } from '../lib/nostr'
import { describeError, toast } from '../lib/ui'
import type { EscrowStatus } from '../lib/escrowProtocol'

const props = defineProps<{
  orderId: string
  buyerPubkey: string
  sellerPubkey: string
  orderStatus: 'locked' | 'paid'
  productName: string
  price: number | null
  currency: FiatCurrency | null
  storePaymentMethod?: 'lnurl' | 'btc'
  storePaymentValue?: string
}>()

const me = computed(() => nostr.pubkey.value)
const isBuyer = computed(() => me.value === props.buyerPubkey)
const isSeller = computed(() => me.value === props.sellerPubkey)
const marketOrder = computed(() => orderService.get(props.orderId) ?? null)
const isArbitrator = computed(() => {
  const contract = record.value?.contract
  return !!contract && contract.v === 2 && !!contract.arbitratorPubkey && me.value === contract.arbitratorPubkey
})
const trackedPayment = computed(() => paymentTracker.records.value.find((r) => r.orderId === props.orderId) ?? null)
const escrowModeLabel = computed(() => {
  const contract = record.value?.contract
  if (contract?.v === 2) return '2-of-3'
  if (contract?.v === 1) return '2-of-2'
  if (marketOrder.value) return '2-of-3'
  return '2-of-2'
})

const record = computed<EscrowContractRecord | undefined>(() => escrowService.recordFor(props.orderId))
const requests = computed(() => escrowService.requestsForOrder(props.orderId))
const outgoingRequest = computed(() => {
  const list = requests.value.filter((r) => r.fromMe && r.request.orderId === props.orderId)
  return list[list.length - 1] ?? null
})
const incomingRequest = computed(() => {
  const list = requests.value.filter(
    (r) => !r.fromMe && r.request.orderId === props.orderId && r.request.buyerPubkey === props.buyerPubkey,
  )
  return list[list.length - 1] ?? null
})

const contract = computed(() => record.value?.contract ?? null)
const state = computed(() => record.value?.state ?? null)
const rawStatus = computed<EscrowStatus | ''>(() => state.value?.status ?? '')
// In 2-of-3 escrow, coordination claims never override unverified on-chain reality in the UI.
const status = computed<EscrowStatus | ''>(() => {
  const current = rawStatus.value
  if (!current || contract.value?.v !== 2 || !trackedPayment.value) return current
  const tracked = trackedPayment.value
  const chain = tracked.chainState
  const unfunded = chain === 'AWAITING_PAYMENT' || chain === 'TRANSACTION_DETECTED' || chain === 'AWAITING_CONFIRMATIONS'
  if (unfunded && ['funded', 'delivered', 'releasing', 'disputed', 'under_arbitration', 'dispute_resolved', 'refund_pending'].includes(current)) {
    return 'accepted'
  }
  if (current === 'released' && tracked.state !== 'PAYMENT_RELEASED') return 'releasing'
  if (current === 'refunded' && tracked.state !== 'REFUNDED') return 'refund_pending'
  return current
})

const canStartEscrow = computed(
  () =>
    isBuyer.value &&
    !record.value &&
    !outgoingRequest.value &&
    (props.orderStatus === 'locked' || !!marketOrder.value || trackedPayment.value?.state === 'AWAITING_PAYMENT'),
)
const canAcceptRequest = computed(() => isSeller.value && !!incomingRequest.value && !contract.value)
const canAcceptOrder = computed(
  () => isSeller.value && !!marketOrder.value && !record.value?.matched && marketOrder.value.role === 'seller',
)

const showRequestStatus = computed(() => isBuyer.value && !!outgoingRequest.value && !record.value && !contract.value)
const visible = computed(
  () =>
    !!record.value ||
    !!contract.value ||
    canStartEscrow.value ||
    canAcceptRequest.value ||
    canAcceptOrder.value ||
    showRequestStatus.value ||
    (!!outgoingRequest.value && !!record.value),
)

const defaultNetwork = computed<EscrowNetwork>(() => getConfiguredEscrowNetwork())
const quoteSats = computed(() => {
  if (props.price === null || !props.currency) return null
  return satsAmount(props.price, props.currency)
})
const quoteFiat = computed(() => (props.price !== null && props.currency ? formatFiat(props.price, props.currency) : ''))

const networkName = computed(() => contract.value?.network ?? outgoingRequest.value?.request.network ?? incomingRequest.value?.request.network ?? defaultNetwork.value)
const networkLabel = computed(() => (networkName.value === 'testnet' ? 'Bitcoin testnet' : 'Bitcoin mainnet'))

function formatSats(sats: number): string {
  return `${sats.toLocaleString('en-US')} sats`
}
function satsToBtc(sats: number): string {
  return (sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '') || '0'
}

function statusLabel(value: EscrowStatus | ''): string {
  switch (value) {
    case 'proposed':
      return escrowModeLabel.value === '2-of-3'
        ? 'Proposed — waiting for buyer, seller and arbitrator signatures'
        : 'Proposed — waiting for buyer signature'
    case 'accepted':
      return 'Accepted — awaiting buyer funding'
    case 'funded':
      return 'Deposit verified — funds in Bitcoin escrow'
    case 'delivered':
      return 'Delivered — awaiting buyer confirmation'
    case 'releasing':
      return 'Release PSBT signed — awaiting second participant co-signature'
    case 'released':
      return 'Released — seller paid on-chain'
    case 'refund_pending':
      return 'Refund signed — awaiting counterparty co-signature'
    case 'refunded':
      return 'Refunded to buyer on-chain'
    case 'cancelled':
      return 'Cancelled — no funds moved'
    case 'disputed':
      return 'Disputed — evidence shared privately; funds remain in escrow'
    case 'under_arbitration':
      return 'Under arbitration — arbitrator reviewing encrypted evidence'
    case 'dispute_resolved':
      return 'Dispute resolved — awaiting on-chain release/refund signatures'
    default:
      return escrowModeLabel.value === '2-of-3' ? '2-of-3 Bitcoin escrow' : 'Bitcoin escrow'
  }
}

function statusBadgeClass(value: EscrowStatus | ''): string {
  if (value === 'released' || value === 'refunded') return 'badge-green'
  if (value === 'cancelled') return 'badge'
  if (value === 'disputed') return 'badge-red'
  if (value === 'proposed') return 'badge-amber'
  if (value === 'accepted') return 'badge-cyan'
  return 'badge-violet'
}

// ---------------------------------------------------------------------------
// Local action state / modals
// ---------------------------------------------------------------------------

const busyAction = ref('')
const error = ref('')

async function run(action: string, fn: () => Promise<unknown>, successMessage?: string): Promise<void> {
  if (busyAction.value) return
  error.value = ''
  busyAction.value = action
  try {
    await fn()
    if (successMessage) toast(successMessage, 'success')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busyAction.value = ''
  }
}

const showRequestModal = ref(false)
const requestRefundAddress = ref('')
const requestModalError = ref('')

function openRequestModal(): void {
  requestModalError.value = ''
  error.value = ''
  requestRefundAddress.value =
    outgoingRequest.value?.request.buyerRefundAddress ??
    escrowService.currentWallet(defaultNetwork.value).address
  showRequestModal.value = true
}

async function submitRequest(): Promise<void> {
  if (busyAction.value) return
  requestModalError.value = ''
  const address = requestRefundAddress.value.trim()
  if (!isValidBitcoinAddress(address, defaultNetwork.value)) {
    requestModalError.value = `Enter a valid ${defaultNetwork.value === 'testnet' ? 'testnet' : 'mainnet'} Bitcoin refund address`
    return
  }
  busyAction.value = 'request'
  try {
    await escrowService.requestEscrow(props.orderId, { refundAddress: address })
    showRequestModal.value = false
    toast('Escrow request sent via encrypted Nostr DM', 'success')
  } catch (err) {
    requestModalError.value = describeError(err)
  } finally {
    busyAction.value = ''
  }
}

const showAcceptModal = ref(false)
const sellerPayoutAddress = ref('')
const acceptModalError = ref('')

function openAcceptModal(): void {
  acceptModalError.value = ''
  error.value = ''
  const req = incomingRequest.value?.request
  const network = req?.network ?? defaultNetwork.value
  const storeAddr =
    props.storePaymentMethod === 'btc' && props.storePaymentValue && isValidBitcoinAddress(props.storePaymentValue, network)
      ? props.storePaymentValue.trim()
      : ''
  sellerPayoutAddress.value = storeAddr || escrowService.currentWallet(network).address
  showAcceptModal.value = true
}

async function submitAccept(): Promise<void> {
  if (busyAction.value) return
  acceptModalError.value = ''
  const network = incomingRequest.value?.request.network ?? defaultNetwork.value
  const address = sellerPayoutAddress.value.trim()
  if (!isValidBitcoinAddress(address, network)) {
    acceptModalError.value = `Enter a valid ${network === 'testnet' ? 'testnet' : 'mainnet'} Bitcoin payout address`
    return
  }
  busyAction.value = 'accept'
  try {
    await escrowService.acceptEscrowRequest(props.orderId, { payoutAddress: address })
    showAcceptModal.value = false
    toast('Self-escrow contract proposed on Nostr', 'success')
  } catch (err) {
    acceptModalError.value = describeError(err)
  } finally {
    busyAction.value = ''
  }
}

const copied = ref('')
let copyTimer: number | null = null
async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = label
    if (copyTimer !== null) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      copied.value = ''
      copyTimer = null
    }, 1500)
  } catch {
    toast('Copy failed — select the text manually', 'warning')
  }
}

const hasChainFunding = computed(() => {
  const s = trackedPayment.value?.state
  return s === 'ESCROW_FUNDED' || s === 'AWAITING_SELLER_FULFILMENT' || s === 'PRODUCT_SHIPPED' || s === 'AWAITING_BUYER_CONFIRMATION' || s === 'RELEASE_REQUESTED' || s === 'AWAITING_SIGNATURES' || s === 'DISPUTE_OPENED' || s === 'UNDER_ARBITRATION' || s === 'DISPUTE_RESOLVED'
})
const canSignContract = computed(() => {
  const rec = record.value
  if (!rec || !rec.contract || rec.matched) return false
  if (rec.contract.v === 2 && isArbitrator.value) return !rec.arbitratorSigned
  if (isBuyer.value) return rec.sellerSigned && !rec.buyerSigned
  if (isSeller.value) return !rec.sellerSigned
  return false
})
const canFund = computed(
  () =>
    status.value === 'accepted' &&
    !!state.value?.matched &&
    (isBuyer.value ||
      (contract.value?.v === 2 && (isSeller.value || isArbitrator.value))),
)
const canMarkDelivered = computed(() => isSeller.value && (status.value === 'funded' || (hasChainFunding.value && status.value !== 'delivered' && status.value !== 'released')))
const canRelease = computed(() => {
  const s = state.value
  if (!s || !contract.value) return false
  if (status.value === 'released' || status.value === 'refunded' || status.value === 'cancelled') return false
  if (!s.funded && !hasChainFunding.value) return false
  if (s.releasePsbt || s.refundPsbt) return false
  if (s.arbitrationDecision === 'refund' && s.disputed) return false
  if (isArbitrator.value) return s.disputed && s.arbitrationDecision === 'release'
  if (isBuyer.value) return s.delivered || (s.disputed && s.arbitrationDecision === 'release')
  if (isSeller.value && contract.value.v === 2) return s.delivered || s.arbitrationDecision === 'release'
  return false
})
const canFinalizeRelease = computed(() => {
  const action = state.value?.releasePsbt
  if (!action || !contract.value) return false
  if (!(isBuyer.value || isSeller.value || isArbitrator.value)) return false
  return status.value === 'releasing' && action.actorPubkey !== me.value
})
const canRequestRefund = computed(() => {
  if (!state.value || !contract.value) return false
  if (!(isBuyer.value || isSeller.value || isArbitrator.value)) return false
  if (!state.value.funded && !hasChainFunding.value) return false
  if (state.value.released || state.value.refunded || state.value.cancelled) return false
  if (state.value.releasePsbt || state.value.refundPsbt) return false
  if (status.value === 'releasing' || status.value === 'refund_pending') return false
  if (isArbitrator.value && (!state.value.disputed || state.value.arbitrationDecision !== 'refund')) return false
  if (state.value.disputed && state.value.arbitrationDecision === 'release') return false
  return true
})
const canFinalizeRefund = computed(() => {
  const action = state.value?.refundPsbt
  if (!action || !contract.value) return false
  if (!(isBuyer.value || isSeller.value || isArbitrator.value)) return false
  if (status.value !== 'refund_pending') return false
  return action.actorPubkey !== me.value
})
const canCancel = computed(
  () =>
    (isBuyer.value || isSeller.value) &&
    !!record.value?.matched &&
    status.value === 'accepted' &&
    !state.value?.funded,
)
const canDispute = computed(() => {
  const s = state.value
  if (!s || !contract.value) return false
  if (!(isBuyer.value || isSeller.value)) return false
  const funded = s.funded || hasChainFunding.value
  return (
    funded &&
    !s.released &&
    !s.refunded &&
    !s.cancelled &&
    !s.disputed &&
    !s.releasePsbt &&
    !s.refundPsbt &&
    status.value !== 'released' &&
    status.value !== 'refunded' &&
    status.value !== 'cancelled'
  )
})

const waitingCounterparty = computed(() => {
  if (!state.value) return ''
  if (status.value === 'releasing') {
    const actor = state.value.releasePsbt?.actorPubkey
    if (actor && actor !== me.value) return 'You can co-sign and broadcast the release transaction'
    return 'Waiting for a second participant to co-sign and broadcast the release transaction'
  }
  if (status.value === 'refund_pending') {
    const actor = state.value.refundPsbt?.actorPubkey
    return actor === me.value
      ? 'Waiting for another participant to co-sign and broadcast the refund transaction'
      : ''
  }
  if ((status.value === 'funded' || hasChainFunding.value) && isBuyer.value) return 'Seller can mark the order delivered once shipped'
  if (status.value === 'delivered' && isSeller.value) return 'Waiting for buyer to confirm delivery and release funds'
  if (status.value === 'proposed') {
    if (record.value?.contract?.v === 2) {
      if (!record.value.sellerSigned) return 'Waiting for seller to propose the 2-of-3 contract'
      if (!record.value.buyerSigned) return 'Waiting for buyer to co-sign the escrow contract'
      if (!record.value.arbitratorSigned) return 'Waiting for the selected arbitrator to co-sign the 2-of-3 contract'
    }
    if (isSeller.value) return 'Waiting for buyer to co-sign the escrow contract'
  }
  if (status.value === 'accepted' && isSeller.value) return 'Waiting for buyer to deposit BTC into the escrow address'
  if (status.value === 'under_arbitration') return 'Arbitrator is reviewing the encrypted evidence'
  return ''
})

async function acceptOrderForSeller(): Promise<void> {
  const order = marketOrder.value
  if (!order) return
  await run(
    'accept-order',
    () => escrowService.acceptOrder(props.orderId),
    '2-of-3 escrow contract proposed — waiting for buyer and arbitrator co-signatures',
  )
}

async function flagDispute(): Promise<void> {
  const order = marketOrder.value
  if (order) {
    await run(
      'dispute',
      () => disputeService.openDispute(props.orderId, 'other', 'Escrow disputed'),
      'Dispute opened — evidence can be added in Orders & Disputes',
    )
  } else {
    await run('dispute', () => escrowService.disputeEscrow(props.orderId, 'Escrow disputed'), 'Escrow flagged as disputed')
  }
}

const finalTxid = computed(() => state.value?.releasedAction?.payload.data.txid ?? state.value?.refundedAction?.payload.data.txid ?? '')
const finalAction = computed(() => state.value?.releasedAction ?? state.value?.refundedAction ?? null)
const fundingAction = computed(() => state.value?.funding ?? null)
const displayAmountSats = computed(() => {
  if (contract.value) return contract.value.amountSats
  if (incomingRequest.value) return incomingRequest.value.request.amountSats
  if (outgoingRequest.value) return outgoingRequest.value.request.amountSats
  return quoteSats.value
})
const displayFeeSats = computed(() => {
  if (contract.value) return contract.value.feeSats
  if (incomingRequest.value) return incomingRequest.value.request.feeSats
  if (outgoingRequest.value) return outgoingRequest.value.request.feeSats
  return ESCROW_DEFAULT_FEE_SATS
})
const displayFiat = computed(() => {
  if (contract.value) return formatFiat(contract.value.amountFiat, contract.value.currency)
  if (incomingRequest.value) return formatFiat(incomingRequest.value.request.amountFiat, incomingRequest.value.request.currency)
  if (outgoingRequest.value) return formatFiat(outgoingRequest.value.request.amountFiat, outgoingRequest.value.request.currency)
  return quoteFiat.value
})
</script>

<template>
  <div
    v-if="visible"
    class="escrow-panel"
    data-testid="escrow-panel"
    :data-escrow-status="status || (showRequestStatus ? 'requested' : canAcceptRequest ? 'request' : canAcceptOrder ? 'order_received' : '')"
  >
    <!-- Seller: accept immutable marketplace order and propose 2-of-3 contract -->
    <div v-if="canAcceptOrder" class="escrow-accept-card">
      <div class="escrow-accept-copy">
        <span class="escrow-title">
          <ShieldCheck :size="15" /> New 2-of-3 escrow order received
        </span>
        <p data-testid="escrow-order-info">
          {{ marketOrder?.snapshot.items.length }} item(s) · {{ marketOrder?.snapshot.totalSats.toLocaleString('en-US') }} sats +
          {{ marketOrder?.snapshot.arbitrator.feeSats.toLocaleString('en-US') }} sats arbitrator fee ·
          arbitrator <strong>{{ marketOrder?.snapshot.arbitrator.name }}</strong>
        </p>
        <p class="escrow-muted">
          Accepting creates the 2-of-3 P2WSH contract with the buyer, you and the selected independent arbitrator.
        </p>
      </div>
      <button
        type="button"
        class="btn btn-primary btn-sm escrow-accept-order-btn"
        data-testid="escrow-accept-order-btn"
        :disabled="!!busyAction"
        @click="acceptOrderForSeller"
      >
        <LoaderCircle v-if="busyAction === 'accept-order'" :size="14" class="spin" />
        <LockKeyhole v-else :size="14" />
        {{ busyAction === 'accept-order' ? 'Proposing…' : 'Accept order & propose 2-of-3 escrow' }}
      </button>
    </div>

    <!-- Buyer: start self escrow -->
    <div v-if="canStartEscrow" class="escrow-start">
      <div class="escrow-start-copy">
        <span class="escrow-title"><ShieldCheck :size="15" /> Bitcoin escrow · {{ escrowModeLabel }} multisig</span>
        <p>
          <template v-if="escrowModeLabel === '2-of-3'">
            Non-custodial 2-of-3 P2WSH escrow controlled by you, the seller and the independent arbitrator you selected
            in checkout. Any two of the three keys are required to move funds; no single party or platform can spend.
          </template>
          <template v-else>
            Legacy 2-of-2 P2WSH escrow controlled jointly by you and the seller. Both signatures are required to move
            funds; use a marketplace order for the full 2-of-3 arbitrator-protected flow.
          </template>
        </p>
      </div>
      <button
        type="button"
        class="btn btn-primary btn-sm escrow-start-btn"
        data-testid="escrow-start-btn"
        @click="openRequestModal"
      >
        <LockKeyhole :size="14" /> Pay with self escrow
      </button>
    </div>

    <!-- Buyer: request sent waiting for seller -->
    <div v-else-if="showRequestStatus && outgoingRequest" class="escrow-status-line">
      <span class="badge badge-amber"><LoaderCircle :size="11" class="spin" /> Escrow requested</span>
      <span class="escrow-summary">
        Waiting for seller to propose the {{ escrowModeLabel }} contract · {{ displayFiat }} · {{ formatSats(outgoingRequest.request.amountSats) }}
        · {{ networkLabel }}
      </span>
    </div>

    <!-- Seller: accept incoming escrow request -->
    <div v-else-if="canAcceptRequest && incomingRequest" class="escrow-accept-card">
      <div class="escrow-accept-copy">
        <span class="escrow-title">
          <ShieldCheck :size="15" /> Buyer requested self escrow
        </span>
        <p data-testid="escrow-request-info">
          {{ formatFiat(incomingRequest.request.amountFiat, incomingRequest.request.currency) }} ·
          {{ formatSats(incomingRequest.request.amountSats) }} ·
          <span class="mono">{{ incomingRequest.request.network }}</span> · fee {{ incomingRequest.request.feeSats }} sats
        </p>
        <p class="escrow-muted">
          Refund address: <code class="mono">{{ incomingRequest.request.buyerRefundAddress }}</code>
        </p>
      </div>
      <button
        type="button"
        class="btn btn-primary btn-sm escrow-accept-btn"
        data-testid="escrow-accept-btn"
        @click="openAcceptModal"
      >
        <LockKeyhole :size="14" /> Accept self escrow
      </button>
    </div>

    <!-- Contract / escrow workflow -->
    <template v-else-if="record && contract">
      <div class="escrow-head">
        <div class="escrow-head-left">
          <span class="escrow-title">
            <ShieldCheck :size="15" /> Self escrow
            <span class="badge" :class="statusBadgeClass(status)">{{ statusLabel(status) }}</span>
          </span>
          <span v-if="displayFiat" class="escrow-summary">
            {{ displayFiat }} · {{ formatSats(contract.amountSats) }} ({{ satsToBtc(contract.amountSats) }} BTC) · fee
            {{ contract.feeSats }} sats · {{ networkLabel }}
          </span>
        </div>
        <span class="badge badge-amber"><LockKeyhole :size="11" /> {{ escrowModeLabel }} P2WSH</span>
      </div>

      <!-- Proposed contract: buyer reviews and co-signs -->
      <template v-if="status === 'proposed'">
        <div class="escrow-contract-grid">
          <div class="escrow-kv">
            <span class="escrow-k">Escrow address</span>
            <code class="mono escrow-address" data-testid="escrow-address">{{ contract.escrowAddress }}</code>
            <button type="button" class="btn btn-outline btn-sm" @click="copyText(contract.escrowAddress, 'address')">
              <component :is="copied === 'address' ? CircleCheck : Copy" :size="13" /> Copy
            </button>
          </div>
          <div class="escrow-kv">
            <span class="escrow-k">Seller payout address</span>
            <code class="mono escrow-address">{{ contract.sellerPayoutAddress }}</code>
          </div>
          <div class="escrow-kv">
            <span class="escrow-k">Buyer refund address</span>
            <code class="mono escrow-address">{{ contract.buyerRefundAddress }}</code>
          </div>
        </div>
        <div v-if="contract.v === 2" class="escrow-contract-grid">
          <div class="escrow-kv">
            <span class="escrow-k">Arbitrator</span>
            <code class="mono escrow-address">{{ contract.arbitratorPubkey }}</code>
            <span class="escrow-muted">fee {{ (contract.arbitratorFeeSats ?? 0).toLocaleString('en-US') }} sats · payout {{ contract.arbitratorPayoutAddress }}</span>
          </div>
        </div>
        <p class="escrow-muted">
          Funds are held in a self-custodial {{ escrowModeLabel }} multisig script
          ({{ contract.v === 2 ? 'buyer + seller + arbitrator' : 'buyer + seller' }} Bitcoin keys). All participants
          must co-sign the identical contract on Nostr before funding.
        </p>
        <div class="escrow-actions">
          <button
            v-if="canSignContract"
            type="button"
            class="btn btn-primary btn-sm escrow-sign-btn"
            data-testid="escrow-sign-btn"
            :disabled="!!busyAction"
            @click="run('sign', () => escrowService.signEscrowContract(orderId), 'Escrow contract co-signed')"
          >
            <LoaderCircle v-if="busyAction === 'sign'" :size="14" class="spin" />
            <ShieldCheck v-else :size="14" />
            {{ busyAction === 'sign' ? 'Signing…' : isArbitrator ? 'Co-sign as arbitrator' : 'Sign escrow contract' }}
          </button>
          <span v-if="waitingCounterparty" class="escrow-wait">{{ waitingCounterparty }}</span>
        </div>
      </template>

      <!-- Accepted: buyer funds escrow address -->
      <template v-else-if="status === 'accepted'">
        <div class="escrow-contract-grid">
          <div class="escrow-kv">
            <span class="escrow-k">Escrow address ({{ escrowModeLabel }} multisig)</span>
            <code class="mono escrow-address" data-testid="escrow-address">{{ contract.escrowAddress }}</code>
            <button type="button" class="btn btn-outline btn-sm" @click="copyText(contract.escrowAddress, 'address')">
              <component :is="copied === 'address' ? CircleCheck : Copy" :size="13" /> Copy
            </button>
          </div>
          <div class="escrow-kv">
            <span class="escrow-k">Amount to deposit</span>
            <span class="escrow-amount" data-testid="escrow-amount">
              {{ formatSats(contract.amountSats) }} · {{ satsToBtc(contract.amountSats) }} BTC
            </span>
          </div>
          <div class="escrow-kv">
            <span class="escrow-k">Seller payout / buyer refund</span>
            <span class="mono escrow-small">
              {{ contract.sellerPayoutAddress }} / {{ contract.buyerRefundAddress }}
            </span>
          </div>
        </div>
        <p class="escrow-muted">
          Send the BTC deposit to the escrow address from any Bitcoin wallet.
          <template v-if="contract.v === 2">
            The 2-of-3 script <code class="mono">OP_2 &lt;buyer&gt; &lt;seller&gt; &lt;arbitrator&gt; OP_3 OP_CHECKMULTISIG</code>
            requires any two of the three keys. The disclosed arbitrator fee ({{ (contract.arbitratorFeeSats ?? 0).toLocaleString('en-US') }} sats)
            is paid only through the co-signed spend transaction. Deposit detection, confirmations and funding are
            verified on-chain — not from claims.
          </template>
          <template v-else>
            The 2-of-2 script <code class="mono">OP_2 &lt;buyer&gt; &lt;seller&gt; OP_2 OP_CHECKMULTISIG</code>
            requires both keys. After sending, verify the deposit against the blockchain.
          </template>
        </p>
        <div class="escrow-actions">
          <button
            v-if="canFund"
            type="button"
            class="btn btn-primary btn-sm escrow-fund-btn"
            data-testid="escrow-verify-funding-btn"
            :disabled="!!busyAction"
            @click="run('fund', () => escrowService.confirmEscrowFunding(orderId), 'Escrow deposit independently verified on-chain')"
          >
            <LoaderCircle v-if="busyAction === 'fund'" :size="14" class="spin" />
            <Bitcoin v-else :size="14" />
            {{ busyAction === 'fund' ? 'Checking deposit…' : isBuyer ? 'Verify deposit & mark funded' : 'Independently verify deposit' }}
          </button>
          <button
            v-if="canCancel"
            type="button"
            class="btn btn-ghost btn-sm escrow-cancel-btn"
            :disabled="!!busyAction"
            @click="run('cancel', () => escrowService.cancelEscrow(orderId), 'Self-escrow cancelled')"
          >
            Cancel escrow
          </button>
          <span v-if="waitingCounterparty" class="escrow-wait">{{ waitingCounterparty }}</span>
        </div>
      </template>

      <!-- Funded / delivered / releasing / disputed / arbitration -->
      <template v-else-if="['funded', 'delivered', 'releasing', 'disputed', 'under_arbitration', 'dispute_resolved'].includes(status)">
        <div class="escrow-contract-grid">
          <div class="escrow-kv">
            <span class="escrow-k">Escrow address</span>
            <code class="mono escrow-address" data-testid="escrow-address">{{ contract.escrowAddress }}</code>
          </div>
          <div v-if="fundingAction" class="escrow-kv">
            <span class="escrow-k">Deposit</span>
            <span class="mono escrow-small" data-testid="escrow-funding-tx">
              {{ fundingAction.payload.data.valueSats?.toLocaleString('en-US') }} sats · tx
              {{ fundingAction.payload.data.txid?.slice(0, 16) }}…:{{ fundingAction.payload.data.vout }}
            </span>
          </div>
          <div class="escrow-kv">
            <span class="escrow-k">Amount / fee</span>
            <span class="escrow-amount">
              {{ formatSats(contract.amountSats) }} · fee {{ contract.feeSats }} sats →
              seller {{ contract.sellerPayoutAddress }}
            </span>
          </div>
        </div>
        <p v-if="status === 'disputed'" class="escrow-note escrow-note-warn">
          <ShieldCheck :size="14" />
          <template v-if="contract.v === 2">
            Dispute opened. Evidence is shared privately via encrypted DMs with buyer, seller and arbitrator
            {{ contract.arbitratorPubkey?.slice(0, 16) }}…. Funds remain in the 2-of-3 multisig until two participants
            co-sign a release or refund.
          </template>
          <template v-else>
            Legacy 2-of-2 escrow has no third-party arbitrator. Funds remain locked until both parties co-sign a
            release or refund transaction.
          </template>
        </p>
        <p v-else-if="status === 'under_arbitration'" class="escrow-note escrow-note-warn">
          <ShieldCheck :size="14" /> Arbitrator accepted the dispute and is reviewing encrypted evidence. A decision can
          be executed with either party's co-signature (2 of 3).
        </p>
        <p v-else-if="status === 'dispute_resolved' && state?.arbitrationDecision" class="escrow-note">
          <ShieldCheck :size="14" /> Arbitrator decided: <strong>{{ state.arbitrationDecision }}</strong>.
          A matching {{ state.arbitrationDecision === 'release' ? 'release' : 'refund' }} PSBT must be co-signed by a
          second participant before broadcast.
        </p>
        <p v-else-if="status === 'releasing' && state?.releasePsbt" class="escrow-note">
          <Bitcoin :size="14" /> {{ state.releasePsbt.actorPubkey === buyerPubkey ? 'Buyer' : state.releasePsbt.actorPubkey === sellerPubkey ? 'Seller' : 'Arbitrator' }}
          signed release PSBT (fee {{ state.releasePsbt.payload.data.feeSats }} sats) paying
          {{ contract.sellerPayoutAddress }}{{ (contract.arbitratorFeeSats ?? 0) > 0 ? ` and arbitrator fee ${contract.arbitratorFeeSats} sats` : '' }}.
          A second participant co-signature and broadcast are required to move the escrowed BTC.
        </p>
        <p v-else-if="status === 'releasing' && isBuyer" class="escrow-wait">{{ waitingCounterparty }}</p>
        <div class="escrow-actions">
          <button
            v-if="canMarkDelivered"
            type="button"
            class="btn btn-primary btn-sm escrow-deliver-btn"
            data-testid="escrow-mark-delivered-btn"
            :disabled="!!busyAction"
            @click="run('deliver', () => escrowService.markDelivered(orderId), 'Order marked delivered')"
          >
            <LoaderCircle v-if="busyAction === 'deliver'" :size="14" class="spin" />
            <CircleCheck v-else :size="14" />
            {{ busyAction === 'deliver' ? 'Updating…' : 'Mark delivered' }}
          </button>
          <button
            v-if="canRelease"
            type="button"
            class="btn btn-primary btn-sm escrow-release-btn"
            data-testid="escrow-release-btn"
            :disabled="!!busyAction"
            @click="run('release', () => escrowService.createReleasePsbt(orderId), 'Release transaction signed — waiting for seller co-signature')"
          >
            <LoaderCircle v-if="busyAction === 'release'" :size="14" class="spin" />
            <Send v-else :size="14" />
            {{ busyAction === 'release' ? 'Signing release…' : 'Confirm delivery & release BTC' }}
          </button>
          <button
            v-if="canFinalizeRelease"
            type="button"
            class="btn btn-primary btn-sm escrow-finalize-release-btn"
            data-testid="escrow-release-finalize-btn"
            :disabled="!!busyAction"
            @click="run('finalize-release', () => escrowService.finalizeRelease(orderId), 'Escrow released — BTC paid to seller')"
          >
            <LoaderCircle v-if="busyAction === 'finalize-release'" :size="14" class="spin" />
            <Bitcoin v-else :size="14" />
            {{ busyAction === 'finalize-release' ? 'Co-signing & broadcasting…' : 'Co-sign release & pay me' }}
          </button>
          <button
            v-if="canRequestRefund"
            type="button"
            class="btn btn-outline btn-sm escrow-refund-btn"
            data-testid="escrow-refund-btn"
            :disabled="!!busyAction"
            @click="run('refund', () => escrowService.requestRefund(orderId), 'Refund PSBT signed — waiting for counterparty co-signature')"
          >
            <LoaderCircle v-if="busyAction === 'refund'" :size="14" class="spin" />
            <ArrowRight v-else :size="14" />
            {{ busyAction === 'refund' ? 'Signing refund…' : isSeller ? 'Refund buyer' : 'Request refund' }}
          </button>
          <button
            v-if="canDispute"
            type="button"
            class="btn btn-ghost btn-sm escrow-dispute-btn"
            :disabled="!!busyAction"
            @click="flagDispute"
          >
            Open dispute
          </button>
          <span v-if="waitingCounterparty && status !== 'releasing'" class="escrow-wait">{{ waitingCounterparty }}</span>
        </div>
      </template>

      <!-- Refund pending -->
      <template v-else-if="status === 'refund_pending' && state?.refundPsbt">
        <p class="escrow-note">
          <Wallet :size="14" /> Refund PSBT signed by {{ state.refundPsbt.actorPubkey === buyerPubkey ? 'buyer' : 'seller' }}
          (fee {{ state.refundPsbt.payload.data.feeSats }} sats) returning escrowed BTC to
          <code class="mono">{{ contract.buyerRefundAddress }}</code>. The counterparty must co-sign and broadcast it.
        </p>
        <div class="escrow-actions">
          <button
            v-if="canFinalizeRefund"
            type="button"
            class="btn btn-primary btn-sm escrow-finalize-refund-btn"
            data-testid="escrow-refund-finalize-btn"
            :disabled="!!busyAction"
            @click="run('finalize-refund', () => escrowService.finalizeRefund(orderId), 'Escrow refunded to buyer')"
          >
            <LoaderCircle v-if="busyAction === 'finalize-refund'" :size="14" class="spin" />
            <Wallet v-else :size="14" />
            {{ busyAction === 'finalize-refund' ? 'Co-signing & broadcasting…' : 'Co-sign & broadcast refund' }}
          </button>
          <span v-if="waitingCounterparty" class="escrow-wait">{{ waitingCounterparty }}</span>
        </div>
      </template>

      <!-- Terminal states: released / refunded / cancelled -->
      <template v-else>
        <p v-if="status === 'released'" class="escrow-note escrow-note-ok" data-testid="escrow-released">
          <CircleCheck :size="14" /> Escrow released — {{ formatSats(contract.amountSats - contract.feeSats) }} paid to
          the seller's payout address.
        </p>
        <p v-else-if="status === 'refunded'" class="escrow-note escrow-note-ok" data-testid="escrow-refunded">
          <CircleCheck :size="14" /> Escrow refunded — {{ formatSats(contract.amountSats - contract.feeSats) }} returned
          to the buyer's refund address.
        </p>
        <p v-else class="escrow-note">
          <CircleX :size="14" /> Escrow cancelled before any funds were deposited.
        </p>
        <div v-if="finalTxid" class="escrow-tx-line">
          <span class="escrow-k">Bitcoin transaction</span>
          <code class="mono escrow-txid" data-testid="escrow-txid">{{ finalTxid }}</code>
          <button type="button" class="btn btn-outline btn-sm" @click="copyText(finalTxid, 'txid')">
            <component :is="copied === 'txid' ? CircleCheck : Copy" :size="13" /> Copy
          </button>
          <span v-if="finalAction?.payload.data.txHex" class="escrow-muted mono">
            {{ finalAction.payload.data.txHex.length / 2 }} bytes raw tx
          </span>
        </div>
      </template>

    </template>

    <PaymentTrackingCard
      v-if="(record && contract) || trackedPayment"
      :order-id="orderId"
      :fiat-label="displayFiat || undefined"
    />

    <div v-if="error" class="banner banner-error escrow-error">
      <CircleX :size="15" />
      <span>{{ error }}</span>
    </div>

    <!-- Buyer request modal -->
    <BaseModal
      v-if="showRequestModal"
      title="Pay with self escrow"
      subtitle="Start a non-custodial Bitcoin escrow for this order. A protected escrow request is sent to the seller via encrypted Nostr DM."
      size="lg"
      :close-disabled="busyAction === 'request'"
      @close="showRequestModal = false"
    >
      <div class="escrow-modal-summary">
        <div class="escrow-modal-row">
          <span>Product</span>
          <strong>{{ productName }}</strong>
        </div>
        <div class="escrow-modal-row">
          <span>Amount</span>
          <strong>{{ quoteFiat }} · {{ quoteSats !== null ? formatSats(quoteSats) : '—' }} ({{ quoteSats !== null ? satsToBtc(quoteSats) : '—' }} BTC)</strong>
        </div>
        <div class="escrow-modal-row">
          <span>Network / escrow fee</span>
          <span>{{ networkLabel }} · {{ ESCROW_DEFAULT_FEE_SATS }} sats</span>
        </div>
        <div class="escrow-modal-row">
          <span>Escrow type</span>
          <span>{{ escrowModeLabel === '2-of-3' ? '2-of-3 P2WSH multisig (buyer + seller + independent arbitrator)' : 'Legacy 2-of-2 P2WSH multisig (buyer + seller)' }}</span>
        </div>
        <div v-if="marketOrder" class="escrow-modal-row">
          <span>Arbitrator / disclosed fee</span>
          <span>{{ marketOrder.snapshot.arbitrator.name }} · {{ marketOrder.snapshot.arbitrator.feeSats.toLocaleString('en-US') }} sats</span>
        </div>
      </div>
      <label class="field">
        <span class="field-label">Your Bitcoin refund address</span>
        <input v-model="requestRefundAddress" class="input mono" placeholder="bc1… refund address" autocomplete="off" />
        <span class="field-hint">
          Prefilled with a self-custodial address derived from your Nostr key. If the escrow is refunded, both parties
          co-sign a transaction paying this address.
        </span>
      </label>
      <div v-if="requestModalError" class="banner banner-error">
        <CircleX :size="15" />
        <span>{{ requestModalError }}</span>
      </div>
      <template #footer>
        <button type="button" class="btn btn-ghost" :disabled="busyAction === 'request'" @click="showRequestModal = false">
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-primary escrow-request-submit"
          data-testid="escrow-request-submit"
          :disabled="busyAction === 'request'"
          @click="submitRequest"
        >
          <LoaderCircle v-if="busyAction === 'request'" :size="15" class="spin" />
          <Send v-else :size="15" />
          {{ busyAction === 'request' ? 'Sending request…' : 'Send escrow request' }}
        </button>
      </template>
    </BaseModal>

    <!-- Seller accept modal -->
    <BaseModal
      v-if="showAcceptModal"
      title="Accept self escrow"
      :subtitle="`Publish a ${escrowModeLabel} Bitcoin escrow contract for this order. All participants must co-sign identical terms, then the buyer funds the escrow address.`"
      size="lg"
      :close-disabled="busyAction === 'accept'"
      @close="showAcceptModal = false"
    >
      <div v-if="incomingRequest" class="escrow-modal-summary">
        <div class="escrow-modal-row">
          <span>Product</span>
          <strong>{{ incomingRequest.request.productName }}</strong>
        </div>
        <div class="escrow-modal-row">
          <span>Escrow amount</span>
          <strong>
            {{ formatFiat(incomingRequest.request.amountFiat, incomingRequest.request.currency) }} ·
            {{ formatSats(incomingRequest.request.amountSats) }} ({{ satsToBtc(incomingRequest.request.amountSats) }} BTC)
          </strong>
        </div>
        <div class="escrow-modal-row">
          <span>Buyer refund address</span>
          <code class="mono">{{ incomingRequest.request.buyerRefundAddress }}</code>
        </div>
        <div class="escrow-modal-row">
          <span>Network / fee</span>
          <span>{{ incomingRequest.request.network }} · {{ incomingRequest.request.feeSats }} sats</span>
        </div>
      </div>
      <label class="field">
        <span class="field-label">Your Bitcoin payout address</span>
        <input v-model="sellerPayoutAddress" class="input mono" placeholder="bc1… payout address" autocomplete="off" />
        <span class="field-hint">
          Release transactions pay this address after the buyer confirms delivery. Prefilled with a self-custodial
          address derived from your Nostr key unless your store has a BTC wallet address configured.
        </span>
      </label>
      <div v-if="acceptModalError" class="banner banner-error">
        <CircleX :size="15" />
        <span>{{ acceptModalError }}</span>
      </div>
      <template #footer>
        <button type="button" class="btn btn-ghost" :disabled="busyAction === 'accept'" @click="showAcceptModal = false">
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-primary escrow-accept-submit"
          data-testid="escrow-accept-submit"
          :disabled="busyAction === 'accept'"
          @click="submitAccept"
        >
          <LoaderCircle v-if="busyAction === 'accept'" :size="15" class="spin" />
          <ShieldCheck v-else :size="15" />
          {{ busyAction === 'accept' ? 'Publishing contract…' : 'Publish escrow contract' }}
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.escrow-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 13px;
  border-radius: 13px;
  border: 1px solid rgba(212, 164, 95, 0.28);
  background:
    linear-gradient(135deg, rgba(212, 164, 95, 0.07), transparent 55%),
    rgba(255, 255, 255, 0.025);
  font-size: 12.5px;
}
.escrow-start,
.escrow-accept-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.escrow-start-copy,
.escrow-accept-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 200px;
  flex: 1;
}
.escrow-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text);
}
.escrow-title svg {
  color: var(--accent-2);
}
.escrow-start-copy p,
.escrow-accept-copy p {
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
}
.escrow-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.escrow-head-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.escrow-summary {
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.45;
}
.escrow-status-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.escrow-contract-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.escrow-kv {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
}
.escrow-k {
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  flex: none;
  min-width: 140px;
}
.escrow-address {
  font-size: 11px;
  color: var(--text-soft);
  word-break: break-all;
  flex: 1;
  min-width: 0;
}
.escrow-amount {
  color: var(--text);
  font-weight: 650;
}
.escrow-small {
  font-size: 10.5px;
  color: var(--muted);
  word-break: break-all;
}
.escrow-muted {
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
  margin: 0;
}
.escrow-mini {
  font-size: 10.5px;
  color: var(--faint);
}
.escrow-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.escrow-wait {
  color: var(--muted);
  font-size: 11.5px;
  font-style: italic;
}
.escrow-note {
  display: inline-flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-size: 11.5px;
  line-height: 1.5;
}
.escrow-note svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}
.escrow-note-ok {
  border-color: rgba(143, 184, 138, 0.32);
  background: rgba(143, 184, 138, 0.08);
  color: #d6e8d2;
}
.escrow-note-ok svg {
  color: var(--green);
}
.escrow-note-warn {
  border-color: rgba(224, 179, 109, 0.3);
  background: rgba(224, 179, 109, 0.07);
  color: #f3d59f;
}
.escrow-note-warn svg {
  color: var(--amber);
}
.escrow-tx-line {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.escrow-txid {
  font-size: 11px;
  color: #d6e8d2;
  word-break: break-all;
  flex: 1;
  min-width: 0;
}
.escrow-modal-summary {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.escrow-modal-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.escrow-modal-row > span:first-child {
  color: var(--muted);
}
.escrow-modal-row strong {
  font-weight: 650;
  text-align: right;
}
.escrow-modal-row code {
  font-size: 11px;
  word-break: break-all;
}
.escrow-error {
  margin-top: 2px;
}
</style>
