/**
 * Direct developer donations — same system as https://hdlopesrocha.github.io/
 *
 * - Lightning Address (LNURL-pay): the browser fetches wallet params and
 *   requests an invoice directly; no account, key or backend is involved.
 * - Bitcoin Silent Payments (BIP-352): a reusable static address + QR image.
 *
 * Nothing here touches Nostr or the app's identity/crypto services.
 */
export const LIGHTNING_ADDRESS = 'hdlrocha@walletofsatoshi.com'
export const LNURLP_ENDPOINT = 'https://walletofsatoshi.com/.well-known/lnurlp/hdlrocha'
export const BITCOIN_ADDRESS =
  'sp1qqdtw0c2d78vcq5fa4vdsnenyv8gcez7vk8kgnpwgq3ppsdzmave5sq3yzl84p3plekwdd2c6a72qf87ljh0upvptlglaen37pqx6f2v8wvhssn3j'

export const DONATE_PRESETS_SATS = [21, 100, 1000, 21000] as const
export const DONATE_DEFAULT_SATS = 100

export const DEVELOPER_PORTFOLIO_URL = 'https://hdlopesrocha.github.io/'
export const DEVELOPER_GITHUB_URL = 'https://github.com/hdlopesrocha'
export const DEVELOPER_NAME = 'Henrique Lopes Rocha'

export interface LnurlPayParams {
  tag?: unknown
  callback?: unknown
  minSendable?: unknown
  maxSendable?: unknown
  commentAllowed?: unknown
}

export interface LightningInvoiceResult {
  invoice: string
  amountSats: number
}

export interface DonationFetchResponse {
  ok: boolean
  json(): Promise<unknown>
}

export type DonationFetch = (url: string) => Promise<DonationFetchResponse>

export class LnurlRangeError extends Error {
  readonly minSats: number
  readonly maxSats: number

  constructor(minSats: number, maxSats: number) {
    super(`Lightning wallet allows ${minSats}–${maxSats} sats`)
    this.name = 'LnurlRangeError'
    this.minSats = minSats
    this.maxSats = maxSats
  }
}

/**
 * Request a Lightning invoice from the configured LNURL-pay endpoint.
 * Mirrors the portfolio implementation: fetch payRequest params, validate
 * tag/callback and amount limits, then fetch the invoice with optional comment.
 */
export async function requestLightningInvoice(input: {
  amountSats: number
  comment?: string
  endpoint?: string
  fetchImpl?: DonationFetch
}): Promise<LightningInvoiceResult> {
  const amountSats = Math.floor(Number(input.amountSats))
  if (!Number.isFinite(amountSats) || amountSats < 1) {
    throw new Error('Enter at least 1 sat')
  }
  const fetcher: DonationFetch =
    input.fetchImpl ?? ((url) => (globalThis.fetch(url) as unknown as Promise<DonationFetchResponse>))
  const endpoint = input.endpoint ?? LNURLP_ENDPOINT
  const paramsRes = await fetcher(endpoint)
  if (!paramsRes.ok) throw new Error('LNURL wallet parameters could not be fetched')
  const params = (await paramsRes.json()) as LnurlPayParams
  if (params.tag !== 'payRequest' || typeof params.callback !== 'string' || !params.callback) {
    throw new Error('LNURL endpoint is not a payable Lightning address')
  }
  const minSendable = Number(params.minSendable)
  const maxSendable = Number(params.maxSendable)
  if (!Number.isFinite(minSendable) || !Number.isFinite(maxSendable) || maxSendable < minSendable) {
    throw new Error('LNURL wallet returned invalid amount limits')
  }
  const msats = amountSats * 1000
  if (msats < minSendable || msats > maxSendable) {
    throw new LnurlRangeError(Math.ceil(minSendable / 1000), Math.floor(maxSendable / 1000))
  }
  const callback = new URL(params.callback)
  callback.searchParams.set('amount', String(msats))
  const commentAllowed = Number.isFinite(Number(params.commentAllowed))
    ? Math.max(0, Math.min(200, Math.floor(Number(params.commentAllowed))))
    : 0
  const comment = (input.comment ?? '').trim().slice(0, commentAllowed)
  if (comment && commentAllowed > 0) callback.searchParams.set('comment', comment)

  const invRes = await fetcher(callback.toString())
  if (!invRes.ok) throw new Error('Lightning invoice request failed')
  const invoicePayload = (await invRes.json()) as { pr?: unknown }
  if (typeof invoicePayload.pr !== 'string' || !/^lnbc/i.test(invoicePayload.pr)) {
    throw new Error('Wallet did not return a valid Lightning invoice')
  }
  return { invoice: invoicePayload.pr, amountSats }
}

/** Parse optional ?sats=/amount= and ?comment=/message= donation links. */
export function parseDonationQuery(search: string): { sats?: number; comment?: string } {
  const params = new URLSearchParams(search)
  const rawAmount = params.get('sats') ?? params.get('amount')
  const rawComment = params.get('comment') ?? params.get('message')
  const result: { sats?: number; comment?: string } = {}
  if (rawComment) result.comment = rawComment.trim().slice(0, 200)
  if (rawAmount !== null && rawAmount.trim() !== '') {
    const parsed = Number(rawAmount)
    if (Number.isFinite(parsed) && parsed >= 1) result.sats = Math.floor(parsed)
  }
  return result
}
