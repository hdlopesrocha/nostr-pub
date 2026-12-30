/**
 * Modular Bitcoin chain data provider layer.
 *
 * External services are only used for blockchain reads (UTXO/tx/status) and
 * transaction broadcast. They never control escrow keys or funds. We query
 * multiple independent Esplora-compatible providers where possible and
 * validate every response (txid, scripts, integer satoshi values) locally.
 *
 * Trust note: public APIs are convenience indexers, not a substitute for
 * independently validating the Bitcoin blockchain. Responses that disagree
 * between providers are flagged instead of silently trusted.
 */
import * as btc from '@scure/btc-signer'
import { hexToBytes } from './crypto'
import {
  ESCROW_DEFAULT_API,
  type EscrowNetwork,
  type EscrowUtxo,
  isValidBitcoinAddress,
} from './escrowBitcoin'

export type ProviderNetwork = EscrowNetwork

export interface ChainTxStatus {
  confirmed: boolean
  blockHeight?: number
  blockHash?: string
  blockTime?: number
  confirmations: number
}

export interface ChainTxOutput {
  vout: number
  valueSats: number
  scriptHex: string
  address?: string
}

export interface ChainTx {
  txid: string
  status: ChainTxStatus
  outputs: ChainTxOutput[]
  inputs: { txid?: string; vout?: number }[]
  source: string
  /** All sources that returned a valid response. */
  sources: string[]
  /** True when all responding providers agree on the essential tx data. */
  consistent: boolean
}

export interface ChainRequestOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  apiBase?: string
}

export interface ChainProvider {
  id: string
  name: string
  privacyNote: string
  defaultBase(network: ProviderNetwork): string
  explorerTxUrl(txid: string, network: ProviderNetwork): string
  explorerAddressUrl(address: string, network: ProviderNetwork): string
}

export function btcNetworkParams(network: ProviderNetwork): typeof btc.NETWORK {
  return network === 'testnet' ? btc.TEST_NETWORK : btc.NETWORK
}

export function addressToScriptHex(address: string, network: ProviderNetwork): string {
  if (!isValidBitcoinAddress(address, network)) throw new Error('Invalid Bitcoin address for network')
  const decoded = btc.Address(btcNetworkParams(network)).decode(address.trim())
  const script = btc.OutScript.encode(decoded)
  return Array.from(script)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function withTimeoutFetch(fetchImpl: typeof fetch | undefined, timeoutMs: number): typeof fetch {
  const base = fetchImpl ?? fetch
  if (timeoutMs <= 0) return base
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const externalSignal = init?.signal
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort()
        else externalSignal.addEventListener('abort', () => controller.abort(), { once: true })
      }
      return await base(input, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }) as typeof fetch
}

export class EsploraProvider implements ChainProvider {
  readonly id: string
  readonly name: string
  readonly privacyNote =
    'Queries leak the queried address/txid to this public API. Public APIs do not offer the same verification guarantees as running a validating node.'

  constructor(
    readonly config: {
      id: string
      name: string
      mainnetBase: string
      testnetBase: string
      explorerMainnet: string
      explorerTestnet: string
      privacyNote?: string
    },
  ) {
    this.id = config.id
    this.name = config.name
    if (config.privacyNote) {
      Object.defineProperty(this, 'privacyNote', { value: config.privacyNote })
    }
  }

  defaultBase(network: ProviderNetwork): string {
    return (network === 'testnet' ? this.config.testnetBase : this.config.mainnetBase).replace(/\/+$/, '')
  }

  explorerTxUrl(txid: string, network: ProviderNetwork): string {
    const base = (network === 'testnet' ? this.config.explorerTestnet : this.config.explorerMainnet).replace(/\/+$/, '')
    return `${base}/tx/${encodeURIComponent(txid)}`
  }

  explorerAddressUrl(address: string, network: ProviderNetwork): string {
    const base = (network === 'testnet' ? this.config.explorerTestnet : this.config.explorerMainnet).replace(/\/+$/, '')
    return `${base}/address/${encodeURIComponent(address)}`
  }
}

export const DEFAULT_PROVIDERS: readonly ChainProvider[] = [
  new EsploraProvider({
    id: 'mempool',
    name: 'mempool.space',
    mainnetBase: 'https://mempool.space/api',
    testnetBase: 'https://mempool.space/testnet/api',
    explorerMainnet: 'https://mempool.space',
    explorerTestnet: 'https://mempool.space/testnet',
  }),
  new EsploraProvider({
    id: 'blockstream',
    name: 'Blockstream Esplora',
    mainnetBase: 'https://blockstream.info/api',
    testnetBase: 'https://blockstream.info/testnet/api',
    explorerMainnet: 'https://blockstream.info',
    explorerTestnet: 'https://blockstream.info/testnet',
  }),
]

export class CustomEsploraProvider extends EsploraProvider {
  constructor(baseUrl: string, id = 'custom-esplora') {
    const base = baseUrl.trim().replace(/\/+$/, '')
    super({
      id,
      name: 'Custom Esplora API',
      mainnetBase: base,
      testnetBase: base,
      explorerMainnet: base.replace(/\/api$/, ''),
      explorerTestnet: base.replace(/\/api$/, ''),
      privacyNote: 'Queries go to the configured custom Esplora endpoint; trust depends on who operates it.',
    })
  }
}

interface ProviderConfig {
  providers: ChainProvider[]
  customBase?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export class BitcoinChainClient {
  private providers: ChainProvider[]
  private readonly fetchImpl?: typeof fetch
  private readonly timeoutMs: number

  constructor(config: ProviderConfig = { providers: [...DEFAULT_PROVIDERS] }) {
    this.providers = [...config.providers]
    this.fetchImpl = config.fetchImpl
    this.timeoutMs = config.timeoutMs ?? 8000
    if (config.customBase) this.providers.unshift(new CustomEsploraProvider(config.customBase))
  }

  listProviders(): ChainProvider[] {
    return [...this.providers]
  }

  explorerTxUrl(txid: string, network: ProviderNetwork): string {
    return this.providers[0]?.explorerTxUrl(txid, network) ?? ''
  }

  explorerAddressUrl(address: string, network: ProviderNetwork): string {
    return this.providers[0]?.explorerAddressUrl(address, network) ?? ''
  }

  private fetchWithTimeout(): typeof fetch {
    return withTimeoutFetch(this.fetchImpl, this.timeoutMs)
  }

  private async fetchJson(url: string, init?: RequestInit): Promise<unknown> {
    const res = await this.fetchWithTimeout()(url, {
      ...(init ?? {}),
      headers: { accept: 'application/json', ...(init?.headers ?? {}) },
    })
    if (!res.ok) throw new Error(`Bitcoin API error (${res.status})`)
    try {
      return await res.json()
    } catch {
      throw new Error('Bitcoin API returned invalid JSON')
    }
  }

  private async fetchTipHeight(provider: ChainProvider, network: ProviderNetwork, baseUrl?: string): Promise<number | null> {
    const base = (baseUrl ?? provider.defaultBase(network)).replace(/\/+$/, '')
    try {
      const res = await this.fetchWithTimeout()(`${base}/blocks/tip/height`, {
        headers: { accept: 'text/plain' },
      })
      if (!res.ok) return null
      const text = (await res.text()).trim()
      if (!/^\d+$/.test(text)) return null
      const height = Number(text)
      return Number.isSafeInteger(height) && height >= 0 ? height : null
    } catch {
      return null
    }
  }

  private parseTxResponse(raw: unknown, txid: string, source: string, tipHeight: number | null): Omit<ChainTx, 'sources' | 'consistent'> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid Bitcoin transaction JSON')
    const rec = raw as Record<string, unknown>
    if (typeof rec.txid !== 'string' || rec.txid.toLowerCase() !== txid.toLowerCase()) {
      throw new Error('Bitcoin API returned a different transaction id')
    }
    const statusRaw = rec.status && typeof rec.status === 'object' ? (rec.status as Record<string, unknown>) : {}
    const confirmed = statusRaw.confirmed === true
    const blockHeight =
      typeof statusRaw.block_height === 'number' && Number.isInteger(statusRaw.block_height) && statusRaw.block_height > 0
        ? statusRaw.block_height
        : undefined
    const blockHash =
      typeof statusRaw.block_hash === 'string' && /^[0-9a-fA-F]{64}$/.test(statusRaw.block_hash)
        ? statusRaw.block_hash.toLowerCase()
        : undefined
    const blockTime =
      typeof statusRaw.block_time === 'number' && Number.isFinite(statusRaw.block_time) && statusRaw.block_time > 0
        ? Math.floor(statusRaw.block_time)
        : undefined
    let confirmations = 0
    if (confirmed && blockHeight !== undefined && tipHeight !== null && tipHeight >= blockHeight) {
      confirmations = tipHeight - blockHeight + 1
    } else if (confirmed) {
      // Confirmed but tip unavailable: treat as at least 1 confirmation (never 0).
      confirmations = 1
    }
    if (!Array.isArray(rec.vout)) throw new Error('Bitcoin transaction has no outputs')
    const outputs: ChainTxOutput[] = []
    for (let outIndex = 0; outIndex < rec.vout.length; outIndex++) {
      const rawOut = rec.vout[outIndex]
      if (!rawOut || typeof rawOut !== 'object' || Array.isArray(rawOut)) continue
      const out = rawOut as Record<string, unknown>
      // Esplora (/tx/:txid) returns vout entries without a numeric vout field:
      // the output index is the array position. Keep accepting an explicit index.
      const voutIndex =
        typeof out.vout === 'number' && Number.isInteger(out.vout) && out.vout >= 0 ? out.vout : outIndex
      if (typeof out.value !== 'number' || !Number.isFinite(out.value) || !Number.isInteger(out.value) || out.value < 0) continue
      if (typeof out.scriptpubkey !== 'string' || !/^[0-9a-fA-F]+$/.test(out.scriptpubkey)) continue
      outputs.push({
        vout: voutIndex,
        valueSats: out.value,
        scriptHex: out.scriptpubkey.toLowerCase(),
        ...(typeof out.scriptpubkey_address === 'string' && out.scriptpubkey_address
          ? { address: out.scriptpubkey_address }
          : {}),
      })
    }
    const inputs: ChainTx['inputs'] = []
    if (Array.isArray(rec.vin)) {
      for (const rawIn of rec.vin) {
        if (!rawIn || typeof rawIn !== 'object') continue
        const inp = rawIn as Record<string, unknown>
        inputs.push({
          ...(typeof inp.txid === 'string' && /^[0-9a-fA-F]{64}$/.test(inp.txid) ? { txid: inp.txid.toLowerCase() } : {}),
          ...(typeof inp.vout === 'number' && Number.isInteger(inp.vout) ? { vout: inp.vout } : {}),
        })
      }
    }
    return {
      txid: txid.toLowerCase(),
      status: {
        confirmed,
        ...(blockHeight !== undefined ? { blockHeight } : {}),
        ...(blockHash ? { blockHash } : {}),
        ...(blockTime !== undefined ? { blockTime } : {}),
        confirmations,
      },
      outputs,
      inputs,
      source,
    }
  }

  private txFingerprint(tx: Pick<ChainTx, 'txid' | 'status' | 'outputs'>): string {
    return [
      tx.txid,
      tx.status.confirmed ? 'c' : 'u',
      tx.status.blockHeight ?? '',
      tx.status.blockHash ?? '',
      tx.outputs
        .map((o) => `${o.vout}:${o.valueSats}:${o.scriptHex}`)
        .sort()
        .join('|'),
    ].join('/')
  }

  /** Fetch a transaction from one provider (validated). */
  async getTxFromProvider(
    txid: string,
    network: ProviderNetwork,
    provider: ChainProvider,
    opts: { baseUrl?: string } = {},
  ): Promise<ChainTx> {
    if (!/^[0-9a-fA-F]{64}$/.test(txid)) throw new Error('Invalid transaction id')
    const base = (opts.baseUrl ?? provider.defaultBase(network)).replace(/\/+$/, '')
    const [raw, tip] = await Promise.all([
      this.fetchJson(`${base}/tx/${txid.toLowerCase()}`),
      this.fetchTipHeight(provider, network, base),
    ])
    const parsed = this.parseTxResponse(raw, txid, provider.id, tip)
    return { ...parsed, sources: [provider.id], consistent: true }
  }

  /**
   * Fetch a transaction and cross-check across all configured providers.
   * Throws when no provider returns a valid transaction. If providers disagree
   * the response still carries `consistent: false` so callers can surface it.
   */
  async getTx(txid: string, network: ProviderNetwork, opts: { providers?: ChainProvider[] } = {}): Promise<ChainTx> {
    const providers = opts.providers ?? this.providers
    const results = await Promise.allSettled(providers.map((provider) => this.getTxFromProvider(txid, network, provider)))
    const ok = results
      .filter((r): r is PromiseFulfilledResult<ChainTx> => r.status === 'fulfilled')
      .map((r) => r.value)
    if (!ok.length) {
      const firstReason = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
      const message = firstReason?.reason instanceof Error ? firstReason.reason.message : 'unknown error'
      throw new Error(`Bitcoin providers unavailable or rejected the transaction: ${message}`)
    }
    const groups = new Map<string, ChainTx[]>()
    for (const tx of ok) {
      const key = this.txFingerprint(tx)
      const list = groups.get(key) ?? []
      list.push(tx)
      groups.set(key, list)
    }
    let chosen = ok[0]
    if (groups.size > 1) {
      // Prefer the response agreed on by the most providers.
      chosen = [...groups.values()].sort((a, b) => b.length - a.length)[0][0]
    }
    const consistent = groups.size === 1
    return {
      ...chosen,
      sources: ok.map((t) => t.source),
      consistent,
    }
  }

  async getUtxos(
    address: string,
    network: ProviderNetwork,
    opts: { providers?: ChainProvider[] } = {},
  ): Promise<EscrowUtxo[]> {
    if (!isValidBitcoinAddress(address, network)) throw new Error('Invalid Bitcoin address for network')
    const providers = opts.providers ?? this.providers
    let lastError: unknown = null
    for (const provider of providers) {
      try {
        const base = provider.defaultBase(network).replace(/\/+$/, '')
        const data = await this.fetchJson(`${base}/address/${encodeURIComponent(address)}/utxo`)
        if (!Array.isArray(data)) throw new Error('Unexpected UTXO response')
        const out: EscrowUtxo[] = []
        for (const raw of data) {
          if (!raw || typeof raw !== 'object') continue
          const rec = raw as Record<string, unknown>
          if (typeof rec.txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(rec.txid)) continue
          if (typeof rec.vout !== 'number' || !Number.isInteger(rec.vout) || rec.vout < 0) continue
          if (typeof rec.value !== 'number' || !Number.isInteger(rec.value) || rec.value <= 0) continue
          const statusRaw = rec.status && typeof rec.status === 'object' ? (rec.status as Record<string, unknown>) : {}
          const height =
            typeof statusRaw.block_height === 'number' && Number.isInteger(statusRaw.block_height)
              ? statusRaw.block_height
              : undefined
          out.push({
            txid: rec.txid.toLowerCase(),
            vout: rec.vout,
            valueSats: rec.value,
            ...(height !== undefined ? { blockHeight: height } : {}),
          } as EscrowUtxo & { blockHeight?: number })
        }
        return out
      } catch (err) {
        lastError = err
      }
    }
    throw new Error(`Bitcoin API unreachable: ${(lastError as Error)?.message ?? String(lastError)}`)
  }

  /**
   * Verify that a transaction pays at least `minAmountSats` to `address`.
   * Uses script comparison (not the API's address label) and validates values.
   */
  async verifyPayment(opts: {
    txid: string
    address: string
    network: ProviderNetwork
    minAmountSats: number
    requiredConfirmations?: number
  }): Promise<{
    tx: ChainTx
    matchedOutputs: ChainTxOutput[]
    totalPaidSats: number
    meetsAmount: boolean
    meetsConfirmations: boolean
    confirmations: number
  }> {
    if (!Number.isSafeInteger(opts.minAmountSats) || opts.minAmountSats <= 0) {
      throw new Error('Invalid expected payment amount')
    }
    const scriptHex = addressToScriptHex(opts.address, opts.network)
    const tx = await this.getTx(opts.txid, opts.network)
    const matchedOutputs = tx.outputs.filter((out) => out.scriptHex === scriptHex)
    const totalPaidSats = matchedOutputs.reduce((sum, out) => sum + out.valueSats, 0)
    if (!Number.isSafeInteger(totalPaidSats)) throw new Error('Transaction output sum overflow')
    const required = Math.max(0, opts.requiredConfirmations ?? 1)
    return {
      tx,
      matchedOutputs,
      totalPaidSats,
      meetsAmount: totalPaidSats >= opts.minAmountSats,
      meetsConfirmations: tx.status.confirmed && tx.status.confirmations >= required,
      confirmations: tx.status.confirmations,
    }
  }

  /** Fetch recent transactions for an address (used by polling fallback / address monitoring). */
  async getAddressTxs(address: string, network: ProviderNetwork): Promise<string[]> {
    if (!isValidBitcoinAddress(address, network)) throw new Error('Invalid Bitcoin address for network')
    let lastError: unknown = null
    for (const provider of this.providers) {
      try {
        const base = provider.defaultBase(network).replace(/\/+$/, '')
        const data = await this.fetchJson(`${base}/address/${encodeURIComponent(address)}/txs`)
        if (!Array.isArray(data)) throw new Error('Unexpected address tx response')
        const txids: string[] = []
        for (const raw of data) {
          if (!raw || typeof raw !== 'object') continue
          const rec = raw as Record<string, unknown>
          if (typeof rec.txid === 'string' && /^[0-9a-fA-F]{64}$/.test(rec.txid)) txids.push(rec.txid.toLowerCase())
        }
        return txids
      } catch (err) {
        lastError = err
      }
    }
    throw new Error(`Bitcoin API unreachable: ${(lastError as Error)?.message ?? String(lastError)}`)
  }

  /**
   * Broadcast a raw transaction. Tries providers sequentially (failover) and
   * verifies the returned txid matches the expected txid when supplied.
   */
  async broadcast(txHex: string, network: ProviderNetwork, opts: { expectedTxid?: string } = {}): Promise<{ txid: string; source: string }> {
    if (!/^[0-9a-fA-F]+$/.test(txHex) || txHex.length < 20) throw new Error('Invalid raw Bitcoin transaction hex')
    const errors: string[] = []
    for (const provider of this.providers) {
      try {
        const base = provider.defaultBase(network).replace(/\/+$/, '')
        const res = await this.fetchWithTimeout()(`${base}/tx`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: txHex,
        })
        const text = (await res.text()).trim()
        if (!res.ok) {
          errors.push(`${provider.id}: ${text.slice(0, 120) || res.status}`)
          continue
        }
        if (!/^[0-9a-fA-F]{64}$/.test(text)) {
          errors.push(`${provider.id}: invalid txid response`)
          continue
        }
        const txid = text.toLowerCase()
        if (opts.expectedTxid && txid !== opts.expectedTxid.toLowerCase()) {
          errors.push(`${provider.id}: returned txid mismatch`)
          continue
        }
        return { txid, source: provider.id }
      } catch (err) {
        errors.push(`${provider.id}: ${(err as Error)?.message ?? String(err)}`)
      }
    }
    throw new Error(`Bitcoin broadcast failed on all providers (${errors.join('; ')})`)
  }
}

/** Default browser client with the configured custom endpoint (?btcApi= / localStorage) if present. */
export function createDefaultChainClient(customBase?: string, opts: ChainRequestOptions = {}): BitcoinChainClient {
  let base = customBase ?? opts.apiBase ?? ''
  if (!base) {
    try {
      base = new URLSearchParams(location.search).get('btcApi') ?? ''
    } catch {
      base = ''
    }
  }
  if (!base) {
    try {
      base = localStorage.getItem('nw.v1.escrow.api') ?? ''
    } catch {
      base = ''
    }
  }
  base = base.trim().replace(/\/+$/, '')
  // A user/operator-configured Esplora endpoint is used exclusively so requests
  // do not leak to public providers as well. Default mode cross-checks both
  // public providers.
  const providers =
    base && base !== ESCROW_DEFAULT_API
      ? [new CustomEsploraProvider(base)]
      : [...DEFAULT_PROVIDERS]
  return new BitcoinChainClient({
    providers,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  })
}

export const chainClient = new BitcoinChainClient({ providers: [...DEFAULT_PROVIDERS] })
