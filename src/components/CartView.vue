<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowRight,
  Bitcoin,
  CircleX,
  Minus,
  Package,
  Plus,
  ShoppingCart,
  Store,
  Trash2,
} from '@lucide/vue'
import { CartService, cartService } from '../lib/cartService'
import { storeService } from '../lib/storeService'
import { formatMinor } from '../lib/fx'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'
import { isProductAvailable } from '../lib/storeProtocol'

const totals = computed(() => cartService.totals())
const validation = computed(() =>
  cartService.validate(
    CartService.lookupFromStores((address) => {
      const store = storeService.storeByAddress(address)
      if (!store) return { payload: null, locked: false }
      const payload = storeService.payloadFor(store)
      return { payload, locked: store.isPrivate && !payload }
    }),
  ),
)
const error = ref('')

function imageFor(storePubkey: string, imageId?: string): string | null {
  return imageId ? storeService.imageFor(storePubkey, imageId) ?? null : null
}

function setQuantity(itemId: string, quantity: number): void {
  error.value = ''
  try {
    cartService.setQuantity(itemId, quantity)
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  }
}

function removeItem(itemId: string, name: string): void {
  error.value = ''
  cartService.removeItem(itemId)
  toast(`Removed “${name}” from your cart`, 'info')
}

function clearCart(): void {
  if (!cartService.items.value.length) return
  cartService.clear()
  toast('Cart cleared', 'info')
}

function applyLivePrices(): void {
  error.value = ''
  let updated = 0
  for (const entry of validation.value.resolved) {
    if (!entry.product) continue
    const item = entry.item
    const product = validation.value.resolved.find((r) => r.item.id === item.id)?.product ?? null
    if (!product) continue
    const issues = validation.value.issues.filter((issue) => issue.itemId === item.id)
    if (!issues.length) continue
    if (issues.some((issue) => issue.code === 'product_missing' || issue.code === 'product_deprecated' || issue.code === 'out_of_stock')) {
      cartService.removeItem(item.id)
      updated++
      continue
    }
    try {
      const nextQty = issues.find((issue) => issue.code === 'insufficient_stock')?.actual
      if (typeof nextQty === 'number' && nextQty >= 1) cartService.setQuantity(item.id, nextQty)
      const variantId = product.variants?.find((v) => v.id === item.variantId)?.id
      if (variantId || !item.variantId) {
        cartService.refreshItemFromProduct(item.id, product, variantId)
        updated++
      }
    } catch {
      /* ignore individual line errors */
    }
  }
  toast(updated ? `Updated ${updated} cart line(s) from live store data` : 'Cart is already up to date', updated ? 'success' : 'info')
}

function proceedToCheckout(): void {
  error.value = ''
  if (!cartService.items.value.length) {
    error.value = 'Your cart is empty'
    return
  }
  if (!validation.value.valid) {
    error.value = validation.value.issues[0]?.message ?? 'Cart needs attention before checkout'
    return
  }
  location.hash = '#/checkout'
}
</script>

<template>
  <div class="cart-view">
    <section class="cart-page container">
      <div class="cart-head">
        <div>
          <span class="eyebrow"><ShoppingCart :size="13" /> Shopping cart</span>
          <h1 class="page-title">Your cart. <span class="grad-text">Seller-grouped.</span></h1>
          <p class="page-lead">
            Products from different sellers are grouped into independent orders and escrows. Your cart is stored
            locally and can be synchronised across devices with an encrypted self-addressed Nostr event.
          </p>
        </div>
        <div class="cart-side">
          <div class="cart-stats">
            <span class="stat-chip"><ShoppingCart :size="13" /> <strong>{{ totals.itemCount }}</strong> item{{ totals.itemCount === 1 ? '' : 's' }}</span>
            <span class="stat-chip"><Store :size="13" /> <strong>{{ totals.sellers.length }}</strong> seller order{{ totals.sellers.length === 1 ? '' : 's' }}</span>
            <span class="stat-chip"><Bitcoin :size="13" /> <strong class="mono">{{ totals.totalSats.toLocaleString('en-US') }}</strong> sats</span>
          </div>
          <div class="cart-top-actions">
            <a class="btn btn-outline" href="#/products"><Package :size="15" /> Continue shopping</a>
            <a class="btn btn-ghost" href="#/orders">Orders</a>
            <button v-if="cartService.items.value.length" type="button" class="btn btn-ghost" data-testid="cart-clear-btn" @click="clearCart">
              <Trash2 :size="14" /> Clear cart
            </button>
          </div>
        </div>
      </div>

      <div v-if="error" class="banner banner-error" data-testid="cart-error">
        <CircleX :size="16" />
        <span>{{ error }}</span>
      </div>
      <div v-if="!validation.valid" class="banner banner-error" data-testid="cart-validation-issues">
        <CircleX :size="16" />
        <div class="issues">
          <strong>Your cart changed since you added these items:</strong>
          <ul>
            <li v-for="issue in validation.issues" :key="`${issue.itemId}-${issue.code}`">{{ issue.message }}</li>
          </ul>
          <button type="button" class="btn btn-soft btn-sm" data-testid="cart-refresh-prices-btn" @click="applyLivePrices">
            Accept live prices / availability
          </button>
        </div>
      </div>

      <div v-if="!cartService.items.value.length" class="empty-card panel">
        <span class="empty-icon"><ShoppingCart :size="28" /></span>
        <h3>Your cart is empty</h3>
        <p>Browse the product catalogue or a store and add products. Prices are validated again at checkout.</p>
        <div class="empty-actions">
          <a class="btn btn-primary" href="#/products"><Package :size="16" /> Browse products</a>
          <a class="btn btn-outline" href="#/stores"><Store :size="16" /> Browse stores</a>
        </div>
      </div>

      <template v-else>
        <section v-for="seller in totals.sellers" :key="seller.sellerKey" class="seller-group panel" data-testid="cart-seller-group">
          <div class="seller-head">
            <div>
              <h2><Store :size="17" /> {{ seller.storeName }}</h2>
              <span class="mono seller-npub">{{ shortNpub(seller.storeNpub, 18, 6) }}</span>
            </div>
            <div class="seller-total">
              <span class="field-label">Seller order total</span>
              <strong v-for="(minor, currency) in seller.totalMinorByCurrency" :key="currency">
                {{ formatMinor(minor, currency as never) }}
              </strong>
              <span class="mono">{{ seller.totalSats.toLocaleString('en-US') }} sats (BTC)</span>
            </div>
          </div>

          <div class="cart-lines">
            <article
              v-for="line in seller.items"
              :key="line.item.id"
              class="cart-item"
              :data-cart-line-id="line.item.id"
              :data-product-id="line.item.productId"
              :data-seller="seller.storePubkey"
            >
              <div class="cart-media">
                <img v-if="imageFor(line.item.storePubkey, line.item.imageId)" :src="imageFor(line.item.storePubkey, line.item.imageId)!" :alt="line.item.productName" />
                <Package v-else :size="24" />
              </div>
              <div class="cart-info">
                <strong class="cart-product">{{ line.item.productName }}</strong>
                <span v-if="line.item.variantName" class="badge">Variant: {{ line.item.variantName }}</span>
                <span class="cart-meta">
                  <span class="badge">{{ line.item.productVersion ? `v${line.item.productVersion}` : 'legacy' }}</span>
                  <span class="badge">{{ line.item.category }}</span>
                  <span v-if="!isProductAvailable({ availability: line.item.availability, stock: line.item.stock })" class="badge badge-red">Unavailable</span>
                </span>
                <span class="cart-unit-price mono">
                  {{ formatMinor(line.item.unitPriceMinor, line.item.currency) }} each ·
                  {{ line.subtotalSats.toLocaleString('en-US') }} sats line total
                </span>
              </div>
              <div class="qty-controls" role="group" :aria-label="`Quantity for ${line.item.productName}`">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm qty-btn"
                  :aria-label="`Decrease quantity of ${line.item.productName}`"
                  :disabled="line.item.quantity <= 1"
                  @click="setQuantity(line.item.id, line.item.quantity - 1)"
                >
                  <Minus :size="13" />
                </button>
                <input
                  class="input qty-input mono"
                  type="number"
                  min="1"
                  :max="line.item.stock ?? 999"
                  step="1"
                  :value="line.item.quantity"
                  data-testid="cart-quantity-input"
                  aria-label="Quantity"
                  @change="setQuantity(line.item.id, Number(($event.target as HTMLInputElement).value))"
                />
                <button
                  type="button"
                  class="btn btn-ghost btn-sm qty-btn"
                  :aria-label="`Increase quantity of ${line.item.productName}`"
                  :disabled="line.item.quantity >= (line.item.stock ?? 999)"
                  @click="setQuantity(line.item.id, line.item.quantity + 1)"
                >
                  <Plus :size="13" />
                </button>
              </div>
              <div class="line-subtotal">
                <span class="field-label">Subtotal</span>
                <strong>{{ formatMinor(line.subtotalMinor, line.item.currency) }}</strong>
              </div>
              <button
                type="button"
                class="btn btn-ghost btn-sm cart-remove-btn"
                :aria-label="`Remove ${line.item.productName}`"
                data-testid="cart-remove-btn"
                @click="removeItem(line.item.id, line.item.productName)"
              >
                <Trash2 :size="14" />
              </button>
            </article>
          </div>

          <div class="seller-shipping">
            <template v-for="(minor, currency) in seller.shippingMinorByCurrency" :key="currency">
              <span v-if="minor > 0">Shipping: <strong>{{ formatMinor(minor, currency as never) }}</strong></span>
            </template>
            <span v-if="!Object.values(seller.shippingMinorByCurrency).some((v) => v > 0)" class="muted">No shipping cost specified by seller</span>
          </div>
        </section>

        <section class="cart-summary panel" data-testid="cart-summary">
          <div class="summary-row">
            <span>Items</span>
            <strong>{{ totals.itemCount }}</strong>
          </div>
          <template v-for="(minor, currency) in totals.subtotalMinorByCurrency" :key="`sub-${currency}`">
            <div class="summary-row">
              <span>Subtotal ({{ currency }})</span>
              <strong>{{ formatMinor(minor, currency as never) }}</strong>
            </div>
          </template>
          <template v-for="(minor, currency) in totals.shippingMinorByCurrency" :key="`ship-${currency}`">
            <div v-if="minor > 0" class="summary-row">
              <span>Shipping ({{ currency }})</span>
              <strong>{{ formatMinor(minor, currency as never) }}</strong>
            </div>
          </template>
          <template v-for="(minor, currency) in totals.totalMinorByCurrency" :key="`total-${currency}`">
            <div class="summary-row summary-total">
              <span>Total ({{ currency }})</span>
              <strong>{{ formatMinor(minor, currency as never) }}</strong>
            </div>
          </template>
          <div class="summary-row">
            <span>Bitcoin amount (rate at checkout)</span>
            <strong class="mono">{{ totals.totalSats.toLocaleString('en-US') }} sats · {{ (totals.totalSats / 1e8).toFixed(8) }} BTC</strong>
          </div>
          <p class="summary-note">
            Shipping is charged once per seller order. Final BTC amounts, arbitrator fee and escrow terms are locked in
            an immutable order snapshot per seller at checkout.
          </p>
          <button
            type="button"
            class="btn btn-primary btn-lg proceed-checkout-btn"
            data-testid="proceed-checkout-btn"
            :disabled="!validation.valid"
            @click="proceedToCheckout"
          >
            Proceed to checkout <ArrowRight :size="16" />
          </button>
        </section>
      </template>
    </section>
  </div>
</template>

<style scoped>
.cart-view { padding-bottom: 72px; }
.cart-page { padding-top: 34px; display: flex; flex-direction: column; gap: 16px; }
.cart-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent-2); }
.page-title { margin-top: 10px; font-size: clamp(28px, 3.6vw, 42px); line-height: 1.08; letter-spacing: -0.03em; font-weight: 800; }
.grad-text { background: var(--accent-grad); -webkit-background-clip: text; background-clip: text; color: transparent; }
.page-lead { margin-top: 12px; max-width: 700px; color: var(--text-soft); font-size: 14px; line-height: 1.62; }
.cart-side { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
.cart-stats { display: flex; gap: 7px; flex-wrap: wrap; }
.cart-top-actions { display: flex; gap: 7px; flex-wrap: wrap; justify-content: flex-end; }
.stat-chip { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border-radius: 99px; border: 1px solid var(--border); background: rgba(255,255,255,0.035); color: var(--muted); font-size: 12px; }
.stat-chip strong { color: var(--text); }
.issues ul { margin: 6px 0; padding-left: 18px; }
.seller-group { display: flex; flex-direction: column; gap: 12px; padding: 15px; border-radius: 17px; }
.seller-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.seller-head h2 { display: inline-flex; align-items: center; gap: 7px; font-size: 19px; font-weight: 750; }
.seller-npub { font-size: 11px; color: var(--faint); }
.seller-total { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-size: 12px; color: var(--muted); }
.seller-total strong { color: var(--text); font-size: 15px; }
.cart-lines { display: flex; flex-direction: column; gap: 9px; }
.cart-item { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px; border-radius: 13px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); }
.cart-media { width: 66px; height: 66px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.035); display: inline-flex; align-items: center; justify-content: center; overflow: hidden; color: var(--faint); flex: none; }
.cart-media img { width: 100%; height: 100%; object-fit: cover; display: block; }
.cart-info { display: flex; flex-direction: column; gap: 4px; flex: 1; min-width: 180px; }
.cart-product { font-size: 15px; font-weight: 700; }
.cart-meta { display: flex; gap: 5px; flex-wrap: wrap; }
.cart-unit-price { font-size: 11.5px; color: var(--muted); }
.qty-controls { display: inline-flex; align-items: center; gap: 4px; }
.qty-input { width: 64px; height: 32px; text-align: center; padding: 0 4px; }
.line-subtotal { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; min-width: 90px; font-size: 12px; color: var(--muted); }
.line-subtotal strong { color: var(--text); font-size: 14px; }
.cart-remove-btn { color: #fca5a5; }
.seller-shipping { display: flex; gap: 10px; flex-wrap: wrap; font-size: 12px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 9px; }
.muted { color: var(--faint); }
.cart-summary { display: flex; flex-direction: column; gap: 7px; padding: 16px; border-radius: 17px; }
.summary-row { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; color: var(--muted); }
.summary-row strong { color: var(--text); }
.summary-total { font-size: 15px; color: var(--text); padding-top: 6px; border-top: 1px solid var(--border); }
.summary-note { font-size: 12px; color: var(--faint); line-height: 1.55; }
.proceed-checkout-btn { align-self: flex-end; margin-top: 4px; }
.empty-card { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 10px; padding: 42px 24px; border-radius: 18px; }
.empty-icon { display: inline-flex; align-items: center; justify-content: center; width: 58px; height: 58px; border-radius: 18px; background: rgba(212,164,95,0.14); color: #f4e2c2; }
.empty-card p { max-width: 520px; color: var(--muted); font-size: 13.5px; line-height: 1.6; }
.empty-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
@media (max-width: 760px) {
  .cart-side { align-items: flex-start; }
  .proceed-checkout-btn { width: 100%; justify-content: center; }
}
</style>
