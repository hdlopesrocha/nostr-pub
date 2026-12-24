<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ExternalLink, LoaderCircle, RefreshCw, ShieldCheck } from '@lucide/vue'
import { paymentTracker } from '../lib/paymentTracker'
import { formatBtc } from '../lib/fx'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{
  orderId: string
  fiatLabel?: string
}>()

const refreshing = ref(false)

const tracked = computed(() => paymentTracker.records.value.find((record) => record.orderId === props.orderId) ?? null)
const snapshot = computed(() => (tracked.value ? paymentTracker.snapshot(tracked.value) : null))
const shortTx = (txid: string | null): string => (txid ? `${txid.slice(0, 12)}…${txid.slice(-6)}` : '—')
const updatedLabel = computed(() => {
  const ts = snapshot.value?.lastUpdatedAt
  if (!ts) return 'never'
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return String(ts)
  }
})

function badgeClass(state: string | undefined): string {
  if (!state) return 'badge'
  if (state === 'PAYMENT_RELEASED' || state === 'REFUNDED' || state === 'ESCROW_FUNDED') return 'badge-green'
  if (state === 'DISPUTE_OPENED' || state === 'UNDER_ARBITRATION' || state === 'RECOVERY_REQUIRED') return 'badge-red'
  if (state === 'ESCROW_EXPIRED' || state === 'TRANSACTION_DETECTED' || state === 'AWAITING_CONFIRMATIONS') return 'badge-amber'
  return 'badge-cyan'
}

async function refreshNow(): Promise<void> {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await paymentTracker.refreshOrder(props.orderId)
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    refreshing.value = false
  }
}

onMounted(() => {
  if (paymentTracker.get(props.orderId)) void paymentTracker.refreshOrder(props.orderId).catch(() => undefined)
})
</script>

<template>
  <div class="payment-tracking panel" data-testid="payment-tracking-card" :data-payment-state="snapshot?.state ?? ''">
    <div class="pt-head">
      <div class="pt-title">
        <ShieldCheck :size="15" />
        <strong>Bitcoin payment tracking</strong>
        <span v-if="snapshot" class="badge" :class="badgeClass(snapshot.state)">{{ snapshot.stateLabel }}</span>
        <span v-else class="badge">Not tracked yet</span>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="refreshing" @click="refreshNow">
        <LoaderCircle v-if="refreshing" :size="13" class="spin" />
        <RefreshCw v-else :size="13" />
        Refresh chain
      </button>
    </div>

    <template v-if="snapshot">
      <div class="pt-grid">
        <div class="pt-row">
          <span>Amount</span>
          <strong class="mono">{{ snapshot.expectedAmountSats.toLocaleString('en-US') }} sats · {{ snapshot.btcValue }}</strong>
        </div>
        <div v-if="fiatLabel" class="pt-row">
          <span>Fiat equivalent (checkout quote)</span>
          <span>{{ fiatLabel }}</span>
        </div>
        <div class="pt-row">
          <span>Deposit address</span>
          <code class="mono">{{ snapshot.escrowAddress }}</code>
        </div>
        <div class="pt-row">
          <span>Deposit transaction</span>
          <span class="mono">
            {{ shortTx(snapshot.depositTxid) }}
            <a
              v-if="snapshot.explorerDepositTxUrl"
              :href="snapshot.explorerDepositTxUrl"
              target="_blank"
              rel="noopener"
            >
              <ExternalLink :size="12" />
            </a>
          </span>
        </div>
        <div class="pt-row">
          <span>Confirmations</span>
          <strong class="mono">{{ snapshot.confirmations }} / {{ snapshot.requiredConfirmations }}</strong>
        </div>
        <div class="pt-row">
          <span>Release transaction</span>
          <span class="mono">
            {{ shortTx(snapshot.releaseTxid) }}
            <a v-if="snapshot.explorerReleaseTxUrl" :href="snapshot.explorerReleaseTxUrl" target="_blank" rel="noopener">
              <ExternalLink :size="12" />
            </a>
          </span>
        </div>
        <div class="pt-row">
          <span>Refund transaction</span>
          <span class="mono">
            {{ shortTx(snapshot.refundTxid) }}
            <a v-if="snapshot.explorerRefundTxUrl" :href="snapshot.explorerRefundTxUrl" target="_blank" rel="noopener">
              <ExternalLink :size="12" />
            </a>
          </span>
        </div>
        <div class="pt-row">
          <span>Network / providers</span>
          <span class="mono">
            {{ snapshot.network }} · {{ snapshot.sources.length ? snapshot.sources.join(', ') : 'awaiting data' }}
            <span v-if="!snapshot.consistent" class="badge badge-red">providers disagree</span>
          </span>
        </div>
        <div class="pt-row">
          <span>Last update</span>
          <span class="mono">{{ updatedLabel }}</span>
        </div>
      </div>
      <p v-if="snapshot.stale" class="banner banner-warn">
        Payment data may be stale (blockchain provider unavailable or retrying){{ snapshot.lastError ? `: ${snapshot.lastError}` : '' }}.
        Status is never advanced from stale or unverified data.
      </p>
      <p v-else-if="snapshot.lastError" class="banner banner-warn">
        Provider warning: {{ snapshot.lastError }}
      </p>
      <div v-if="snapshot.history.length" class="pt-history">
        <span class="pt-history-title">Latest verified updates</span>
        <ul>
          <li v-for="(entry, index) in snapshot.history.slice(-5).reverse()" :key="`${entry.at}-${entry.state}-${index}`">
            <span class="mono">{{ new Date(entry.at).toLocaleTimeString() }}</span>
            <strong>{{ entry.state }}</strong>
            <span>{{ entry.detail }}</span>
          </li>
        </ul>
      </div>
      <p class="pt-note">
        Blockchain is the source of truth. Nostr events are coordination notifications only; confirmations are verified
        against independent chain providers. Public APIs are convenience indexers, not full node validation.
      </p>
    </template>
    <p v-else class="pt-note">
      Payment tracking starts once the escrow contract is co-signed and the deposit address is agreed. Send BTC to the
      escrow address; the tracker will detect the transaction and confirmations automatically.
    </p>
  </div>
</template>

<style scoped>
.payment-tracking {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px;
  border-radius: 14px;
}
.pt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.pt-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13px;
}
.pt-title svg {
  color: var(--amber);
}
.pt-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 14px;
}
.pt-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: baseline;
  font-size: 12px;
  color: var(--muted);
  min-width: 0;
}
.pt-row strong,
.pt-row code,
.pt-row span:last-child {
  color: var(--text-soft);
  text-align: right;
  overflow-wrap: anywhere;
}
.pt-row a {
  margin-left: 4px;
  display: inline-flex;
  vertical-align: middle;
  color: var(--accent-2);
}
.pt-history ul {
  margin: 5px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--muted);
}
.pt-history li {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.pt-history-title {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--faint);
}
.pt-note {
  font-size: 11.5px;
  color: var(--faint);
  line-height: 1.5;
}
@media (max-width: 700px) {
  .pt-grid {
    grid-template-columns: 1fr;
  }
}
</style>
