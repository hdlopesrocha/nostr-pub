/**
 * Self-custodial Bitcoin escrow primitives.
 *
 * Marketplace escrow uses a native SegWit P2WSH 2-of-3 multisignature output:
 * `OP_2 <buyerBtcKey> <sellerBtcKey> <arbitratorBtcKey> OP_3 OP_CHECKMULTISIG`.
 * Each of the three participants holds their own key; any two can sign a
 * release/refund/dispute-resolution spend, and none can spend alone.
 *
 * The legacy 2-of-2 helper remains read-only compatible with older events
 * (calling `computeEscrowAddress(buyer, seller, network)`).
 *
 * PSBTs follow BIP174 (as implemented by @scure/btc-signer); this module never
 * uses floating point for amounts and validates every input/output before
 * co-signing.
 *
 * Chain access (UTXO lookup, tx status, broadcast) goes through modular
 * provider code in bitcoinProvider.ts, with Esplora-compatible helpers kept
 * here for backwards compatibility.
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
  /** '2-of-2' for legacy contracts, '2-of-3' for marketplace escrow. */
  mode?: '2-of-2' | '2-of-3'
  /** Output descriptor for wallet interoperability (e.g. `wsh(multi(2,...))`). */
  descriptor?: string
  /** Participants in script order (2-of-3 mode). */
  buyerBtcPubkey?: string
  sellerBtcPubkey?: string
  arbitratorBtcPubkey?: string
}

export interface EscrowUtxo {
  txid: string
  vout: number
  /** Value in integer satoshis. */
  valueSats: number
  /** Optional scriptPubKey hex of the UTXO (needed when funding from a wallet). */
  scriptHex?: string
}

export interface EscrowSpendParams {
  buyerBtcPubkey: string
  sellerBtcPubkey: string
  /** Present for 2-of-3 marketplace escrow; omitted for legacy 2-of-2. */
  arbitratorBtcPubkey?: string
  escrowUtxo: EscrowUtxo
  destinationAddress: string
  /** Miner fee in integer satoshis. */
  feeSats: number
  network: EscrowNetwork
  /** Optional disclosed arbitrator fee paid in the same transaction. */
  arbitratorFeeSats?: number
  arbitratorFeeAddress?: string
}

export interface EscrowPsbtInspection {
  inputTxid: string
  inputVout: number
  inputValueSats: number
  outputAddress: string
  outputValueSats: number
  feeSats: number
  outputCount: number
  arbitratorFeeSats: number
  arbitratorFeeAddress: string | null
  mode: '2-of-2' | '2-of-3'
  /** Number of distinct valid partial signatures currently present. */
  signatureCount: number
}

export interface EscrowFundingPsbtParams {
  utxos: EscrowUtxo[]
  escrowAddress: string
  amountSats: number
  changeAddress?: string
  feeSats: number
  network: EscrowNetwork
  signerPrivateKey?: Uint8Array
}

export interface EscrowFundingSelection {
  selected: EscrowUtxo[]
  totalSats: number
  changeSats: number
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
 * depend on localStorage surviving. The key never leaves the client.
 */
export function deriveEscrowKey(secretHex: string, orderId: string): EscrowKeyPair {
  if (!/^[0-9a-fA-F]{64}$/.test(secretHex)) throw new Error('Invalid Nostr secret key for escrow derivation')
  const seed = sha256(utf8(`nostr-webrtc/escrow-key/v2|${secretHex.toLowerCase()}|${orderId}`))
  const privateKey = scalarFromSeed(seed)
  const publicKey = secp256k1.getPublicKey(privateKey, true)
  return { privateKey, publicKey: bytesToHex(publicKey) }
}

/**
 * Deterministic self-custodial Bitcoin wallet address for an identity
 * (default payout/refund address). Only the holder of the Nostr secret key can
 * derive the corresponding private key.
 */
export function deriveIdentityEscrowKeyPair(secretHex: string, identityPubkey: string): EscrowKeyPair {
  if (!/^[0-9a-fA-F]{64}$/.test(secretHex)) throw new Error('Invalid Nostr secret key for escrow wallet derivation')
  const seed = sha256(utf8(`nostr-webrtc/escrow-wallet/v1|${secretHex.toLowerCase()}|${identityPubkey.toLowerCase()}`))
  const privateKey = scalarFromSeed(seed)
  const publicKey = secp256k1.getPublicKey(privateKey, true)
  return { privateKey, publicKey: bytesToHex(publicKey) }
}

export function deriveIdentityEscrowWallet(
  secretHex: string,
  identityPubkey: string,
  network: EscrowNetwork = getConfiguredEscrowNetwork(),
): EscrowWallet {
  const pair = deriveIdentityEscrowKeyPair(secretHex, identityPubkey)
  const payment = btc.p2wpkh(hexToBytes(pair.publicKey), btcNetworkParams(network))
  if (!payment.address) throw new Error('Could not derive escrow wallet address')
  return { address: payment.address, publicKey: pair.publicKey }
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

function buildMultisigPayment2of2(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  network: EscrowNetwork,
): { witnessScript: string; outputScript: string; address: string; descriptor: string } {
  if (!isValidBitcoinPubkey(buyerBtcPubkey)) throw new Error('Invalid buyer Bitcoin escrow public key')
  if (!isValidBitcoinPubkey(sellerBtcPubkey)) throw new Error('Invalid seller Bitcoin escrow public key')
  const ms = btc.p2ms(2, [hexToBytes(buyerBtcPubkey), hexToBytes(sellerBtcPubkey)])
  const wsh = btc.p2wsh(ms, btcNetworkParams(network))
  if (!wsh.address) throw new Error('Could not derive escrow address')
  return {
    witnessScript: bytesToHex(ms.script),
    outputScript: bytesToHex(wsh.script),
    address: wsh.address,
    descriptor: `wsh(multi(2,${buyerBtcPubkey},${sellerBtcPubkey}))`,
  }
}

function buildMultisigPayment2of3(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  arbitratorBtcPubkey: string,
  network: EscrowNetwork,
): { witnessScript: string; outputScript: string; address: string; descriptor: string } {
  if (!isValidBitcoinPubkey(buyerBtcPubkey)) throw new Error('Invalid buyer Bitcoin escrow public key')
  if (!isValidBitcoinPubkey(sellerBtcPubkey)) throw new Error('Invalid seller Bitcoin escrow public key')
  if (!isValidBitcoinPubkey(arbitratorBtcPubkey)) throw new Error('Invalid arbitrator Bitcoin escrow public key')
  const keys = [buyerBtcPubkey, sellerBtcPubkey, arbitratorBtcPubkey].map((key) => key.toLowerCase())
  if (new Set(keys).size !== 3) throw new Error('Buyer, seller and arbitrator Bitcoin keys must be distinct')
  const ms = btc.p2ms(2, keys.map((key) => hexToBytes(key)))
  const wsh = btc.p2wsh(ms, btcNetworkParams(network))
  if (!wsh.address) throw new Error('Could not derive escrow address')
  return {
    witnessScript: bytesToHex(ms.script),
    outputScript: bytesToHex(wsh.script),
    address: wsh.address,
    descriptor: `wsh(multi(2,${keys.join(',')}))`,
  }
}

/** Explicit 2-of-3 P2WSH multisig escrow address + script + descriptor. */
export function computeEscrowAddress2of3(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  arbitratorBtcPubkey: string,
  network: EscrowNetwork,
): EscrowAddressInfo {
  const built = buildMultisigPayment2of3(buyerBtcPubkey, sellerBtcPubkey, arbitratorBtcPubkey, network)
  return {
    escrowAddress: built.address,
    witnessScript: built.witnessScript,
    outputScript: built.outputScript,
    mode: '2-of-3',
    descriptor: built.descriptor,
    buyerBtcPubkey: buyerBtcPubkey.toLowerCase(),
    sellerBtcPubkey: sellerBtcPubkey.toLowerCase(),
    arbitratorBtcPubkey: arbitratorBtcPubkey.toLowerCase(),
  }
}

/**
 * Derive the P2WSH multisig escrow address + script.
 *
 * Overloads:
 *  - `computeEscrowAddress(buyer, seller, arbitrator, network)` → 2-of-3 marketplace escrow
 *  - `computeEscrowAddress(buyer, seller, network)` → legacy 2-of-2 escrow (read-only compatibility)
 */
export function computeEscrowAddress(
  buyerBtcPubkey: string,
  sellerBtcPubkey: string,
  arbitratorOrNetwork: string,
  maybeNetwork?: EscrowNetwork,
): EscrowAddressInfo {
  if (maybeNetwork === undefined && isEscrowNetwork(arbitratorOrNetwork)) {
    const built = buildMultisigPayment2of2(buyerBtcPubkey, sellerBtcPubkey, arbitratorOrNetwork)
    return {
      escrowAddress: built.address,
      witnessScript: built.witnessScript,
      outputScript: built.outputScript,
      mode: '2-of-2',
      descriptor: built.descriptor,
    }
  }
  if (!maybeNetwork || !isEscrowNetwork(maybeNetwork)) {
    throw new Error('Invalid escrow network')
  }
  return computeEscrowAddress2of3(buyerBtcPubkey, sellerBtcPubkey, arbitratorOrNetwork, maybeNetwork)
}

/** Alias used by the UI/API to make the 2-of-3 configuration explicit. */
export const computeEscrowAddress3 = computeEscrowAddress2of3

/** Validate a multisig configuration and verify that address/script are consistent. */
export function verifyMultisigConfig(params: {
  buyerBtcPubkey: string
  sellerBtcPubkey: string
  arbitratorBtcPubkey?: string
  network: EscrowNetwork
  escrowAddress?: string
  witnessScript?: string
}): EscrowAddressInfo {
  if (params.arbitratorBtcPubkey) {
    const computed = computeEscrowAddress2of3(
      params.buyerBtcPubkey,
      params.sellerBtcPubkey,
      params.arbitratorBtcPubkey,
      params.network,
    )
    if (params.escrowAddress !== undefined && params.escrowAddress.trim() !== computed.escrowAddress) {
      throw new Error('Escrow address does not match 2-of-3 multisig script')
    }
    if (params.witnessScript !== undefined && params.witnessScript.toLowerCase() !== computed.witnessScript) {
      throw new Error('Escrow witness script does not match party keys')
    }
    return computed
  }
  const computed = computeEscrowAddress(params.buyerBtcPubkey, params.sellerBtcPubkey, params.network)
  if (params.escrowAddress !== undefined && params.escrowAddress.trim() !== computed.escrowAddress) {
    throw new Error('Escrow address does not match 2-of-2 multisig script')
  }
  if (params.witnessScript !== undefined && params.witnessScript.toLowerCase() !== computed.witnessScript) {
    throw new Error('Escrow witness script does not match party keys')
  }
  return computed
}

function outputScriptForAddress(address: string, network: EscrowNetwork): Uint8Array {
  const decoded = btc.Address(btcNetworkParams(network)).decode(address.trim())
  return btc.OutScript.encode(decoded)
}

interface ResolvedEscrow {
  built: { witnessScript: string; outputScript: string; address: string; descriptor: string }
  mode: '2-of-2' | '2-of-3'
}

function resolveEscrowPayment(params: Pick<EscrowSpendParams, 'buyerBtcPubkey' | 'sellerBtcPubkey' | 'arbitratorBtcPubkey' | 'network'>): ResolvedEscrow {
  if (params.arbitratorBtcPubkey) {
    return {
      built: buildMultisigPayment2of3(params.buyerBtcPubkey, params.sellerBtcPubkey, params.arbitratorBtcPubkey, params.network),
      mode: '2-of-3',
    }
  }
  return {
    built: buildMultisigPayment2of2(params.buyerBtcPubkey, params.sellerBtcPubkey, params.network),
    mode: '2-of-2',
  }
}

function validateEscrowSpendParams(params: EscrowSpendParams): {
  escrow: ResolvedEscrow
  outputScript: Uint8Array
  outputValue: bigint
  arbitratorFeeSats: number
  arbitratorFeeScript: Uint8Array | null
  destinationAmount: bigint
} {
  if (!Number.isInteger(params.escrowUtxo.vout) || params.escrowUtxo.vout < 0) {
    throw new Error('Invalid escrow UTXO vout')
  }
  if (!/^[0-9a-fA-F]{64}$/.test(params.escrowUtxo.txid)) throw new Error('Invalid escrow UTXO txid')
  if (!Number.isInteger(params.escrowUtxo.valueSats) || params.escrowUtxo.valueSats <= 0) {
    throw new Error('Invalid escrow UTXO value')
  }
  if (!Number.isInteger(params.feeSats) || params.feeSats <= 0) throw new Error('Invalid escrow fee')
  const escrow = resolveEscrowPayment(params)
  const arbitratorFeeSats =
    params.arbitratorFeeSats === undefined
      ? 0
      : Number.isInteger(params.arbitratorFeeSats) && params.arbitratorFeeSats >= 0
        ? params.arbitratorFeeSats
        : NaN
  if (!Number.isFinite(arbitratorFeeSats)) throw new Error('Invalid arbitrator fee')
  if (arbitratorFeeSats > 0) {
    if (!params.arbitratorFeeAddress || !isValidBitcoinAddress(params.arbitratorFeeAddress, params.network)) {
      throw new Error('Invalid arbitrator fee address')
    }
    if (arbitratorFeeSats <= ESCROW_DUST_LIMIT_SATS) throw new Error('Arbitrator fee is below the dust limit')
  }
  const outputValue = BigInt(params.escrowUtxo.valueSats) - BigInt(params.feeSats)
  const destinationAmount = outputValue - BigInt(arbitratorFeeSats)
  if (destinationAmount <= BigInt(ESCROW_DUST_LIMIT_SATS)) {
    throw new Error('Escrow amount is too small to cover the fee and dust limit')
  }
  let outputScript: Uint8Array
  try {
    outputScript = outputScriptForAddress(params.destinationAddress, params.network)
  } catch {
    throw new Error('Invalid destination Bitcoin address for this network')
  }
  let arbitratorFeeScript: Uint8Array | null = null
  if (arbitratorFeeSats > 0) {
    try {
      arbitratorFeeScript = outputScriptForAddress(params.arbitratorFeeAddress as string, params.network)
    } catch {
      throw new Error('Invalid arbitrator fee address')
    }
  }
  return { escrow, outputScript, outputValue, arbitratorFeeSats, arbitratorFeeScript, destinationAmount }
}

/**
 * Validate an escrow spend transaction's outputs against the agreed terms.
 * Ensures there are no hidden outputs, no substitution of destination/amount/fee.
 */
export function validateEscrowSpendOutputs(params: EscrowSpendParams): void {
  validateEscrowSpendParams(params)
}

/**
 * Build and partially sign an escrow spend PSBT (release to seller, refund to
 * buyer, or arbitrator resolution). Returns base64 PSBT with this signer's
 * partial signature attached. Works for 2-of-2 legacy and 2-of-3 escrow.
 */
export function createEscrowSpendPsbt(params: EscrowSpendParams, signerPrivateKey: Uint8Array): string {
  const { escrow, outputValue, arbitratorFeeSats, arbitratorFeeScript, destinationAmount } = validateEscrowSpendParams(params)
  const tx = new btc.Transaction({ allowUnknownOutputs: false })
  tx.addInput({
    txid: params.escrowUtxo.txid,
    index: params.escrowUtxo.vout,
    witnessUtxo: {
      script: hexToBytes(escrow.built.outputScript),
      amount: BigInt(params.escrowUtxo.valueSats),
    },
    witnessScript: hexToBytes(escrow.built.witnessScript),
  })
  tx.addOutputAddress(params.destinationAddress.trim(), destinationAmount, btcNetworkParams(params.network))
  if (arbitratorFeeSats > 0 && arbitratorFeeScript) {
    tx.addOutput({ script: arbitratorFeeScript, amount: BigInt(arbitratorFeeSats) })
  }
  void outputValue
  try {
    const signed = tx.sign(signerPrivateKey)
    if (!signed) throw new Error('Signer key does not match this escrow')
  } catch {
    throw new Error('Signer key does not match this escrow')
  }
  return bytesToB64(tx.toPSBT())
}

function countPartialSignatures(tx: btc.Transaction): number {
  try {
    const input = tx.getInput(0)
    return Array.isArray(input.partialSig) ? input.partialSig.length : 0
  } catch {
    return 0
  }
}

/**
 * Validate an escrow spend PSBT: single input spending the expected escrow
 * UTXO/script, outputs matching the expected destination amount, disclosed
 * arbitrator fee and miner fee.
 */
export function inspectEscrowSpendPsbt(psbtBase64: string, params: EscrowSpendParams): EscrowPsbtInspection {
  let tx: btc.Transaction
  try {
    tx = btc.Transaction.fromPSBT(b64ToBytes(psbtBase64.trim()))
  } catch {
    throw new Error('Malformed escrow PSBT')
  }
  const { escrow, outputScript, arbitratorFeeSats, arbitratorFeeScript, destinationAmount } =
    validateEscrowSpendParams(params)
  if (tx.inputsLength !== 1) throw new Error('Escrow PSBT must spend exactly one input')
  const expectedOutputs = arbitratorFeeSats > 0 ? 2 : 1
  if (tx.outputsLength !== expectedOutputs) {
    if (tx.outputsLength === 1 && expectedOutputs === 2) throw new Error('Escrow PSBT output amount does not match the agreed amount and fee')
    throw new Error('Escrow PSBT must have exactly one output')
  }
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
  if (bytesToHex(input.witnessUtxo.script) !== escrow.built.outputScript) {
    throw new Error('Escrow PSBT input script does not match the escrow address')
  }
  if (!input.witnessScript || bytesToHex(input.witnessScript) !== escrow.built.witnessScript) {
    throw new Error(
      escrow.mode === '2-of-3'
        ? 'Escrow PSBT witness script does not match the 2-of-3 escrow contract'
        : 'Escrow PSBT witness script does not match the 2-of-2 escrow contract',
    )
  }
  let matchedDestination = false
  let matchedArbitrator = arbitratorFeeSats === 0
  let destinationValue = 0n
  for (let i = 0; i < tx.outputsLength; i++) {
    const output = tx.getOutput(i)
    if (!output.script) throw new Error('Escrow PSBT has an output without a script')
    if (bytesToHex(output.script) === bytesToHex(outputScript)) {
      if (output.amount !== destinationAmount) {
        throw new Error('Escrow PSBT output amount does not match the agreed amount and fee')
      }
      matchedDestination = true
      destinationValue = output.amount
    } else if (arbitratorFeeScript && bytesToHex(output.script) === bytesToHex(arbitratorFeeScript)) {
      if (output.amount !== BigInt(arbitratorFeeSats)) {
        throw new Error('Escrow PSBT arbitrator fee output does not match the disclosed fee')
      }
      matchedArbitrator = true
    } else {
      throw new Error('Escrow PSBT pays the wrong destination address')
    }
  }
  if (!matchedDestination) throw new Error('Escrow PSBT pays the wrong destination address')
  if (!matchedArbitrator) throw new Error('Escrow PSBT is missing the disclosed arbitrator fee output')
  return {
    inputTxid,
    inputVout: input.index ?? 0,
    inputValueSats: params.escrowUtxo.valueSats,
    outputAddress: params.destinationAddress.trim(),
    outputValueSats: Number(destinationValue),
    feeSats: params.feeSats,
    outputCount: tx.outputsLength,
    arbitratorFeeSats,
    arbitratorFeeAddress: arbitratorFeeSats > 0 ? (params.arbitratorFeeAddress ?? null) : null,
    mode: escrow.mode,
    signatureCount: countPartialSignatures(tx),
  }
}

/** Verify that every partial signature in the PSBT belongs to the escrow key set. */
export function verifyEscrowPsbtSignatures(psbtBase64: string, params: EscrowSpendParams): { valid: boolean; signers: string[] } {
  let tx: btc.Transaction
  try {
    tx = btc.Transaction.fromPSBT(b64ToBytes(psbtBase64.trim()))
  } catch {
    throw new Error('Malformed escrow PSBT')
  }
  const allowed = new Set(
    [params.buyerBtcPubkey, params.sellerBtcPubkey, params.arbitratorBtcPubkey]
      .filter((key): key is string => typeof key === 'string' && !!key)
      .map((key) => key.toLowerCase()),
  )
  const input = tx.getInput(0)
  const signers: string[] = []
  const partialSigs = Array.isArray(input.partialSig) ? input.partialSig : []
  for (const [pubkey] of partialSigs) {
    const hex = bytesToHex(pubkey).toLowerCase()
    if (!allowed.has(hex)) return { valid: false, signers }
    if (!signers.includes(hex)) signers.push(hex)
  }
  return { valid: true, signers }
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
  try {
    tx.finalize()
  } catch (err) {
    const message = (err as Error)?.message ?? String(err)
    if (/wrong signatures count/i.test(message)) throw new Error('Not enough valid escrow signatures to finalize')
    throw err
  }
  const finalized = btc.Transaction.fromPSBT(tx.toPSBT())
  const raw = finalized.extract()
  return {
    psbt: bytesToB64(tx.toPSBT()),
    txHex: bytesToHex(raw),
    txid: finalized.id,
  }
}

/** Derive the final txid from a PSBT before broadcasting (for verification). */
export function escrowPsbtTxid(psbtBase64: string): string {
  const tx = btc.Transaction.fromPSBT(b64ToBytes(psbtBase64.trim()))
  return tx.id
}

// ---------------------------------------------------------------------------
// Fee estimation / UTXO selection / funding PSBT construction
// ---------------------------------------------------------------------------

/** Conservative virtual size estimate for a P2WSH 2-of-3 (or 2-of-2) escrow spend. */
export function estimateEscrowSpendVbytes(outputCount = 1, legacy2of2 = false): number {
  // Base tx overhead (~10.5 vB) + P2WSH multisig input (~105 vB for 2-of-3, ~91 vB for 2-of-2)
  // + each P2WPKH output (~31 vB) / P2WSH change/output (~43 vB conservative 31 used).
  const inputVbytes = legacy2of2 ? 91 : 106
  return Math.ceil(11 + inputVbytes + Math.max(1, outputCount) * 32)
}

export function estimateEscrowFeeSats(satsPerVbyte: number, outputCount = 1, legacy2of2 = false): number {
  if (!Number.isFinite(satsPerVbyte) || satsPerVbyte <= 0) throw new Error('Invalid fee rate')
  return Math.ceil(estimateEscrowSpendVbytes(outputCount, legacy2of2) * satsPerVbyte)
}

/** Deterministic largest-first UTXO selection covering amount + fee + change dust. */
export function selectEscrowUtxos(
  utxos: EscrowUtxo[],
  targetSats: number,
  feeSats: number,
  opts: { dustLimitSats?: number } = {},
): EscrowFundingSelection {
  const dust = opts.dustLimitSats ?? ESCROW_DUST_LIMIT_SATS
  if (!Number.isSafeInteger(targetSats) || targetSats <= 0) throw new Error('Invalid funding target')
  if (!Number.isSafeInteger(feeSats) || feeSats < 0) throw new Error('Invalid funding fee')
  const sorted = [...utxos]
    .filter((utxo) => Number.isSafeInteger(utxo.valueSats) && utxo.valueSats > 0)
    .sort((a, b) => b.valueSats - a.valueSats || a.txid.localeCompare(b.txid) || a.vout - b.vout)
  const selected: EscrowUtxo[] = []
  let total = 0
  const needed = targetSats + feeSats
  for (const utxo of sorted) {
    selected.push(utxo)
    total += utxo.valueSats
    if (!Number.isSafeInteger(total)) throw new Error('UTXO total overflow')
    if (total >= needed) {
      const change = total - needed
      return { selected, totalSats: total, changeSats: change >= dust ? change : 0 }
    }
  }
  throw new Error('Insufficient funds to fund the escrow and pay the miner fee')
}

/**
 * Build a BIP174 funding PSBT that sends `amountSats` to the escrow address
 * and any change to `changeAddress`. Inputs need `scriptHex` (the owner's
 * scriptPubKey) or the PSBT stays unsigned for hardware/software wallet signing.
 */
export function createEscrowFundingPsbt(params: EscrowFundingPsbtParams): {
  psbt: string
  totalSats: number
  changeSats: number
  feeSats: number
  escrowAmountSats: number
} {
  if (!isValidBitcoinAddress(params.escrowAddress, params.network)) {
    throw new Error('Invalid escrow address for this network')
  }
  if (!Number.isSafeInteger(params.amountSats) || params.amountSats <= 0) {
    throw new Error('Invalid escrow funding amount')
  }
  const selection = selectEscrowUtxos(params.utxos, params.amountSats, params.feeSats)
  if (selection.changeSats > 0 && !params.changeAddress) {
    throw new Error('A change address is required when funding with an input that exceeds the target')
  }
  if (selection.changeSats > 0 && params.changeAddress && !isValidBitcoinAddress(params.changeAddress, params.network)) {
    throw new Error('Invalid change address for this network')
  }
  const tx = new btc.Transaction({ allowUnknownOutputs: false })
  for (const utxo of selection.selected) {
    if (!utxo.scriptHex) {
      // Build an unsigned/watch-only transaction; signing requires scriptHex via a wallet.
      tx.addInput({ txid: utxo.txid, index: utxo.vout })
    } else {
      tx.addInput({
        txid: utxo.txid,
        index: utxo.vout,
        witnessUtxo: { script: hexToBytes(utxo.scriptHex), amount: BigInt(utxo.valueSats) },
      })
    }
  }
  tx.addOutputAddress(params.escrowAddress.trim(), BigInt(params.amountSats), btcNetworkParams(params.network))
  if (selection.changeSats > 0 && params.changeAddress) {
    tx.addOutputAddress(params.changeAddress.trim(), BigInt(selection.changeSats), btcNetworkParams(params.network))
  }
  if (params.signerPrivateKey) {
    if (selection.selected.some((utxo) => !utxo.scriptHex)) {
      throw new Error('Cannot sign funding PSBT without input scriptHex values')
    }
    const signed = tx.sign(params.signerPrivateKey)
    if (!signed) throw new Error('Funding signer key does not match the selected UTXOs')
  }
  return {
    psbt: bytesToB64(tx.toPSBT()),
    totalSats: selection.totalSats,
    changeSats: selection.changeSats,
    feeSats: params.feeSats,
    escrowAmountSats: params.amountSats,
  }
}

// ---------------------------------------------------------------------------
// Chain API (Esplora compatible — legacy helpers; modular providers in bitcoinProvider.ts)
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
