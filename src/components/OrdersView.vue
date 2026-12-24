<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ArrowLeft,
  Bitcoin,
  CircleCheck,
  CircleX,
  Clock,
  MessageSquare,
  Package,
  ShieldCheck,
  Store,
  Truck,
} from '@lucide/vue'
import EscrowPanel from './EscrowPanel.vue'
import PaymentTrackingCard from './PaymentTrackingCard.vue'
import { orderService, effectiveEscrowConfig } from '../lib/orderService'
import { escrowService } from '../lib/escrowService'
import { disputeService } from '../lib/disputeService'
import { paymentTracker } from '../lib/paymentTracker'
import { messengerService } from '../lib/messengerService'
import {
  PAYMENT_STATE_LABELS,
  paymentStateLabel,
  type OrderRecordV2,
  type OrderState,
  type OrderTimelineEvent,
} from '../lib/orderProtocol'
import { DISPUTE_REASONS, DISPUTE_REASON_LABELS, type DisputeReason } from '../lib/disputeProtocol'
import { formatMinor, minorToFiat } from '../lib/fx'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

const tab = ref<'buyer' | 'seller'>('buyer')
const selectedId = ref('')
const selectedOrder = computed<OrderRecordV2 | null>(() => {
  if (selectedId.value) {
    const found = orderService.get(selectedId.value)
    if (found) return found
  }
  const list = tab.value === 'buyer' ? orderService.buyerOrders() : orderService.sellerOrders()
  return list[0] ?? null
})
const buyerOrders = computed(() => orderService.buyerOrders())
const sellerOrders = computed(() => orderService.sellerOrders())
const visibleOrders = computed(() => (tab.value === 'buyer' ? buyerOrders.value : sellerOrders.value))
const activeOrders = computed(() =>
  visibleOrders.value.filter((order) => !['PAYMENT_RELEASED', 'REFUNDED', 'CANCELLED'].includes(order.state)),
)
const historyOrders = computed(() =>
  visibleOrders.value.filter((order) => ['PAYMENT_RELEASED', 'REFUNDED', 'CANCELLED'].includes(order.state)),
)

const tracked = computed(() => (selectedOrder.value ? paymentTracker.records.value.find((r) => r.orderId === selectedOrder.value?.snapshot.orderId) : null))
const escrow = computed(() => (selectedOrder.value ? escrowService.recordFor(selectedOrder.value.snapshot.orderId) : null))
const escrowConfig = computed(() => (selectedOrder.value ? effectiveEscrowConfig(selectedOrder.value) : null))
const dispute = computed(() => (selectedOrder.value ? disputeService.forOrder(selectedOrder.value.snapshot.orderId) : null))
const state = computed<OrderState>(() => tracked.value?.state ?? selectedOrder.value?.state ?? 'AWAITING_PAYMENT')
const snapshot = computed(() => selectedOrder.value?.snapshot ?? null)
const displayFiat = computed(() => {
  const s = snapshot.value
  if (!s) return ''
  return `${formatMinor(s.totalMinor, s.currency)} (${s.currency})`
})

const shippingCarrier = ref('')
const shippingTracking = ref('')
const showDisputeForm = ref(false)
const disputeReason = ref<DisputeReason>('not_delivered')
const disputeDescription = ref('')
const busy = ref('')
const error = ref('')

function parseHashOrder(): void {
  try {
    const q = location.hash.split('?')[1] ?? ''
    const id = new URLSearchParams(q).get('order') ?? ''
    if (id) selectedId.value = id
  } catch {
    /* ignore */
  }
}

function onHashChange(): void {
  parseHashOrder()
}

onMounted(() => {
  parseHashOrder()
  window.addEventListener('hashchange', onHashChange)
})
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange))

function selectOrder(order: OrderRecordV2): void {
  selectedId.value = order.snapshot.orderId
  error.value = ''
  location.hash = `#/orders?order=${encodeURIComponent(order.snapshot.orderId)}`
}

function badgeClass(value: OrderState): string {
  if (value === 'PAYMENT_RELEASED' || value === 'REFUNDED' || value === 'ESCROW_FUNDED') return 'badge-green'
  if (value === 'DISPUTE_OPENED' || value === 'UNDER_ARBITRATION' || value === 'RECOVERY_REQUIRED') return 'badge-red'
  if (value === 'ESCROW_EXPIRED' || value === 'AWAITING_PAYMENT' || value === 'TRANSACTION_DETECTED' || value === 'AWAITING_CONFIRMATIONS') return 'badge-amber'
  return 'badge-cyan'
}

function timelineLabel(event: OrderTimelineEvent): string {
  const labels: Record<OrderTimelineEvent['kind'], string> = {
    application: 'App',
    nostr: 'Nostr',
    bitcoin_transaction: 'Bitcoin tx',
    blockchain_confirmation: 'Blockchain',
    user_action: 'User',
    arbitrator_decision: 'Arbitrator',
    dispute: 'Dispute',
    payment: 'Payment',
  }
  return labels[event.kind]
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

async function markShipped(): Promise<void> {
  const order = selectedOrder.value
  if (!order) return
  await run(
    'shipped',
    () =>
      orderService.markShipped(order.snapshot.orderId, {
        ...(shippingCarrier.value.trim() ? { carrier: shippingCarrier.value.trim() } : {}),
        ...(shippingTracking.value.trim() ? { trackingNumber: shippingTracking.value.trim() } : {}),
      }),
    'Order marked shipped and encrypted update sent to buyer',
  )
}

async function submitDispute(): Promise<void> {
  const order = selectedOrder.value
  if (!order) return
  await run(
    'dispute',
    async () => {
      await disputeService.openDispute(order.snapshot.orderId, disputeReason.value, disputeDescription.value)
      showDisputeForm.value = false
      disputeDescription.value = ''
    },
    'Dispute opened — encrypted evidence can be submitted in Disputes',
  )
}

async function messagePeer(): Promise<void> {
  const order = selectedOrder.value
  if (!order) return
  const peer = order.role === 'buyer' ? order.snapshot.sellerPubkey : order.snapshot.buyerPubkey
  const name = order.role === 'buyer' ? order.snapshot.storeName : order.snapshot.buyerName
  await messengerService.ensureContact(peer, name)
  location.hash = `#/messenger?peer=${peer}`
}

async function verifyDepositNow(): Promise<void> {
  const order = selectedOrder.value
  if (!order) return
  await run(
    'verify-deposit',
    async () => {
      const res = await escrowService.verifyEscrowDeposit(order.snapshot.orderId)
      if (!res.found) throw new Error('No deposit found at the escrow address yet')
      if (!res.confirmed) throw new Error(`Deposit found with ${res.confirmations}/${res.requiredConfirmations} confirmations`)
      await paymentTracker.refreshOrder(order.snapshot.orderId)
    },
    'Deposit independently verified against the blockchain',
  )
}
</script>

<template>
  <div class="orders-view">
    <section class="orders-page container">
      <div class="orders-head">
        <div>
          <span class="eyebrow"><Package :size="13" /> Order management</span>
          <h1 class="page-title">Orders &amp; <span class="grad-text">escrow tracking.</span></h1>
          <p class="page-lead">
            Buyer and seller dashboards with immutable order snapshots, 2-of-3 escrow coordination, disputes, and
            real-time blockchain verification of deposits, confirmations, releases and refunds.
          </p>
        </div>
        <div class="orders-head-actions">
          <a class="btn btn-outline btn-sm" href="#/products">Browse marketplace</a>
          <a class="btn btn-outline btn-sm" href="#/disputes"><ShieldCheck :size="14" /> Disputes &amp; arbitration</a>
        </div>
      </div>

      <div class="orders-tabs" role="tablist">
        <button type="button" class="orders-tab" :class="{ active: tab === 'buyer' }" data-testid="orders-tab-buyer" @click="tab = 'buyer'">
          Buyer orders <span class="count-pill">{{ buyerOrders.length }}</span>
        </button>
        <button type="button" class="orders-tab" :class="{ active: tab === 'seller' }" data-testid="orders-tab-seller" @click="tab = 'seller'">
          Seller orders <span class="count-pill">{{ sellerOrders.length }}</span>
        </button>
      </div>

      <div v-if="!visibleOrders.length" class="empty-card panel">
        <span class="empty-icon"><Package :size="26" /></span>
        <h3>{{ tab === 'buyer' ? 'No purchases yet' : 'No incoming orders yet' }}</h3>
        <p v-if="tab === 'buyer'">Add products to your cart and complete checkout to create encrypted seller-specific orders.</p>
        <p v-else>Orders from buyers arrive privately as encrypted Nostr DMs. Share your store link with buyers.</p>
        <a v-if="tab === 'buyer'" class="btn btn-primary" href="#/products">Browse products</a>
        <a v-else class="btn btn-primary" href="#/stores">Open your store</a>
      </div>

      <div v-else class="orders-layout">
        <aside class="orders-list panel" data-testid="orders-list">
          <template v-for="section in [
            { title: 'Active', list: activeOrders },
            { title: 'Completed / history', list: historyOrders },
          ]" :key="section.title">
            <template v-if="section.list.length">
              <span class="list-section-title">{{ section.title }} ({{ section.list.length }})</span>
              <button
                v-for="order in section.list"
                :key="order.snapshot.orderId"
                type="button"
                class="order-list-btn"
                :class="{ active: selectedOrder?.snapshot.orderId === order.snapshot.orderId }"
                :data-order-id="order.snapshot.orderId"
                @click="selectOrder(order)"
              >
                <div class="olb-top">
                  <strong>{{ order.role === 'buyer' ? order.snapshot.storeName : order.snapshot.buyerName }}</strong>
                  <span class="badge" :class="badgeClass(paymentTracker.get(order.snapshot.orderId)?.state ?? order.state)">
                    {{ paymentStateLabel(paymentTracker.get(order.snapshot.orderId)?.state ?? order.state) }}
                  </span>
                </div>
                <span class="olb-items">{{ order.snapshot.items.map((item) => `${item.quantity}× ${item.name}`).join(', ') }}</span>
                <span class="olb-meta mono">
                  {{ order.snapshot.totalSats.toLocaleString('en-US') }} sats · {{ order.snapshot.orderId.slice(0, 14) }}…
                </span>
              </button>
            </template>
          </template>
        </aside>

        <main v-if="selectedOrder && snapshot" class="order-detail panel" data-testid="order-detail">
          <div class="od-head">
            <div>
              <span class="mono od-id">{{ snapshot.orderId }}</span>
              <h2>
                {{ selectedOrder.role === 'buyer' ? `Purchase from ${snapshot.storeName}` : `Sale to ${snapshot.buyerName}` }}
              </h2>
              <span class="badge" :class="badgeClass(state)" data-testid="order-state">{{ paymentStateLabel(state) }}</span>
            </div>
            <div class="od-head-actions">
              <button type="button" class="btn btn-outline btn-sm" @click="messagePeer"><MessageSquare :size="14" /> Message {{ selectedOrder.role === 'buyer' ? 'seller' : 'buyer' }}</button>
              <a v-if="dispute" class="btn btn-outline btn-sm" href="#/disputes">Open dispute workspace</a>
            </div>
          </div>

          <div v-if="error" class="banner banner-error"><CircleX :size="15" /><span>{{ error }}</span></div>

          <div class="od-grid">
            <div class="od-card">
              <span class="field-label">Buyer</span>
              <strong>{{ snapshot.buyerName }}</strong>
              <span class="mono">{{ shortNpub(snapshot.buyerPubkey, 24, 8) }}</span>
            </div>
            <div class="od-card">
              <span class="field-label">Seller</span>
              <strong>{{ snapshot.storeName }}</strong>
              <span class="mono">{{ shortNpub(snapshot.sellerPubkey, 24, 8) }}</span>
            </div>
            <div class="od-card">
              <span class="field-label">Immutable terms hash</span>
              <code class="mono">{{ snapshot.termsHash.slice(0, 32) }}…</code>
              <span class="muted">Created {{ new Date(snapshot.createdAt).toLocaleString() }}</span>
            </div>
            <div class="od-card">
              <span class="field-label">Expiration policy</span>
              <span>{{ snapshot.expirationPolicy }}</span>
              <span class="muted">Expires {{ new Date(snapshot.expiresAt).toLocaleString() }}</span>
            </div>
          </div>

          <div class="od-section">
            <h3>Agreed order snapshot</h3>
            <table class="od-table">
              <thead><tr><th>Product</th><th>Qty</th><th>Unit at checkout</th><th>Line subtotal</th><th>sats</th></tr></thead>
              <tbody>
                <tr v-for="item in snapshot.items" :key="`${item.productId}-${item.variantId ?? ''}`">
                  <td>
                    {{ item.name }}
                    <span v-if="item.variantName" class="muted"> · {{ item.variantName }}</span>
                    <span v-if="item.description" class="muted block small">{{ item.description }}</span>
                  </td>
                  <td class="mono">{{ item.quantity }}</td>
                  <td class="mono">{{ formatMinor(item.unitPriceMinor, item.currency) }}</td>
                  <td class="mono">{{ formatMinor(item.lineSubtotalMinor, item.currency) }}</td>
                  <td class="mono">{{ item.lineSats.toLocaleString('en-US') }}</td>
                </tr>
              </tbody>
            </table>
            <div class="od-totals">
              <span>Subtotal: <strong>{{ formatMinor(snapshot.subtotalMinor, snapshot.currency) }}</strong></span>
              <span>Shipping: <strong>{{ formatMinor(snapshot.shippingMinor, snapshot.currency) }}</strong></span>
              <span>Order total: <strong>{{ formatMinor(snapshot.totalMinor, snapshot.currency) }} · {{ snapshot.totalSats.toLocaleString('en-US') }} sats</strong></span>
              <span>Arbitrator fee: <strong>{{ snapshot.arbitrator.feeSats.toLocaleString('en-US') }} sats</strong></span>
              <span>Escrow deposit: <strong class="mono">{{ snapshot.escrowAmountSats.toLocaleString('en-US') }} sats</strong></span>
            </div>
          </div>

          <div v-if="snapshot.shipping" class="od-section">
            <h3>Delivery details <span class="badge"><ShieldCheck :size="11" /> shared only via encrypted DMs</span></h3>
            <p class="od-shipping">
              {{ snapshot.shipping.name }} · {{ snapshot.shipping.addressLine1 }}
              <template v-if="snapshot.shipping.addressLine2"> · {{ snapshot.shipping.addressLine2 }}</template>
              · {{ snapshot.shipping.city }} {{ snapshot.shipping.postalCode }} · {{ snapshot.shipping.country }}
              <template v-if="snapshot.shipping.notes"><br />Notes: {{ snapshot.shipping.notes }}</template>
            </p>
          </div>

          <div class="od-section">
            <h3><ShieldCheck :size="15" /> Escrow participants &amp; configuration</h3>
            <div class="od-grid">
              <div class="od-card">
                <span class="field-label">Independent arbitrator</span>
                <strong>{{ snapshot.arbitrator.name }}</strong>
                <span class="mono">{{ shortNpub(snapshot.arbitrator.pubkey, 24, 8) }}</span>
              </div>
              <div class="od-card">
                <span class="field-label">Escrow script</span>
                <strong>2-of-3 P2WSH multisig</strong>
                <span class="muted">Network: {{ escrowConfig?.network ?? snapshot.escrow.network }} · {{ escrowConfig?.confirmationTarget ?? snapshot.escrow.confirmationTarget }} confirmation(s)</span>
              </div>
              <div class="od-card">
                <span class="field-label">Deposit address</span>
                <code class="mono">{{ escrowConfig?.escrowAddress || 'Generated after seller &amp; arbitrator co-sign the escrow contract' }}</code>
              </div>
              <div class="od-card">
                <span class="field-label">Recovery policy</span>
                <span>2-of-3 only: two participants can always cooperate; no unilateral recovery exists if two disappear.</span>
              </div>
            </div>
          </div>

          <div class="od-section">
            <h3><Bitcoin :size="15" /> Real-time payment tracking</h3>
            <PaymentTrackingCard :order-id="snapshot.orderId" :fiat-label="displayFiat" />
            <div v-if="selectedOrder.role === 'buyer' || selectedOrder.role === 'seller'" class="od-inline-actions">
              <button type="button" class="btn btn-outline btn-sm" :disabled="busy === 'verify-deposit'" @click="verifyDepositNow">
                <CircleCheck :size="14" /> Independently verify deposit on-chain
              </button>
            </div>
          </div>

          <div class="od-section">
            <h3><ShieldCheck :size="15" /> Escrow actions</h3>
            <EscrowPanel
              :order-id="snapshot.orderId"
              :buyer-pubkey="snapshot.buyerPubkey"
              :seller-pubkey="snapshot.sellerPubkey"
              :order-status="state === 'AWAITING_PAYMENT' || state === 'TRANSACTION_DETECTED' || state === 'AWAITING_CONFIRMATIONS' ? 'locked' : 'paid'"
              :product-name="snapshot.items.map((item) => item.name).join(', ')"
              :price="minorToFiat(snapshot.totalMinor)"
              :currency="snapshot.currency"
              store-payment-method="btc"
              :store-payment-value="snapshot.escrow.sellerPayoutAddress"
            />
          </div>

          <div v-if="selectedOrder.role === 'seller'" class="od-section">
            <h3><Truck :size="15" /> Seller fulfilment</h3>
            <div class="ship-form">
              <input v-model="shippingCarrier" class="input" placeholder="Carrier (optional)" maxlength="80" />
              <input v-model="shippingTracking" class="input" placeholder="Tracking number (optional)" maxlength="120" />
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-testid="order-mark-shipped-btn"
                :disabled="busy === 'shipped'"
                @click="markShipped"
              >
                <Truck :size="14" /> Mark shipped
              </button>
            </div>
            <p class="muted small">Shipping status is coordination only; payment release still requires two Bitcoin signatures and on-chain verification.</p>
          </div>

          <div class="od-section">
            <h3><ShieldCheck :size="15" /> Dispute</h3>
            <div v-if="dispute" class="banner banner-info">
              <span>
                Dispute <code class="mono">{{ dispute.disputeId.slice(0, 18) }}…</code> · status
                <strong>{{ dispute.status.replace('_', ' ') }}</strong>
                <template v-if="dispute.decision"> · decision <strong>{{ dispute.decision }}</strong></template>
                · <a class="inline-link" href="#/disputes">open evidence &amp; arbitration workspace</a>
              </span>
            </div>
            <template v-else>
              <button
                v-if="state === 'ESCROW_FUNDED' || state === 'AWAITING_SELLER_FULFILMENT' || state === 'PRODUCT_SHIPPED' || state === 'AWAITING_BUYER_CONFIRMATION' || state === 'RELEASE_REQUESTED' || state === 'AWAITING_SIGNATURES'"
                type="button"
                class="btn btn-outline btn-sm"
                data-testid="order-open-dispute-btn"
                @click="showDisputeForm = !showDisputeForm"
              >
                Open dispute
              </button>
              <div v-if="showDisputeForm" class="dispute-form">
                <label class="field">
                  <span class="field-label">Reason</span>
                  <select v-model="disputeReason" class="input" data-testid="dispute-reason-select">
                    <option v-for="reason in DISPUTE_REASONS" :key="reason" :value="reason">
                      {{ DISPUTE_REASON_LABELS[reason] }}
                    </option>
                  </select>
                </label>
                <label class="field">
                  <span class="field-label">Private description (sent only via encrypted DMs to seller &amp; arbitrator)</span>
                  <textarea v-model="disputeDescription" class="textarea" rows="3" maxlength="2000" data-testid="dispute-description-input"></textarea>
                </label>
                <button type="button" class="btn btn-primary btn-sm" data-testid="dispute-submit-btn" :disabled="busy === 'dispute'" @click="submitDispute">
                  Submit dispute
                </button>
              </div>
            </template>
          </div>

          <div class="od-section">
            <h3><Clock :size="15" /> Chronological timeline</h3>
            <ol class="timeline" data-testid="order-timeline">
              <li v-for="event in [...selectedOrder.timeline].sort((a, b) => a.at - b.at)" :key="event.id" :data-timeline-kind="event.kind">
                <span class="tl-dot" :class="`kind-${event.kind}`"></span>
                <div class="tl-body">
                  <span class="tl-top">
                    <span class="badge">{{ timelineLabel(event) }}</span>
                    <strong>{{ event.title }}</strong>
                    <span class="mono tl-time">{{ new Date(event.at).toLocaleString() }}</span>
                  </span>
                  <span v-if="event.detail" class="tl-detail">{{ event.detail }}</span>
                  <span v-if="event.txid" class="mono tl-detail">tx {{ event.txid }}<template v-if="event.confirmations !== undefined"> · {{ event.confirmations }} conf.</template></span>
                </div>
              </li>
            </ol>
          </div>
        </main>
      </div>
    </section>
  </div>
</template>

<style scoped>
.orders-view { padding-bottom: 72px; }
.orders-page { padding-top: 30px; display: flex; flex-direction: column; gap: 15px; }
.orders-head { display: flex; justify-content: space-between; gap: 18px; flex-wrap: wrap; align-items: flex-end; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent-2); }
.page-title { margin-top: 8px; font-size: clamp(28px, 3.6vw, 42px); font-weight: 800; letter-spacing: -0.03em; }
.grad-text { background: var(--accent-grad); -webkit-background-clip: text; background-clip: text; color: transparent; }
.page-lead { margin-top: 10px; max-width: 720px; color: var(--text-soft); font-size: 14px; line-height: 1.6; }
.orders-head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.orders-tabs { display: inline-flex; gap: 5px; padding: 4px; border-radius: 12px; border: 1px solid var(--border); align-self: flex-start; background: rgba(255,255,255,0.025); }
.orders-tab { display: inline-flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px; border-radius: 8px; border: 0; background: transparent; color: var(--muted); font-size: 12.5px; font-weight: 650; cursor: pointer; }
.orders-tab.active { background: rgba(212,164,95,0.2); color: #f6ead8; box-shadow: inset 0 0 0 1px rgba(212,164,95,0.34); }
.count-pill { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; padding: 0 5px; border-radius: 99px; background: rgba(255,255,255,0.08); font-size: 10.5px; }
.orders-layout { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 14px; align-items: start; }
.orders-list { display: flex; flex-direction: column; gap: 6px; padding: 11px; border-radius: 16px; }
.list-section-title { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--faint); margin-top: 8px; }
.order-list-btn { text-align: left; display: flex; flex-direction: column; gap: 4px; padding: 9px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); color: var(--text-soft); cursor: pointer; }
.order-list-btn.active { border-color: rgba(212,164,95,0.45); background: rgba(212,164,95,0.12); }
.olb-top { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
.olb-top strong { font-size: 12.5px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.olb-items { font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.olb-meta { font-size: 10.5px; color: var(--faint); }
.order-detail { display: flex; flex-direction: column; gap: 13px; padding: 16px; border-radius: 17px; min-width: 0; }
.od-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
.od-id { font-size: 11px; color: var(--faint); }
.od-head h2 { font-size: 19px; font-weight: 750; margin: 3px 0 5px; }
.od-head-actions { display: flex; gap: 7px; flex-wrap: wrap; }
.od-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.od-card { display: flex; flex-direction: column; gap: 3px; padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); font-size: 12.5px; }
.od-card strong { color: var(--text); font-size: 13px; }
.od-card code { font-size: 11px; overflow-wrap: anywhere; }
.field-label { font-size: 10.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.muted { color: var(--faint); }
.small { font-size: 11px; }
.block { display: block; }
.od-section { display: flex; flex-direction: column; gap: 8px; padding-top: 10px; border-top: 1px solid var(--border); }
.od-section h3 { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 720; }
.od-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.od-table th, .od-table td { text-align: left; padding: 6px 4px; border-bottom: 1px solid var(--border); vertical-align: top; }
.od-table th { font-size: 10.5px; text-transform: uppercase; color: var(--faint); }
.od-totals { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); }
.od-totals strong { color: var(--text); }
.od-shipping { font-size: 12.5px; color: var(--text-soft); line-height: 1.55; }
.od-inline-actions { display: flex; gap: 7px; flex-wrap: wrap; }
.ship-form { display: flex; gap: 7px; flex-wrap: wrap; }
.ship-form .input { flex: 1; min-width: 160px; }
.dispute-form { display: flex; flex-direction: column; gap: 8px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); }
.field { display: flex; flex-direction: column; gap: 4px; }
.timeline { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.timeline li { display: flex; gap: 9px; align-items: flex-start; }
.tl-dot { width: 9px; height: 9px; border-radius: 50%; margin-top: 5px; background: var(--accent-2); flex: none; }
.tl-dot.kind-bitcoin_transaction, .tl-dot.kind-blockchain_confirmation { background: #e0b36d; }
.tl-dot.kind-dispute, .tl-dot.kind-arbitrator_decision { background: #f87171; }
.tl-dot.kind-nostr { background: #d4a45f; }
.tl-dot.kind-user_action { background: #8fb88a; }
.tl-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tl-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12.5px; }
.tl-time { font-size: 10.5px; color: var(--faint); }
.tl-detail { font-size: 11.5px; color: var(--muted); overflow-wrap: anywhere; }
.empty-card { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 40px 24px; border-radius: 18px; }
.empty-icon { width: 56px; height: 56px; border-radius: 18px; display: inline-flex; align-items: center; justify-content: center; background: rgba(212,164,95,0.14); color: #f4e2c2; }
.empty-card p { color: var(--muted); font-size: 13px; max-width: 500px; }
.inline-link { color: #d6e6e2; text-decoration: underline; }
@media (max-width: 900px) {
  .orders-layout { grid-template-columns: 1fr; }
  .od-grid { grid-template-columns: 1fr; }
}
</style>
