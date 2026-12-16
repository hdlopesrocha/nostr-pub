<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  Bitcoin,
  CircleCheck,
  CircleX,
  Copy,
  LockKeyhole,
  MessageSquare,
  Package,
  ShieldCheck,
  ShoppingCart,
  Store,
  Trash2,
  Wallet,
} from '@lucide/vue'
import EscrowPanel from './EscrowPanel.vue'
import { storeService, type CartItem } from '../lib/storeService'
import { formatBtc, formatFiat, formatSats } from '../lib/fx'
import { messengerService } from '../lib/messengerService'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

const items = computed<CartItem[]>(() => storeService.cartItems())
const lockedItems = computed(() => items.value.filter((item) => item.order.status === 'locked'))
const paidItems = computed(() => items.value.filter((item) => item.order.status === 'paid'))

const busyOrderId = ref('')
const error = ref('')

function paymentLabel(method: 'lnurl' | 'btc'): string {
  return method === 'lnurl' ? 'Lightning (LNURL / Lightning address)' : 'Bitcoin wallet address'
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast('Payment details copied', 'success')
  } catch {
    toast('Copy failed — select the text manually', 'warning')
  }
}

async function markPaid(item: CartItem): Promise<void> {
  if (busyOrderId.value) return
  error.value = ''
  busyOrderId.value = item.order.orderId
  try {
    await storeService.setOrderStatus(item.order, 'paid')
    toast(`Marked “${item.productName}” as paid — settle delivery with the seller`, 'success')
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    busyOrderId.value = ''
  }
}

async function cancelLock(item: CartItem): Promise<void> {
  if (busyOrderId.value) return
  error.value = ''
  busyOrderId.value = item.order.orderId
  try {
    await storeService.removeOrder(item.order)
    toast(`Lock cancelled for “${item.productName}”`, 'info')
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    busyOrderId.value = ''
  }
}

async function removeFromCart(item: CartItem): Promise<void> {
  if (busyOrderId.value) return
  error.value = ''
  busyOrderId.value = item.order.orderId
  try {
    await storeService.removeOrder(item.order)
    toast(`Removed “${item.productName}” from your cart`, 'info')
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    busyOrderId.value = ''
  }
}

async function messageSeller(item: CartItem): Promise<void> {
  await messengerService.ensureContact(item.order.storePubkey, item.storeName)
  location.hash = `#/messenger?peer=${item.order.storePubkey}`
}
</script>

<template>
  <div class="cart-view">
    <section class="cart-page container">
      <div class="cart-head">
        <div>
          <span class="eyebrow"><ShoppingCart :size="13" /> Cart</span>
          <h1 class="page-title">Locked &amp; paid <span class="grad-text">products.</span></h1>
          <p class="page-lead">
            Locking a product reserves it for you here — nothing is charged in the app. Payments are always settled
            directly in BTC with the seller via their wallet address or LNURL, confirmed on delivery through encrypted
            Nostr messages.
          </p>
        </div>
        <div class="cart-side">
          <div class="cart-stats">
            <span class="stat-chip locked-chip"><LockKeyhole :size="13" /> <strong>{{ lockedItems.length }}</strong> locked</span>
            <span class="stat-chip paid-chip"><CircleCheck :size="13" /> <strong>{{ paidItems.length }}</strong> paid</span>
          </div>
          <a class="btn btn-outline" href="#/stores"><Store :size="15" /> Browse stores</a>
        </div>
      </div>

      <div class="how-note panel">
        <span class="how-icon"><ShieldCheck :size="18" /></span>
        <div>
          <strong>How payment works</strong>
          <p>
            <strong>1.</strong> Lock a product in a store to reserve it. <strong>2.</strong> Send BTC to the seller's
            wallet address or LNURL shown below. <strong>3.</strong> Mark it as paid, then coordinate delivery and
            confirmation by <strong>Message seller</strong> (NIP-04 encrypted Nostr DM). The app never holds funds.
          </p>
        </div>
      </div>

      <div v-if="error" class="banner banner-error">
        <CircleX :size="16" />
        <span>{{ error }}</span>
      </div>

      <div v-if="!items.length" class="empty-card panel">
        <span class="empty-icon"><ShoppingCart :size="28" /></span>
        <h3>Your cart is empty</h3>
        <p>
          Browse the store directory, unlock a store and lock a product to reserve it. It will show up here as locked;
          once you pay the seller in BTC, mark it as paid.
        </p>
        <div class="empty-actions">
          <a class="btn btn-primary" href="#/stores"><Store :size="16" /> Browse stores</a>
        </div>
      </div>

      <template v-else>
        <!-- Locked -->
        <section class="cart-section" data-section="locked">
          <div class="section-head">
            <div>
              <h2><LockKeyhole :size="18" /> Locked <span class="count-pill">{{ lockedItems.length }}</span></h2>
              <p>Reserved for you. Pay the seller in BTC, then mark the product as paid.</p>
            </div>
          </div>
          <div v-if="!lockedItems.length" class="empty-inline panel">
            <LockKeyhole :size="16" /> No locked products. Lock one from any store.
          </div>
          <div v-else class="cart-grid">
            <article
              v-for="item in lockedItems"
              :key="item.order.address"
              class="cart-item panel fade-up"
              :data-order-id="item.order.orderId"
              :data-status="item.order.status"
            >
              <div class="cart-item-main">
                <div class="cart-media">
                  <img v-if="item.image" :src="item.image" :alt="item.productName" />
                  <Package v-else :size="26" />
                </div>
                <div class="cart-info">
                  <div class="cart-badges">
                    <span class="badge badge-amber"><LockKeyhole :size="12" /> Locked</span>
                    <span class="badge"><Bitcoin :size="12" /> Pay in BTC</span>
                    <span class="cart-time mono">{{ formatWhen(item.order.createdAt) }}</span>
                  </div>
                  <h3 class="cart-product">{{ item.productName }}</h3>
                  <p v-if="item.productDescription" class="cart-desc">{{ item.productDescription }}</p>
                  <div class="cart-store">
                    <Store :size="13" /> <strong>{{ item.storeName }}</strong>
                    <span class="mono">· {{ shortNpub(item.storeNpub, 16, 6) }}</span>
                  </div>
                  <div v-if="item.price !== null && item.currency" class="cart-price">
                    <strong>{{ formatFiat(item.price, item.currency) }}</strong>
                    <span class="mono btc-amount">≈ {{ formatBtc(item.price, item.currency) }}</span>
                    <span class="mono sats-amount">{{ formatSats(item.price, item.currency) }}</span>
                  </div>
                </div>
              </div>

              <div v-if="item.payment && item.payment.value" class="cart-payment">
                <span class="payment-icon"><Wallet :size="17" /></span>
                <div class="payment-text">
                  <span class="field-label">{{ paymentLabel(item.payment.method) }}</span>
                  <code class="mono payment-value">{{ item.payment.value }}</code>
                </div>
                <button type="button" class="btn btn-outline btn-sm copy-payment-btn" @click="copyText(item.payment.value)">
                  <Copy :size="14" /> Copy
                </button>
              </div>
              <div v-else class="banner banner-info">
                <LockKeyhole :size="15" />
                <span>
                  This private store is locked on this browser — <a class="inline-link" href="#/stores">unlock it in Stores</a>
                  to reveal the seller's BTC payment details.
                </span>
              </div>

              <EscrowPanel
                :order-id="item.order.orderId"
                :buyer-pubkey="item.order.buyerPubkey"
                :seller-pubkey="item.order.storePubkey"
                :order-status="item.order.status"
                :product-name="item.productName"
                :price="item.price"
                :currency="item.currency"
                :store-payment-method="item.payment?.method"
                :store-payment-value="item.payment?.value"
              />

              <div class="cart-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm mark-paid-btn"
                  :disabled="busyOrderId === item.order.orderId"
                  @click="markPaid(item)"
                >
                  <CircleCheck :size="14" /> Mark as paid
                </button>
                <button type="button" class="btn btn-outline btn-sm message-seller-btn" @click="messageSeller(item)">
                  <MessageSquare :size="14" /> Message seller
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm cancel-lock-btn"
                  :disabled="busyOrderId === item.order.orderId"
                  @click="cancelLock(item)"
                >
                  Cancel lock
                </button>
              </div>
            </article>
          </div>
        </section>

        <!-- Paid -->
        <section class="cart-section" data-section="paid">
          <div class="section-head">
            <div>
              <h2><CircleCheck :size="18" /> Paid <span class="count-pill">{{ paidItems.length }}</span></h2>
              <p>Payment sent directly in BTC. Confirm delivery and receipt with the seller via Nostr messages.</p>
            </div>
          </div>
          <div v-if="!paidItems.length" class="empty-inline panel">
            <CircleCheck :size="16" /> No paid products yet. Mark a locked item as paid after sending BTC.
          </div>
          <div v-else class="cart-grid">
            <article
              v-for="item in paidItems"
              :key="item.order.address"
              class="cart-item panel paid fade-up"
              :data-order-id="item.order.orderId"
              :data-status="item.order.status"
            >
              <div class="cart-item-main">
                <div class="cart-media">
                  <img v-if="item.image" :src="item.image" :alt="item.productName" />
                  <Package v-else :size="26" />
                </div>
                <div class="cart-info">
                  <div class="cart-badges">
                    <span class="badge badge-green"><CircleCheck :size="12" /> Paid</span>
                    <span class="badge"><Bitcoin :size="12" /> Paid in BTC</span>
                    <span class="cart-time mono">{{ formatWhen(item.order.updatedAt) }}</span>
                  </div>
                  <h3 class="cart-product">{{ item.productName }}</h3>
                  <p v-if="item.productDescription" class="cart-desc">{{ item.productDescription }}</p>
                  <div class="cart-store">
                    <Store :size="13" /> <strong>{{ item.storeName }}</strong>
                    <span class="mono">· {{ shortNpub(item.storeNpub, 16, 6) }}</span>
                  </div>
                  <div v-if="item.price !== null && item.currency" class="cart-price">
                    <strong>{{ formatFiat(item.price, item.currency) }}</strong>
                    <span class="mono btc-amount">≈ {{ formatBtc(item.price, item.currency) }}</span>
                    <span class="mono sats-amount">{{ formatSats(item.price, item.currency) }}</span>
                  </div>
                </div>
              </div>

              <div v-if="item.payment && item.payment.value" class="cart-payment">
                <span class="payment-icon"><Wallet :size="17" /></span>
                <div class="payment-text">
                  <span class="field-label">{{ paymentLabel(item.payment.method) }}</span>
                  <code class="mono payment-value">{{ item.payment.value }}</code>
                </div>
                <button type="button" class="btn btn-outline btn-sm copy-payment-btn" @click="copyText(item.payment.value)">
                  <Copy :size="14" /> Copy
                </button>
              </div>

              <EscrowPanel
                :order-id="item.order.orderId"
                :buyer-pubkey="item.order.buyerPubkey"
                :seller-pubkey="item.order.storePubkey"
                :order-status="item.order.status"
                :product-name="item.productName"
                :price="item.price"
                :currency="item.currency"
                :store-payment-method="item.payment?.method"
                :store-payment-value="item.payment?.value"
              />

              <div class="cart-actions">
                <button type="button" class="btn btn-outline btn-sm message-seller-btn" @click="messageSeller(item)">
                  <MessageSquare :size="14" /> Message seller
                </button>
                <button
                  type="button" class="btn btn-danger btn-sm remove-paid-btn"
                  :disabled="busyOrderId === item.order.orderId"
                  @click="removeFromCart(item)"
                >
                  <Trash2 :size="14" /> Remove from cart
                </button>
                <span class="paid-note"><ArrowRight :size="13" /> Arrange delivery &amp; confirmation in messages</span>
              </div>
            </article>
          </div>
        </section>
      </template>
    </section>
  </div>
</template>

<style scoped>
.cart-view {
  padding-bottom: 72px;
}
.cart-page {
  padding-top: 34px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.cart-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 22px;
  flex-wrap: wrap;
}
.page-title {
  margin-top: 10px;
  font-size: clamp(28px, 3.6vw, 42px);
  line-height: 1.08;
  letter-spacing: -0.03em;
  font-weight: 800;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.page-lead {
  margin-top: 12px;
  max-width: 700px;
  color: var(--text-soft);
  font-size: 14px;
  line-height: 1.62;
}
.cart-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
}
.cart-stats {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--muted);
  font-size: 12px;
}
.stat-chip strong {
  color: var(--text);
}
.locked-chip {
  border-color: rgba(251, 191, 36, 0.3);
  color: #fde68a;
}
.locked-chip strong {
  color: #fef3c7;
}
.paid-chip {
  border-color: rgba(52, 211, 153, 0.3);
  color: #a7f3d0;
}
.paid-chip strong {
  color: #d1fae5;
}
.how-note {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 13px 15px;
  border-radius: 15px;
}
.how-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: rgba(34, 211, 238, 0.12);
  color: var(--accent-2);
  flex: none;
}
.how-note strong {
  font-size: 13px;
  color: var(--text);
}
.how-note p {
  margin-top: 3px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.how-note p strong {
  color: var(--text-soft);
  font-size: 12.5px;
}
.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 42px 24px;
  border-radius: 18px;
}
.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 58px;
  height: 58px;
  border-radius: 18px;
  background: rgba(139, 124, 255, 0.14);
  color: #cfc8ff;
}
.empty-card h3 {
  font-size: 18px;
  font-weight: 700;
}
.empty-card p {
  max-width: 520px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.empty-actions {
  margin-top: 4px;
}
.cart-section {
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.section-head h2 {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 20px;
  font-weight: 750;
  letter-spacing: -0.02em;
}
.section-head h2 svg {
  color: var(--amber);
}
.cart-section[data-section='paid'] .section-head h2 svg {
  color: var(--green);
}
.section-head p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 13px;
}
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 7px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 700;
}
.empty-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  border-radius: 13px;
  color: var(--muted);
  font-size: 13px;
  border-style: dashed;
}
.cart-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.cart-item {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 15px;
  border-radius: 17px;
}
.cart-item.paid {
  border-color: rgba(52, 211, 153, 0.22);
}
.cart-item-main {
  display: flex;
  gap: 13px;
  align-items: flex-start;
}
.cart-media {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 84px;
  height: 84px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--faint);
  overflow: hidden;
  flex: none;
}
.cart-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cart-info {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.cart-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.cart-time {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--faint);
}
.cart-product {
  font-size: 16.5px;
  font-weight: 720;
  letter-spacing: -0.01em;
}
.cart-desc {
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cart-store {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  color: var(--muted);
  font-size: 12px;
}
.cart-store svg {
  color: var(--accent-2);
}
.cart-store strong {
  color: var(--text-soft);
  font-weight: 600;
}
.cart-store .mono {
  font-size: 10.5px;
  color: var(--faint);
}
.cart-price {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  margin-top: 2px;
}
.cart-price strong {
  font-size: 17px;
  font-weight: 780;
  letter-spacing: -0.02em;
}
.btc-amount {
  font-size: 12px;
  color: #fcd34d;
  font-weight: 600;
}
.sats-amount {
  font-size: 11px;
  color: var(--muted);
}
.cart-payment {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 11px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.028);
}
.payment-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(247, 147, 26, 0.16);
  color: #fbbf24;
  flex: none;
}
.payment-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.payment-value {
  font-size: 12px;
  color: var(--text);
  word-break: break-all;
}
.inline-link {
  color: #a5f3fc;
  text-decoration: underline;
}
.cart-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.paid-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 11px;
  color: var(--muted);
}
@media (max-width: 820px) {
  .cart-grid {
    grid-template-columns: 1fr;
  }
  .cart-side {
    align-items: flex-start;
  }
}
</style>
