/**
 * Self-custodial Bitcoin escrow primitives (2-of-2 P2WSH multisig).
 *
 * Every order's escrow is a native SegWit P2WSH output whose witness script is
 * `OP_2 <buyerBitcoinKey> <sellerBitcoinKey> OP_2 OP_CHECKMULTISIG`. Both parties
 * derive per-order Bitcoin keys deterministically from their Nostr secret key and
 * the order id; neither side can move escrowed BTC alone. Release (to the seller's
 * payout address) and refund (to the buyer's refund address) each require a PSBT
 * signed by both parties and exchanged over encrypted Nostr messages.
 *
 * The browser talks to an Esplora-compatible Bitcoin HTTP API for UTXO lookup and
 * transaction broadcast. The base URL can be overridden per session with the
 * `?btcApi=` query parameter or persisted in localStorage (`nw.v1.escrow.api`).
 */
import * as btc from '@scure/btc-signer'
import { sha256 } from '@noble/hashes/sha2.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'

export type EscrowNetwork = 'mainnet' | 'testnet'
export type BtcNetworkParams = typeof btc.NETWORK

export interface EscrowKeyPair {
  privateKey: Uint8Array
  /** Compressed 33-byte public key (66 hex chars). */
  publicKey: string
}

export interface EscrowWallet {
  address: string
  publicKey: string
}

export interface EscrowAddressInfo {
  escrowAddress: string
  /** Multisig witness script hex (committed by the P2WSH output). */
  witnessScript: string
  /** P2WSH output script hex (`OP_0 <sha256(witnessScript)>`). */
  outputScript: string
}

export interface EscrowUtxo {
  txid: string
  vout: number
  valueSats: number
}

export interface EscrowSpendParams {
  buyerBtcPubkey: string
  sellerBtcPubkey: string
  escrowUtxo: EscrowUtxo
  destinationAddress: string
  feeSats: number
  network: EscrowNetwork
}

export interface EscrowPsbtInspection {
  inputTxid: string
  inputVout: number
  inputValueSats: number
  outputAddress: string
  outputValueSats: number
  feeSats: number
  outputCount: number
}

export const ESCROW_DEFAULT_FEE_SATS = 1000
export const ESCROW_DUST_LIMIT_SATS = 546
export const ESCROW_DEFAULT_API = 'https://mempool.space/api'

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

export function isEscrowNetwork(value: unknown): value is EscrowNetwork {
  return value === 'mainnet' || value === 'testnet'
}

export function btcNetworkParams(network: EscrowNetwork): BtcNetworkParams {
  return network === 'testnet' ? btc.TEST_NETWORK : btc.NETWORK
}

/** Query parameter has priority over localStorage, then default mempool.space. */
export function getEscrowApiBase(): string {
  let raw = ''
  try {
    raw = new URLSearchParams(location.search).get('btcApi') ?? ''
  } catch {
    raw = ''
  }
  if (!raw) {
    try {
      raw = localStorage.getItem('nw.v1.escrow.api') ?? ''
    } catch {
      raw = ''
    }
  }
  const base = (raw || ESCROW_DEFAULT_API).trim().replace(/\/+$/, '')
  return base || ESCROW_DEFAULT_API
}

export function getConfiguredEscrowNetwork(): EscrowNetwork {
  let raw = ''
  try {
    raw = new URLSearchParams(location.search).get('btcNetwork') ?? ''
  } catch {
    raw = ''
  }
  if (!raw) {
    try {
      raw = localStorage.getItem('nw.v1.escrow.network') ?? ''
    } catch {
      raw = ''
    }
  }
  return raw === 'testnet' ? 'testnet' : 'mainnet'
}

const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

function scalarFromSeed(seed: Uint8Array): Uint8Array {
  const x = (BigInt(`0x${bytesToHex(seed)}`) % (SECP256K1_ORDER - 1n)) + 1n
  return hexToBytes(x.toString(16).padStart(64, '0'))
}

/**
 * Deterministically derive this identity's per-order Bitcoin escrow key.
 * Recoverable from the Nostr secret key + order id, so escrow signatures never
 * depend on localStorage surviving.
 */
export function deriveEscrowKey(secretHex: string, orderId: string): EscrowKeyPair {
  if (!/^[0-9a-fA-F]{64}$/.test(secretHex)) throw new Error('Invalid Nostr secret key for escrow derivation')
  const seed = sha256(utf8(`nostr-webrtc/escrow-key/v1|${secretHex.toLowerCase()}|${orderId}`))
  const privateKey = scalarFromSeed(seed)
  const publicKey = secp256k1.getPublicKey(privateKey, true)
  return { privateKey, publicKey: bytesToHex(publicKey) }
}

/** Deterministic self-custodial Bitcoin wallet address for an identity (default payout/refund address). */
export function deriveIdentityEscrowWallet(
  secretHex: string,
  identityPubkey: string,
  network: EscrowNetwork = getConfiguredEscrowNetwork(),
): EscrowWallet {
  if (!/^[0-9a-fA-F]{64}$/.test(secretHex)) throw new Error('Invalid Nostr secret key for escrow wallet derivation')
  const seed = sha256(utf8(`nostr-webrtc/escrow-wallet/v1|${secretHex.toLowerCase()}|${identityPubkey.toLowerCase()}`))
  const privateKey = scalarFromSeed(seed)
  const publicKey = secp256k1.getPublicKey(privateKey, true)
  const payment = btc.p2wpkh(publicKey, btcNetworkParams(network))
  if (!payment.address) throw new Error('Could not derive escrow wallet address')
  return { address: payment.address, publicKey: bytesToHex(publicKey) }
}

export function isValidBitcoinPubkey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^0[23][0-9a-fA-F]{64}$/.test(value)) return false
  try {
    secp256k1.Point.fromHex(value)
    return true
  } catch {
    return false
  }
}

export function isValidBitcoinAddress(address: string, network: EscrowNetwork): boolean {
  if (typeof address !== 'string' || !address.trim()) return false
  try {
    btc.Address(btcNetworkParams(network)).decode(address.trim())
    return true
  } catch {
    return false
  }
}

function buildMultisigPayment(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  network: EscrowNetwork,
): { witnessScript: string; outputScript: string; address: string } {
  if (!isValidBitcoinPubkey(buyerBtcPubkey)) throw new Error('Invalid buyer Bitcoin escrow public key')
  if (!isValidBitcoinPubkey(sellerBtcPubkey)) throw new Error('Invalid seller Bitcoin escrow public key')
  const ms = btc.p2ms(2, [hexToBytes(buyerBtcPubkey), hexToBytes(sellerBtcPubkey)])
  const wsh = btc.p2wsh(ms, btcNetworkParams(network))
  if (!wsh.address) throw new Error('Could not derive escrow address')
  return {
    witnessScript: bytesToHex(ms.script),
    outputScript: bytesToHex(wsh.script),
    address: wsh.address,
  }
}

/** Derive the 2-of-2 P2WSH multisig escrow address + script from both parties' Bitcoin keys. */
export function computeEscrowAddress(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  network: EscrowNetwork,
): EscrowAddressInfo {
  const built = buildMultisigPayment(buyerBtcPubkey, sellerBtcPubkey, network)
  return {
    escrowAddress: built.address,
    witnessScript: built.witnessScript,
    outputScript: built.outputScript,
  }
}

function outputScriptForAddress(address: string, network: EscrowNetwork): Uint8Array {
  const decoded = btc.Address(btcNetworkParams(network)).decode(address.trim())
  return btc.OutScript.encode(decoded)
}

function validateEscrowSpendParams(params: EscrowSpendParams): { outputScript: Uint8Array; escrowAmount: bigint; outputValue: bigint } {
  if (!Number.isInteger(params.escrowUtxo.vout) || params.escrowUtxo.vout < 0) {
    throw new Error('Invalid escrow UTXO vout')
  }
  if (!/^[0-9a-fA-F]{64}$/.test(params.escrowUtxo.txid)) throw new Error('Invalid escrow UTXO txid')
  if (!Number.isInteger(params.escrowUtxo.valueSats) || params.escrowUtxo.valueSats <= 0) {
    throw new Error('Invalid escrow UTXO value')
  }
  if (!Number.isInteger(params.feeSats) || params.feeSats <= 0) throw new Error('Invalid escrow fee')
  const expected = buildMultisigPayment(params.buyerBtcPubkey, params.sellerBtcPubkey, params.network)
  const outputValue = BigInt(params.escrowUtxo.valueSats) - BigInt(params.feeSats)
  if (outputValue <= BigInt(ESCROW_DUST_LIMIT_SATS)) {
    throw new Error('Escrow amount is too small to cover the fee and dust limit')
  }
  let outputScript: Uint8Array
  try {
    outputScript = outputScriptForAddress(params.destinationAddress, params.network)
  } catch {
    throw new Error('Invalid destination Bitcoin address for this network')
  }
  void expected
  return { outputScript, escrowAmount: BigInt(params.escrowUtxo.valueSats), outputValue }
}

/**
 * Build and partially sign a 2-of-2 escrow spend PSBT (release to seller or refund to buyer).
 * Returns the base64 PSBT with this signer's partial signature attached.
 */
export function createEscrowSpendPsbt(params: EscrowSpendParams, signerPrivateKey: Uint8Array): string {
  const built = buildMultisigPayment(params.buyerBtcPubkey, params.sellerBtcPubkey, params.network)
  const { outputValue } = validateEscrowSpendParams(params)
  const tx = new btc.Transaction({ allowUnknownOutputs: false })
  tx.addInput({
    txid: params.escrowUtxo.txid,
    index: params.escrowUtxo.vout,
    witnessUtxo: {
      script: hexToBytes(built.outputScript),
      amount: BigInt(params.escrowUtxo.valueSats),
    },
    witnessScript: hexToBytes(built.witnessScript),
  })
  tx.addOutputAddress(params.destinationAddress.trim(), outputValue, btcNetworkParams(params.network))
  try {
    const signed = tx.sign(signerPrivateKey)
    if (!signed) throw new Error('Signer key does not match this escrow')
  } catch {
    throw new Error('Signer key does not match this escrow')
  }
  return bytesToB64(tx.toPSBT())
}

/**
 * Validate an escrow spend PSBT: single input spending the expected escrow UTXO/script,
 * single output to the expected destination address/amount, and the agreed fee.
 */
export function inspectEscrowSpendPsbt(psbtBase64: string, params: EscrowSpendParams): EscrowPsbtInspection {
  let tx: btc.Transaction
  try {
    tx = btc.Transaction.fromPSBT(b64ToBytes(psbtBase64.trim()))
  } catch {
    throw new Error('Malformed escrow PSBT')
  }
  const built = buildMultisigPayment(params.buyerBtcPubkey, params.sellerBtcPubkey, params.network)
  const { outputScript, outputValue } = validateEscrowSpendParams(params)
  if (tx.inputsLength !== 1) throw new Error('Escrow PSBT must spend exactly one input')
  if (tx.outputsLength !== 1) throw new Error('Escrow PSBT must have exactly one output')
  const input = tx.getInput(0)
  const txidBytes = input.txid
  const inputTxid = txidBytes instanceof Uint8Array ? bytesToHex(txidBytes) : String(txidBytes ?? '')
  if (inputTxid.toLowerCase() !== params.escrowUtxo.txid.toLowerCase()) {
    throw new Error('Escrow PSBT spends the wrong UTXO txid')
  }
  if (input.index !== params.escrowUtxo.vout) throw new Error('Escrow PSBT spends the wrong UTXO output')
  if (!input.witnessUtxo) throw new Error('Escrow PSBT is missing witnessUtxo data')
  if (input.witnessUtxo.amount !== BigInt(params.escrowUtxo.valueSats)) {
    throw new Error('Escrow PSBT input amount does not match the funded escrow UTXO')
  }
  if (bytesToHex(input.witnessUtxo.script) !== built.outputScript) {
    throw new Error('Escrow PSBT input script does not match the escrow address')
  }
  if (!input.witnessScript || bytesToHex(input.witnessScript) !== built.witnessScript) {
    throw new Error('Escrow PSBT witness script does not match the 2-of-2 escrow contract')
  }
  const output = tx.getOutput(0)
  if (output.amount !== outputValue) {
    throw new Error('Escrow PSBT output amount does not match the agreed amount and fee')
  }
  if (!output.script || bytesToHex(output.script) !== bytesToHex(outputScript)) {
    throw new Error('Escrow PSBT pays the wrong destination address')
  }
  return {
    inputTxid,
    inputVout: input.index ?? 0,
    inputValueSats: params.escrowUtxo.valueSats,
    outputAddress: params.destinationAddress.trim(),
    outputValueSats: params.escrowUtxo.valueSats - params.feeSats,
    feeSats: params.feeSats,
    outputCount: tx.outputsLength,
  }
}

/** Add a co-signer's signature, finalize and extract the raw transaction hex + txid. */
export function coSignAndFinalizeEscrowPsbt(
  psbtBase64: string,
  signerPrivateKey: Uint8Array,
): { psbt: string; txHex: string; txid: string } {
  let tx: btc.Transaction
  try {
    tx = btc.Transaction.fromPSBT(b64ToBytes(psbtBase64.trim()))
  } catch {
    throw new Error('Malformed escrow PSBT')
  }
  try {
    const signed = tx.sign(signerPrivateKey)
    if (!signed) throw new Error('Signer key does not match this escrow')
  } catch {
    throw new Error('Signer key does not match this escrow')
  }
  tx.finalize()
  const finalized = btc.Transaction.fromPSBT(tx.toPSBT())
  const raw = finalized.extract()
  return {
    psbt: bytesToB64(tx.toPSBT()),
    txHex: bytesToHex(raw),
    txid: finalized.id,
  }
}

// ---------------------------------------------------------------------------
// Chain API (Esplora compatible)
// ---------------------------------------------------------------------------

export interface ChainRequestOptions {
  apiBase?: string
  fetchImpl?: typeof fetch
}

export async function fetchEscrowUtxos(address: string, opts: ChainRequestOptions = {}): Promise<EscrowUtxo[]> {
  const base = (opts.apiBase ?? getEscrowApiBase()).replace(/\/+$/, '')
  if (!isValidBitcoinAddress(address, getConfiguredEscrowNetwork()) && !/^(bc1|tb1|[13mn2])/.test(address)) {
    throw new Error('Invalid escrow address')
  }
  let res: Response
  try {
    res = await (opts.fetchImpl ?? fetch)(`${base}/address/${encodeURIComponent(address)}/utxo`, {
      headers: { accept: 'application/json' },
    })
  } catch (err) {
    throw new Error(`Bitcoin API unreachable: ${(err as Error)?.message ?? String(err)}`)
  }
  if (!res.ok) throw new Error(`Bitcoin API error (${res.status}) while checking escrow funding`)
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new Error('Bitcoin API returned invalid UTXO JSON')
  }
  if (!Array.isArray(data)) throw new Error('Bitcoin API returned an unexpected UTXO response')
  const out: EscrowUtxo[] = []
  for (const raw of data) {
    const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    if (!rec) continue
    if (typeof rec.txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(rec.txid)) continue
    if (typeof rec.vout !== 'number' || !Number.isInteger(rec.vout) || rec.vout < 0) continue
    if (typeof rec.value !== 'number' || !Number.isFinite(rec.value) || rec.value <= 0) continue
    out.push({ txid: rec.txid.toLowerCase(), vout: rec.vout, valueSats: Math.floor(rec.value) })
  }
  return out
}

export async function broadcastEscrowTx(txHex: string, opts: ChainRequestOptions = {}): Promise<string> {
  if (!/^[0-9a-fA-F]+$/.test(txHex) || txHex.length < 20) throw new Error('Invalid raw Bitcoin transaction hex')
  const base = (opts.apiBase ?? getEscrowApiBase()).replace(/\/+$/, '')
  let res: Response
  try {
    res = await (opts.fetchImpl ?? fetch)(`${base}/tx`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: txHex,
    })
  } catch (err) {
    throw new Error(`Bitcoin API unreachable: ${(err as Error)?.message ?? String(err)}`)
  }
  const text = (await res.text()).trim()
  if (!res.ok) throw new Error(`Bitcoin broadcast failed (${res.status})${text ? `: ${text.slice(0, 160)}` : ''}`)
  if (!/^[0-9a-fA-F]{64}$/.test(text)) throw new Error('Bitcoin API returned an invalid transaction id')
  return text.toLowerCase()
}
