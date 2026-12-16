/**
 * Fiat pricing helpers. Sellers set product prices in EUR/USD/GBP/CHF; buyers
 * always settle in BTC. BTC amounts are derived from BTC/fiat rates fetched
 * from CoinGecko (with conservative fallback rates when offline/rate-limited).
 */
import { reactive } from 'vue'

export type FiatCurrency = 'EUR' | 'USD' | 'GBP' | 'CHF'

export const FIAT_CURRENCIES: readonly FiatCurrency[] = ['EUR', 'USD', 'GBP', 'CHF']

export const CURRENCY_SYMBOLS: Record<FiatCurrency, string> = { EUR: '€', USD: '$', GBP: '£', CHF: 'CHF ' }

export const FALLBACK_RATES: Record<FiatCurrency, number> = {
  EUR: 92_000,
  USD: 100_000,
  GBP: 78_000,
  CHF: 88_000,
}

export function isFiatCurrency(value: unknown): value is FiatCurrency {
  return typeof value === 'string' && (FIAT_CURRENCIES as readonly string[]).includes(value)
}

export const fx = reactive({
  /** Units of fiat per 1 BTC. */
  rates: { ...FALLBACK_RATES } as Record<FiatCurrency, number>,
  source: 'fallback' as 'fallback' | 'live',
  updatedAt: 0,
  loading: false,
})

let fxStarted = false
let fxTimer: number | null = null

export async function refreshRates(): Promise<void> {
  if (fx.loading) return
  fx.loading = true
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 5000)
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=eur,usd,gbp,chf', {
      signal: controller.signal,
    })
    if (!res.ok) return
    const data = (await res.json()) as { bitcoin?: Record<string, number> }
    const b = data?.bitcoin
    if (b && ['eur', 'usd', 'gbp', 'chf'].every((k) => typeof b[k] === 'number' && b[k] > 0)) {
      fx.rates = { EUR: b.eur, USD: b.usd, GBP: b.gbp, CHF: b.chf }
      fx.source = 'live'
      fx.updatedAt = Date.now()
    }
  } catch {
    /* offline or rate-limited: keep the previous/fallback rates */
  } finally {
    window.clearTimeout(timeout)
    fx.loading = false
  }
}

export function startFx(): void {
  if (fxStarted) return
  fxStarted = true
  void refreshRates()
  fxTimer = window.setInterval(() => void refreshRates(), 5 * 60_000)
}

export function stopFx(): void {
  if (fxTimer !== null) window.clearInterval(fxTimer)
  fxTimer = null
  fxStarted = false
}

export function btcAmount(amount: number, currency: FiatCurrency): number {
  const rate = fx.rates[currency] || FALLBACK_RATES[currency]
  return amount / rate
}

export function formatFiat(amount: number, currency: FiatCurrency): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount)
  } catch {
    return `${CURRENCY_SYMBOLS[currency]}${amount.toFixed(2)}`
  }
}

/** Format a fiat price as its approximate BTC amount (transfer is always BTC). */
export function formatBtc(amount: number, currency: FiatCurrency): string {
  const btc = btcAmount(amount, currency)
  if (!Number.isFinite(btc) || btc <= 0) return '0 BTC'
  const fixed = btc >= 1 ? btc.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : btc.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
  return `${fixed} BTC`
}

export function satsAmount(amount: number, currency: FiatCurrency): number {
  return Math.round(btcAmount(amount, currency) * 1e8)
}

export function formatSats(amount: number, currency: FiatCurrency): string {
  return `${satsAmount(amount, currency).toLocaleString('en-US')} sats`
}

export function paymentUri(
  payment: { method: 'lnurl' | 'btc'; value: string },
  amount: number,
  currency: FiatCurrency,
): string {
  const value = payment.value.trim()
  if (payment.method === 'btc') {
    return `bitcoin:${value}?amount=${btcAmount(amount, currency).toFixed(8)}`
  }
  return `lightning:${value}`
}
