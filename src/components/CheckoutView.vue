<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  Bitcoin,
  CircleCheck,
  CircleX,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
  ShoppingCart,
  Store,
  UserCheck,
} from '@lucide/vue'
import { CartService, cartService } from '../lib/cartService'
import { storeService } from '../lib/storeService'
import { formatMinor } from '../lib/fx'
import { getConfiguredEscrowNetwork, type EscrowNetwork, isValidBitcoinAddress } from '../lib/escrowBitcoin'
import { deriveIdentityEscrowWallet } from '../lib/escrowBitcoin'
import { nostr } from '../lib/nostr'
import { arbitratorService } from '../lib/arbitratorService'
import { arbitratorFeeSatsFor, type ArbitratorProfile } from '../lib/arbitratorProtocol'
import { orderService } from '../lib/orderService'
import type { OrderShippingSnapshot } from '../lib/orderProtocol'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

const step = ref(1)
const error = ref('')
const submitting = ref(false)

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

const buyerName = ref('Buyer')
const network = ref<EscrowNetwork>(getConfiguredEscrowNetwork())
const confirmationTarget = ref(1)
const minerFeeSats = ref(1000)
const buyerRefundAddress = ref('')
const digitalOnly = ref(false)
const shipping = ref({
  name: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  postalCode: '',
  country: '',
  notes: '',
})
const selectedArbitratorPubkey = ref('')
const arbitratorLookup = ref('')
const lookupBusy = ref(false)
const acknowledged = ref(false)

const arbitrators = computed(() => arbitratorService.list())
const selectedArbitrator = computed<ArbitratorProfile | null>(() => {
  const pk = selectedArbitratorPubkey.value
  if (!pk) return null
  return arbitratorService.get(pk)
})

const sellerQuotes = computed(() => {
  const arb = selectedArbitrator.value
  return totals.value.sellers.map((group) => {
    let feeSats = 0
    let feeError = ''
    if (arb) {
      try {
        feeSats = arbitratorFeeSatsFor(arb.feePolicy, group.totalSats)
      } catch (err) {
        feeError = describeError(err)
      }
    }
    return { group, feeSats, feeError, escrowAmountSats: group.totalSats + feeSats }
  })
})
const totalArbitratorFee = computed(() => sellerQuotes.value.reduce((sum, q) => sum + q.feeSats, 0))
const totalEscrowSats = computed(() => sellerQuotes.value.reduce((sum, q) => sum + q.escrowAmountSats, 0))

const shippingRequired = computed(() => !digitalOnly.value && totals.value.itemCount > 0)
const shippingValid = computed(() => {
  if (!shippingRequired.value) return true
  const s = shipping.value
  return !!(s.name.trim() && s.addressLine1.trim() && s.city.trim() && s.postalCode.trim() && s.country.trim())
})
const refundAddressValid = computed(() => isValidBitcoinAddress(buyerRefundAddress.value.trim(), network.value))
const arbitratorValid = computed(() => {
  const arb = selectedArbitrator.value
  if (!arb) return false
  if (!arb.networks.includes(network.value)) return false
  if (arb.pubkey === nostr.pubkey.value) return false
  return sellerQuotes.value.every((q) => !q.feeError && q.feeSats + minerFeeSats.value < q.group.totalSats)
})

const shippingSnapshot = computed<OrderShippingSnapshot | null>(() => {
  if (!shippingRequired.value) return null
  const s = shipping.value
  return {
    name: s.name.trim(),
    addressLine1: s.addressLine1.trim(),
    ...(s.addressLine2.trim() ? { addressLine2: s.addressLine2.trim() } : {}),
    city: s.city.trim(),
    postalCode: s.postalCode.trim(),
    country: s.country.trim(),
    ...(s.notes.trim() ? { notes: s.notes.trim() } : {}),
  }
})

function defaultRefundAddress(): void {
  try {
    const me = nostr.pubkey.value
    const secret = nostr.getSecretKeyHex()
    if (me && secret) buyerRefundAddress.value = deriveIdentityEscrowWallet(secret, me, network.value).address
  } catch {
    buyerRefundAddress.value = ''
  }
}

function nextStep(): void {
  error.value = ''
  if (step.value === 1) {
    if (!totals.value.itemCount) {
      error.value = 'Your cart is empty'
      return
    }
    if (!validation.value.valid) {
      error.value = validation.value.issues[0]?.message ?? 'Cart needs attention before checkout'
      return
    }
  }
  if (step.value === 2 && !shippingValid.value) {
    error.value = 'Complete the shipping/delivery address, or select digital delivery only'
    return
  }
  if (step.value === 3) {
    if (!refundAddressValid.value) {
      error.value = `Enter a valid ${network.value} Bitcoin refund address`
      return
    }
    if (!selectedArbitrator.value) {
      error.value = 'Select a verified independent arbitrator'
      return
    }
    if (!arbitratorValid.value) {
      error.value = 'Selected arbitrator does not support this network or order amount — check their profile and fee'
      return
    }
    if (!Number.isInteger(minerFeeSats.value) || minerFeeSats.value <= 0) {
      error.value = 'Enter a valid miner fee budget in satoshis'
      return
    }
  }
  step.value = Math.min(4, step.value + 1)
}

function prevStep(): void {
  error.value = ''
  step.value = Math.max(1, step.value - 1)
}

async function lookupArbitrator(): Promise<void> {
  if (lookupBusy.value) return
  error.value = ''
  lookupBusy.value = true
  try {
    const profile = await arbitratorService.fetchProfile(arbitratorLookup.value)
    selectedArbitratorPubkey.value = profile.pubkey
    toast(`Verified arbitrator profile: ${profile.name}`, 'success')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    lookupBusy.value = false
  }
}

async function confirmCheckout(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  if (!acknowledged.value) {
    error.value = 'Confirm that you understand the escrow conditions and arbitrator fee'
    return
  }
  const arb = selectedArbitrator.value
  if (!arb) {
    error.value = 'Select an arbitrator first'
    return
  }
  if (!validation.value.valid) {
    error.value = validation.value.issues[0]?.message ?? 'Cart changed — review your cart'
    return
  }
  submitting.value = true
  try {
    const result = await orderService.checkout({
      buyerName: buyerName.value.trim() || 'Buyer',
      shipping: shippingSnapshot.value,
      arbitrator: arb,
      network: network.value,
      confirmationTarget: confirmationTarget.value,
      minerFeeSats: minerFeeSats.value,
      buyerRefundAddress: buyerRefundAddress.value.trim(),
      ...(digitalOnly.value ? {} : {}),
    })
    toast(
      `Created ${result.orders.length} seller-specific order${result.orders.length === 1 ? '' : 's'} with encrypted order snapshots`,
      'success',
    )
    location.hash = '#/orders'
  } catch (err) {
    error.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  defaultRefundAddress()
  arbitratorService.refresh()
  if (cartService.items.value.length === 0) {
    error.value = ''
  }
})
</script>

<template>
  <div class="checkout-view">
    <section class="checkout-page container">
      <div class="checkout-head">
        <a class="btn btn-ghost btn-sm" href="#/cart"><ArrowLeft :size="14" /> Back to cart</a>
        <span class="eyebrow"><LockKeyhole :size="13" /> Multi-seller Bitcoin escrow checkout</span>
        <h1 class="page-title">Checkout</h1>
        <p class="page-lead">
          Each seller gets a separate immutable order snapshot and its own 2-of-3 Bitcoin multisig escrow with an
          independent arbitrator. Order details and shipping addresses are sent via encrypted Nostr DMs — never public.
        </p>
      </div>

      <ol class="checkout-steps" aria-label="Checkout steps">
        <li v-for="n in 4" :key="n" :class="{ active: step === n, done: step > n }">
          <span class="step-num">{{ n }}</span>
          <span>{{ n === 1 ? 'Review order' : n === 2 ? 'Delivery' : n === 3 ? 'Bitcoin escrow & arbitrator' : 'Confirm' }}</span>
        </li>
      </ol>

      <div v-if="error" class="banner banner-error" data-testid="checkout-error">
        <CircleX :size="16" /><span>{{ error }}</span>
      </div>

      <div v-if="!totals.itemCount" class="empty-card panel">
        <h3>Your cart is empty</h3>
        <a class="btn btn-primary" href="#/products">Browse products</a>
      </div>

      <!-- Step 1: review -->
      <section v-else-if="step === 1" class="checkout-card panel" data-testid="checkout-step-review">
        <h2><ShoppingCart :size="18" /> Order review</h2>
        <p class="checkout-muted">
          {{ totals.itemCount }} item(s) from {{ totals.sellers.length }} seller(s). Checkout creates one order per seller
          (and currency) — sellers never share an escrow transaction.
        </p>
        <div v-if="!validation.valid" class="banner banner-error">
          <CircleX :size="15" />
          <div>
            <strong>Cart needs attention:</strong>
            <ul>
              <li v-for="issue in validation.issues" :key="`${issue.itemId}-${issue.code}`">{{ issue.message }}</li>
            </ul>
            <a class="inline-link" href="#/cart">Return to cart to update prices/availability</a>
          </div>
        </div>
        <article v-for="quote in sellerQuotes" :key="quote.group.sellerKey" class="checkout-seller">
          <div class="seller-line">
            <strong><Store :size="15" /> {{ quote.group.storeName }}</strong>
            <span class="mono">{{ shortNpub(quote.group.storeNpub, 18, 6) }}</span>
            <span class="mono">seller pubkey {{ quote.group.storePubkey.slice(0, 16) }}…</span>
          </div>
          <table class="checkout-items">
            <thead>
              <tr><th>Product</th><th>Qty</th><th>Unit</th><th>Subtotal</th></tr>
            </thead>
            <tbody>
              <tr v-for="line in quote.group.items" :key="line.item.id">
                <td>
                  {{ line.item.productName }}
                  <span v-if="line.item.variantName" class="muted"> · {{ line.item.variantName }}</span>
                </td>
                <td class="mono">{{ line.item.quantity }}</td>
                <td class="mono">{{ formatMinor(line.item.unitPriceMinor, line.item.currency) }}</td>
                <td class="mono">{{ formatMinor(line.subtotalMinor, line.item.currency) }}</td>
              </tr>
            </tbody>
          </table>
          <div class="seller-totals">
            <template v-for="(minor, currency) in quote.group.subtotalMinorByCurrency" :key="`s-${currency}`">
              <span>Subtotal: <strong>{{ formatMinor(minor, currency as never) }}</strong></span>
            </template>
            <template v-for="(minor, currency) in quote.group.shippingMinorByCurrency" :key="`sh-${currency}`">
              <span v-if="minor > 0">Shipping: <strong>{{ formatMinor(minor, currency as never) }}</strong></span>
            </template>
            <span>Bitcoin total: <strong class="mono">{{ quote.group.totalSats.toLocaleString('en-US') }} sats</strong></span>
          </div>
        </article>
        <div class="step-actions">
          <a class="btn btn-outline" href="#/cart">Edit cart</a>
          <button type="button" class="btn btn-primary" data-testid="checkout-next-btn" :disabled="!validation.valid" @click="nextStep">
            Continue to delivery <ArrowRight :size="15" />
          </button>
        </div>
      </section>

      <!-- Step 2: shipping/delivery -->
      <section v-else-if="step === 2" class="checkout-card panel" data-testid="checkout-step-delivery">
        <h2>Delivery information</h2>
        <p class="checkout-muted">
          Shipping details are included in the immutable order snapshot and sent only as encrypted Nostr DMs to each
          seller. They are never published publicly.
        </p>
        <label class="checkbox-row">
          <input v-model="digitalOnly" type="checkbox" data-testid="checkout-digital-only" />
          <span>Digital / service delivery only (no physical shipping address required)</span>
        </label>
        <div class="form-grid">
          <label class="field"><span class="field-label">Buyer name</span><input v-model="buyerName" class="input" maxlength="64" data-testid="checkout-buyer-name" /></label>
          <label class="field"><span class="field-label">Recipient full name</span><input v-model="shipping.name" class="input" :disabled="digitalOnly" maxlength="100" /></label>
          <label class="field"><span class="field-label">Address line 1</span><input v-model="shipping.addressLine1" class="input" :disabled="digitalOnly" maxlength="160" /></label>
          <label class="field"><span class="field-label">Address line 2 (optional)</span><input v-model="shipping.addressLine2" class="input" :disabled="digitalOnly" maxlength="160" /></label>
          <label class="field"><span class="field-label">City</span><input v-model="shipping.city" class="input" :disabled="digitalOnly" maxlength="100" /></label>
          <label class="field"><span class="field-label">Postal code</span><input v-model="shipping.postalCode" class="input" :disabled="digitalOnly" maxlength="40" /></label>
          <label class="field"><span class="field-label">Country</span><input v-model="shipping.country" class="input" :disabled="digitalOnly" maxlength="80" /></label>
          <label class="field"><span class="field-label">Delivery notes (optional)</span><input v-model="shipping.notes" class="input" :disabled="digitalOnly" maxlength="400" /></label>
        </div>
        <div class="step-actions">
          <button type="button" class="btn btn-ghost" @click="prevStep">Back</button>
          <button type="button" class="btn btn-primary" data-testid="checkout-next-btn" @click="nextStep">
            Continue to escrow &amp; arbitrator <ArrowRight :size="15" />
          </button>
        </div>
      </section>

      <!-- Step 3: arbitrator & escrow -->
      <section v-else-if="step === 3" class="checkout-card panel" data-testid="checkout-step-escrow">
        <h2><ShieldCheck :size="18" /> Bitcoin on-chain 2-of-3 escrow</h2>
        <p class="checkout-muted">
          Funds are deposited to a native SegWit P2WSH 2-of-3 multisig address controlled jointly by you, the seller and
          an independent arbitrator you select below. Any two signatures can release or refund; no single participant or
          platform operator can move escrow funds alone. There is no Lightning escrow and no custodial fallback.
        </p>

        <div class="form-grid">
          <label class="field">
            <span class="field-label">Bitcoin network</span>
            <select v-model="network" class="input" @change="defaultRefundAddress">
              <option value="mainnet">Bitcoin mainnet</option>
              <option value="testnet">Bitcoin testnet</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Required confirmations before funded</span>
            <input v-model.number="confirmationTarget" class="input" type="number" min="1" max="100" step="1" />
          </label>
          <label class="field">
            <span class="field-label">Miner fee budget (sats, per escrow spend)</span>
            <input v-model.number="minerFeeSats" class="input" type="number" min="1" step="1" />
          </label>
          <label class="field">
            <span class="field-label">Your Bitcoin refund address ({{ network }})</span>
            <input v-model="buyerRefundAddress" class="input mono" :placeholder="network === 'testnet' ? 'tb1…' : 'bc1…'" />
            <span class="field-hint">Prefilled from your Nostr key-derived self-custodial wallet; you may use your own external address.</span>
          </label>
        </div>

        <div class="arbitrator-section">
          <div class="arb-head">
            <h3><UserCheck :size="16" /> Select an independent arbitrator</h3>
            <button type="button" class="btn btn-ghost btn-sm" @click="arbitratorService.refresh()">Refresh directory</button>
          </div>
          <p class="checkout-muted">
            Arbitrators are discovered from signed Nostr kind-30075 profiles; identity, Bitcoin key and payout address are
            verified locally. The platform operator is not assumed to be an arbitrator. No arbitrators available? Ask a
            trusted arbitrator to publish a profile, or paste their verified npub below.
          </p>
          <div v-if="arbitrators.length" class="arb-list">
            <button
              v-for="entry in arbitrators"
              :key="entry.profile.pubkey"
              type="button"
              class="arb-card"
              :class="{ selected: selectedArbitratorPubkey === entry.profile.pubkey }"
              :data-arbitrator-pubkey="entry.profile.pubkey"
              data-testid="arbitrator-option"
              @click="selectedArbitratorPubkey = entry.profile.pubkey"
            >
              <div class="arb-top">
                <strong><CircleCheck v-if="selectedArbitratorPubkey === entry.profile.pubkey" :size="14" /> {{ entry.profile.name }}</strong>
                <span class="badge badge-green">Verified signature</span>
              </div>
              <span class="mono">{{ shortNpub(entry.npub, 22, 8) }}</span>
              <span class="arb-desc">{{ entry.profile.description || 'Independent arbitrator' }}</span>
              <span class="arb-fee">
                Fee:
                <template v-if="entry.profile.feePolicy.type === 'flat'">
                  {{ (entry.profile.feePolicy.flatFeeSats ?? 0).toLocaleString('en-US') }} sats flat
                </template>
                <template v-else>
                  {{ ((entry.profile.feePolicy.percentBps ?? 0) / 100).toFixed(2) }}%
                  <template v-if="entry.profile.feePolicy.minFeeSats"> · min {{ entry.profile.feePolicy.minFeeSats }} sats</template>
                  <template v-if="entry.profile.feePolicy.maxFeeSats"> · max {{ entry.profile.feePolicy.maxFeeSats }} sats</template>
                </template>
                · networks: {{ entry.profile.networks.join(', ') }}
              </span>
              <span class="arb-fee">Payout: <code class="mono">{{ entry.profile.payoutAddress }}</code></span>
              <span v-if="entry.reputation" class="arb-rep">
                Rating {{ entry.reputation.averageRating }} / 5 · {{ entry.reputation.reviewCount }} review(s)
              </span>
              <span v-else class="arb-rep muted">No reviews yet</span>
            </button>
          </div>
          <div v-else class="banner banner-info">
            No arbitrator profiles found on the current relays yet. You can paste an arbitrator npub/hex public key below.
          </div>
          <div class="arb-lookup">
            <input v-model="arbitratorLookup" class="input mono" placeholder="Arbitrator npub1… or 64-char hex public key" data-testid="arbitrator-lookup-input" />
            <button type="button" class="btn btn-outline" :disabled="lookupBusy" data-testid="arbitrator-lookup-btn" @click="lookupArbitrator">
              <LoaderCircle v-if="lookupBusy" :size="14" class="spin" />
              <UserCheck v-else :size="14" />
              Verify profile
            </button>
          </div>
          <p class="checkout-muted">
            Recovery policy: all 2-of-3 spends require two signatures. Buyer + seller can always cooperate (arbitrator
            unavailable). Buyer/seller + arbitrator can resolve disputes. If two participants disappear, the script
            intentionally has no unilateral recovery path; funds remain unspent until two participants sign. This is
            documented explicitly — no unsupported guarantee of recovery is claimed.
          </p>
        </div>

        <div class="escrow-quote" data-testid="checkout-escrow-quote">
          <h3><Bitcoin :size="16" /> Escrow amounts per seller order</h3>
          <div v-for="quote in sellerQuotes" :key="`q-${quote.group.sellerKey}`" class="quote-row">
            <span>{{ quote.group.storeName }}</span>
            <span class="mono">
              {{ quote.group.totalSats.toLocaleString('en-US') }} sats product/shipping
              + {{ quote.feeSats.toLocaleString('en-US') }} sats disclosed arbitrator fee
              = <strong>{{ quote.escrowAmountSats.toLocaleString('en-US') }} sats escrow deposit</strong>
            </span>
            <span v-if="quote.feeError" class="badge badge-red">{{ quote.feeError }}</span>
          </div>
          <div class="quote-total">
            <span>Total to fund across {{ sellerQuotes.length }} seller escrow(s)</span>
            <strong class="mono">{{ totalEscrowSats.toLocaleString('en-US') }} sats · {{ (totalEscrowSats / 1e8).toFixed(8) }} BTC</strong>
          </div>
          <p class="checkout-muted">
            Disclosed arbitrator fee: {{ totalArbitratorFee.toLocaleString('en-US') }} sats total. Fees and miner budget are
            transparent before funding and are never silently deducted. The exact deposit address is generated after
            the seller and arbitrator co-sign the 2-of-3 contract.
          </p>
        </div>

        <div class="step-actions">
          <button type="button" class="btn btn-ghost" @click="prevStep">Back</button>
          <button type="button" class="btn btn-primary" data-testid="checkout-next-btn" :disabled="!arbitratorValid" @click="nextStep">
            Review &amp; confirm <ArrowRight :size="15" />
          </button>
        </div>
      </section>

      <!-- Step 4: confirm -->
      <section v-else class="checkout-card panel" data-testid="checkout-step-confirm">
        <h2><CircleCheck :size="18" /> Confirm order &amp; escrow conditions</h2>
        <div class="confirm-grid">
          <div>
            <span class="field-label">You are purchasing</span>
            <strong>{{ totals.itemCount }} item(s) from {{ totals.sellers.length }} seller(s)</strong>
            <span class="muted mono">Total {{ totals.totalSats.toLocaleString('en-US') }} sats + {{ totalArbitratorFee.toLocaleString('en-US') }} sats arbitrator fee</span>
          </div>
          <div>
            <span class="field-label">Funds are paid to</span>
            <strong>2-of-3 multisig escrow (buyer + seller + arbitrator)</strong>
            <span class="muted">Seller receives funds only after agreed release; no platform custody.</span>
          </div>
          <div>
            <span class="field-label">Arbitrator</span>
            <strong>{{ selectedArbitrator?.name }}</strong>
            <span class="mono">{{ selectedArbitrator ? shortNpub(selectedArbitrator.pubkey, 24, 8) : '' }}</span>
          </div>
          <div>
            <span class="field-label">Bitcoin amount required</span>
            <strong class="mono">{{ totalEscrowSats.toLocaleString('en-US') }} sats · {{ (totalEscrowSats / 1e8).toFixed(8) }} BTC</strong>
            <span class="muted">{{ network }} · {{ confirmationTarget }} confirmation(s) required</span>
          </div>
          <div>
            <span class="field-label">Delivery details</span>
            <strong>{{ shippingRequired ? `${shipping.name}, ${shipping.city}, ${shipping.country}` : 'Digital / service delivery' }}</strong>
          </div>
          <div>
            <span class="field-label">Refund address</span>
            <code class="mono">{{ buyerRefundAddress }}</code>
          </div>
        </div>
        <div class="confirm-notes">
          <p><strong>What happens if there is a dispute:</strong> the buyer or seller can open a dispute with evidence
          shared privately via encrypted Nostr DMs. The selected arbitrator reviews it and can authorise a release or
          refund together with one of the parties (2 of 3 signatures). Evidence is never public.</p>
          <p><strong>Payment tracking:</strong> deposits, confirmations, release and refund transactions are verified
          against Bitcoin chain providers in real time; Nostr notifications alone are never treated as payment proof.</p>
        </div>
        <label class="checkbox-row">
          <input v-model="acknowledged" type="checkbox" data-testid="checkout-acknowledge" />
          <span>I have reviewed the order, seller(s), arbitrator, disclosed fees, escrow conditions and recovery policy.</span>
        </label>
        <div class="step-actions">
          <button type="button" class="btn btn-ghost" :disabled="submitting" @click="prevStep">Back</button>
          <button
            type="button"
            class="btn btn-primary btn-lg checkout-confirm-btn"
            data-testid="checkout-confirm-btn"
            :disabled="submitting || !acknowledged || !arbitratorValid || !validation.valid"
            @click="confirmCheckout"
          >
            <LoaderCircle v-if="submitting" :size="16" class="spin" />
            <LockKeyhole v-else :size="16" />
            {{ submitting ? 'Creating encrypted orders…' : 'Confirm & create escrow order(s)' }}
          </button>
        </div>
      </section>
    </section>
  </div>
</template>

<style scoped>
.checkout-view { padding-bottom: 72px; }
.checkout-page { padding-top: 26px; display: flex; flex-direction: column; gap: 16px; }
.checkout-head { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent-2); }
.page-title { font-size: clamp(28px, 3.6vw, 40px); font-weight: 800; letter-spacing: -0.03em; }
.page-lead { max-width: 760px; color: var(--text-soft); font-size: 14px; line-height: 1.6; }
.checkout-steps { display: flex; gap: 8px; flex-wrap: wrap; list-style: none; padding: 0; margin: 0; }
.checkout-steps li { display: inline-flex; align-items: center; gap: 7px; padding: 7px 11px; border-radius: 99px; border: 1px solid var(--border); color: var(--muted); font-size: 12px; font-weight: 600; }
.checkout-steps li.active { border-color: rgba(255,255,255,0.5); color: #fafafa; background: rgba(255,255,255,0.14); }
.checkout-steps li.done { color: #dcfce7; border-color: rgba(52,211,153,0.35); }
.step-num { display: inline-flex; width: 18px; height: 18px; align-items: center; justify-content: center; border-radius: 50%; background: rgba(255,255,255,0.08); font-size: 11px; }
.checkout-card { padding: 18px; border-radius: 18px; display: flex; flex-direction: column; gap: 13px; }
.checkout-card h2 { display: inline-flex; align-items: center; gap: 8px; font-size: 20px; font-weight: 760; }
.checkout-card h3 { display: inline-flex; align-items: center; gap: 7px; font-size: 14.5px; font-weight: 700; }
.checkout-muted { color: var(--muted); font-size: 12.5px; line-height: 1.55; }
.checkout-seller { border: 1px solid var(--border); border-radius: 13px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.seller-line { display: flex; gap: 8px; flex-wrap: wrap; align-items: baseline; font-size: 12px; color: var(--muted); }
.seller-line strong { display: inline-flex; align-items: center; gap: 6px; color: var(--text); font-size: 14px; }
.checkout-items { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.checkout-items th, .checkout-items td { text-align: left; padding: 6px 4px; border-bottom: 1px solid var(--border); }
.checkout-items th { color: var(--faint); font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
.seller-totals { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); }
.seller-totals strong { color: var(--text); }
.step-actions { display: flex; justify-content: space-between; gap: 9px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid var(--border); }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field-label { font-size: 11.5px; font-weight: 650; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.checkbox-row { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--text-soft); }
.arbitrator-section { display: flex; flex-direction: column; gap: 9px; border-top: 1px solid var(--border); padding-top: 13px; }
.arb-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.arb-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
.arb-card { text-align: left; display: flex; flex-direction: column; gap: 4px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); color: var(--text-soft); font-size: 12px; cursor: pointer; }
.arb-card.selected { border-color: rgba(52,211,153,0.55); background: rgba(52,211,153,0.08); }
.arb-top { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
.arb-top strong { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; color: var(--text); }
.arb-desc { color: var(--muted); line-height: 1.45; }
.arb-fee { font-size: 11.5px; color: var(--muted); overflow-wrap: anywhere; }
.arb-rep { font-size: 11.5px; color: #e4e4e7; }
.arb-rep.muted, .muted { color: var(--faint); }
.arb-lookup { display: flex; gap: 8px; flex-wrap: wrap; }
.arb-lookup .input { flex: 1; min-width: 220px; }
.escrow-quote { display: flex; flex-direction: column; gap: 7px; padding: 12px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.06); }
.quote-row { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12.5px; color: var(--muted); }
.quote-row strong { color: var(--text); }
.quote-total { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding-top: 7px; border-top: 1px solid var(--border); font-size: 13.5px; }
.quote-total strong { color: #e4e4e7; }
.confirm-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.confirm-grid > div { display: flex; flex-direction: column; gap: 3px; padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); font-size: 13px; }
.confirm-grid code { font-size: 11px; overflow-wrap: anywhere; }
.confirm-notes { display: flex; flex-direction: column; gap: 7px; font-size: 12.5px; color: var(--text-soft); line-height: 1.55; }
.checkout-confirm-btn { margin-left: auto; }
.empty-card { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 38px; border-radius: 18px; text-align: center; }
.inline-link { color: #cffafe; text-decoration: underline; }
@media (max-width: 760px) {
  .form-grid, .confirm-grid, .arb-list { grid-template-columns: 1fr; }
}
</style>
