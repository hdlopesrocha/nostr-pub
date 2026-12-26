<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, CircleX, Copy, ExternalLink, LoaderCircle, Zap } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { zapService, type ZapInvoiceResult } from '../lib/zapService'
import { describeError } from '../lib/ui'

const props = defineProps<{
  recipientPubkey: string
  eventId?: string
  recipientName?: string
}>()
const emit = defineEmits<{ (e: 'close'): void }>()

const amount = ref(21)
const comment = ref('')
const busy = ref(false)
const error = ref('')
const invoice = ref<ZapInvoiceResult | null>(null)
const status = ref<'idle' | 'invoice' | 'paying' | 'sent' | 'receipt' | 'failed'>('idle')
const receiptMessage = ref('')
const copied = ref(false)
const weblnAvailable = computed(() => {
  const w = (globalThis as unknown as { webln?: { sendPayment?: unknown } }).webln
  return typeof w?.sendPayment === 'function'
})

async function createInvoice(): Promise<void> {
  if (busy.value) return
  error.value = ''
  receiptMessage.value = ''
  const sats = Math.floor(Number(amount.value))
  if (!Number.isFinite(sats) || sats <= 0) {
    error.value = 'Enter a positive whole number of sats'
    return
  }
  busy.value = true
  try {
    invoice.value = await zapService.createZapInvoice({
      recipientPubkey: props.recipientPubkey,
      amountSats: sats,
      comment: comment.value.trim(),
      ...(props.eventId ? { eventId: props.eventId } : {}),
    })
    status.value = 'invoice'
  } catch (err) {
    error.value = describeError(err)
    status.value = 'failed'
  } finally {
    busy.value = false
  }
}

async function payWithWebLn(): Promise<void> {
  if (!invoice.value || busy.value) return
  error.value = ''
  receiptMessage.value = ''
  busy.value = true
  status.value = 'paying'
  try {
    const result = await zapService.payWithWebLn(invoice.value.invoice)
    status.value = 'sent'
    receiptMessage.value = `Wallet reports payment sent${result.preimage ? ` (preimage ${result.preimage.slice(0, 12)}…)` : ''}. Waiting for a valid kind-9735 zap receipt before showing a confirmed zap.`
    void checkReceipt()
  } catch (err) {
    error.value = describeError(err)
    status.value = 'invoice'
  } finally {
    busy.value = false
  }
}

async function checkReceipt(): Promise<void> {
  if (!invoice.value) return
  try {
    if (invoice.value.target.eventId) await zapService.fetchReceiptsForEvent(invoice.value.target.eventId)
    else await zapService.fetchReceiptsForProfile(props.recipientPubkey)
    const list = invoice.value.target.eventId
      ? zapService.receipts[invoice.value.target.eventId] ?? []
      : zapService.profileReceipts[props.recipientPubkey] ?? []
    const match = list.find((r) => {
      try {
        const desc = r.event.tags.find((t) => t[0] === 'description')?.[1]
        const zr = desc ? (JSON.parse(desc) as { id?: string }) : null
        return zr?.id === invoice.value?.zapRequest.id
      } catch {
        return false
      }
    })
    if (!match) {
      receiptMessage.value = 'No valid zap receipt found yet. An invoice is not a confirmed payment.'
      return
    }
    const verified = await zapService.verifyReceiptWithEndpoint(match, props.recipientPubkey)
    if (!verified.valid) {
      receiptMessage.value = `Receipt rejected: ${verified.error}`
      return
    }
    status.value = 'receipt'
    receiptMessage.value = `Zap receipt verified: ${match.amountSats.toLocaleString('en-US')} sats.`
  } catch (err) {
    receiptMessage.value = describeError(err)
  }
}

async function copyInvoice(): Promise<void> {
  if (!invoice.value) return
  try {
    await navigator.clipboard.writeText(invoice.value.invoice)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    /* manual copy fallback */
  }
}
</script>

<template>
  <BaseModal
    :title="`Zap ${recipientName || 'Nostr user'}`"
    subtitle="NIP-57 Lightning Zap via the recipient's LNURL-pay endpoint. Independent from on-chain Bitcoin donations."
    size="md"
    @close="emit('close')"
  >
    <div class="zap-dialog" data-testid="zap-dialog">
      <template v-if="!invoice">
        <label class="field">
          <span class="field-label">Amount (sats)</span>
          <input v-model.number="amount" class="input mono" type="number" min="1" step="1" data-testid="zap-amount-input" />
        </label>
        <label class="field">
          <span class="field-label">Public comment (optional)</span>
          <input v-model="comment" class="input" maxlength="300" data-testid="zap-comment-input" />
        </label>
        <div v-if="error" class="banner banner-error" data-testid="zap-error"><CircleX :size="15" /> {{ error }}</div>
        <button type="button" class="btn btn-primary" :disabled="busy" data-testid="zap-create-invoice-btn" @click="createInvoice">
          <LoaderCircle v-if="busy" :size="14" class="spin" />
          <Zap v-else :size="14" />
          {{ busy ? 'Requesting invoice…' : 'Request Lightning invoice' }}
        </button>
      </template>
      <template v-else>
        <div class="banner banner-info">
          <Zap :size="15" />
          <span>
            {{ invoice.amountSats.toLocaleString('en-US') }} sats · {{ invoice.zapRequest.kind === 9734 ? 'kind-9734 zap request signed' : '' }}
            · invoice created (not yet confirmed until paid and receipted).
          </span>
        </div>
        <code class="invoice-box mono" data-testid="zap-invoice">{{ invoice.invoice }}</code>
        <div class="zap-actions">
          <button type="button" class="btn btn-outline btn-sm" @click="copyInvoice">
            <Check v-if="copied" :size="13" /><Copy v-else :size="13" /> {{ copied ? 'Copied' : 'Copy invoice' }}
          </button>
          <a class="btn btn-soft btn-sm" :href="`lightning:${invoice.invoice}`" data-testid="zap-open-wallet">
            <ExternalLink :size="13" /> Open Lightning wallet
          </a>
          <button
            v-if="weblnAvailable"
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="busy"
            data-testid="zap-webln-pay-btn"
            @click="payWithWebLn"
          >
            <LoaderCircle v-if="busy" :size="13" class="spin" /><Zap v-else :size="13" /> Pay with WebLN
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-testid="zap-check-receipt-btn" @click="checkReceipt">
            Check zap receipt
          </button>
        </div>
        <div v-if="error" class="banner banner-error"><CircleX :size="15" /> {{ error }}</div>
        <div v-if="receiptMessage" class="banner" :class="status === 'receipt' ? 'banner-info' : 'banner-amber'" data-testid="zap-receipt-status">
          {{ receiptMessage }}
        </div>
      </template>
    </div>
    <template #footer>
      <button type="button" class="btn btn-outline" @click="emit('close')">Close</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.zap-dialog { display: flex; flex-direction: column; gap: 11px; }
.invoice-box { display: block; padding: 10px; border: 1px solid var(--border); border-radius: 10px; font-size: 11px; overflow-wrap: anywhere; max-height: 130px; overflow: auto; }
.zap-actions { display: flex; flex-wrap: wrap; gap: 7px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
