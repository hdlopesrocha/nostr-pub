import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import * as btc from '@scure/btc-signer'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  broadcastEscrowTx,
  coSignAndFinalizeEscrowPsbt,
  computeEscrowAddress,
  createEscrowSpendPsbt,
  deriveEscrowKey,
  deriveIdentityEscrowWallet,
  fetchEscrowUtxos,
  inspectEscrowSpendPsbt,
  isValidBitcoinAddress,
  type EscrowSpendParams,
  type EscrowUtxo,
} from '../../src/lib/escrowBitcoin'
import {
  ESCROW_MARKERS,
  buildEscrowActionTemplate,
  buildEscrowContractTemplate,
  deriveEscrowState,
  escrowContractTermsEqual,
  normalizeEscrowActionPayload,
  normalizeEscrowContractPayload,
  normalizeEscrowRequestPayload,
  parseEscrowActionEvent,
  parseEscrowContractEvent,
  serializeEscrowRequest,
  type EscrowActionRecordLike,
  type EscrowActionType,
  type EscrowContractPayload,
} from '../../src/lib/escrowProtocol'
import { parseDmContent } from '../../src/lib/messengerProtocol'
import { ProtocolError } from '../../src/lib/protocol'
import { b64ToBytes } from '../../src/lib/crypto'

const buyerNostrSk = generateSecretKey()
const sellerNostrSk = generateSecretKey()
const buyerNostrPk = getPublicKey(buyerNostrSk)
const sellerNostrPk = getPublicKey(sellerNostrSk)

function privKeyByte(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill)
}
function pubHex(priv: Uint8Array): string {
  return bytesToHex(secp256k1.getPublicKey(priv, true))
}
function addrFor(pub: Uint8Array): string {
  return btc.p2wpkh(pub, btc.NETWORK).address!
}

describe('self-custodial escrow Bitcoin primitives', () => {
  it('derives deterministic per-order escrow keys and identity wallets', () => {
    const secret = bytesToHex(buyerNostrSk)
    const k1 = deriveEscrowKey(secret, 'ord-1')
    const k2 = deriveEscrowKey(secret, 'ord-1')
    const k3 = deriveEscrowKey(secret, 'ord-2')
    expect(k1.publicKey).toBe(k2.publicKey)
    expect(k1.publicKey).toMatch(/^0[23][0-9a-f]{64}$/)
    expect(k1.publicKey).not.toBe(k3.publicKey)
    expect(deriveEscrowKey(bytesToHex(sellerNostrSk), 'ord-1').publicKey).not.toBe(k1.publicKey)
    expect(() => deriveEscrowKey('bad', 'ord-1')).toThrow()

    const w1 = deriveIdentityEscrowWallet(secret, buyerNostrPk)
    const w2 = deriveIdentityEscrowWallet(secret, buyerNostrPk)
    expect(w1).toEqual(w2)
    expect(isValidBitcoinAddress(w1.address, 'mainnet')).toBe(true)
    expect(w1.address.startsWith('bc1q')).toBe(true)
    expect(isValidBitcoinAddress(w1.address, 'testnet')).toBe(false)
    const testnetWallet = deriveIdentityEscrowWallet(secret, buyerNostrPk, 'testnet')
    expect(testnetWallet.address.startsWith('tb1q')).toBe(true)
    expect(isValidBitcoinAddress(testnetWallet.address, 'testnet')).toBe(true)
  })

  it('builds a deterministic 2-of-2 P2WSH multisig escrow address', () => {
    const buyerPub = pubHex(privKeyByte(1))
    const sellerPub = pubHex(privKeyByte(2))
    const info = computeEscrowAddress(buyerPub, sellerPub, 'mainnet')
    expect(info.escrowAddress).toMatch(/^bc1q/)
    expect(info.witnessScript).toMatch(/^5221[0-9a-f]{66}21[0-9a-f]{66}52ae$/)
    expect(info.outputScript).toMatch(/^0020[0-9a-f]{64}$/)
    expect(computeEscrowAddress(buyerPub, sellerPub, 'mainnet')).toEqual(info)
    expect(computeEscrowAddress(sellerPub, buyerPub, 'mainnet').escrowAddress).not.toBe(info.escrowAddress)
    expect(() => computeEscrowAddress('bad', sellerPub, 'mainnet')).toThrow()
    expect(computeEscrowAddress(buyerPub, sellerPub, 'testnet').escrowAddress.startsWith('tb1q')).toBe(true)
  })

  it('creates, inspects, co-signs and finalizes a release PSBT; rejects tampering', () => {
    const buyerPriv = privKeyByte(1)
    const sellerPriv = privKeyByte(2)
    const payoutPriv = privKeyByte(3)
    const buyerPub = pubHex(buyerPriv)
    const sellerPub = pubHex(sellerPriv)
    const payoutAddress = addrFor(secp256k1.getPublicKey(payoutPriv, true))
    const escrow = computeEscrowAddress(buyerPub, sellerPub, 'mainnet')
    expect(escrow.escrowAddress).toBeTruthy()
    const utxo: EscrowUtxo = { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 }
    const params: EscrowSpendParams = {
      buyerBtcPubkey: buyerPub,
      sellerBtcPubkey: sellerPub,
      escrowUtxo: utxo,
      destinationAddress: payoutAddress,
      feeSats: 1000,
      network: 'mainnet',
    }
    const psbt = createEscrowSpendPsbt(params, buyerPriv)
    const inspection = inspectEscrowSpendPsbt(psbt, params)
    expect(inspection).toMatchObject({
      inputTxid: utxo.txid,
      inputVout: 0,
      inputValueSats: 100_000,
      outputAddress: payoutAddress,
      outputValueSats: 99_000,
      feeSats: 1000,
      outputCount: 1,
    })
    // Tampered output address/fee/destination is rejected.
    expect(() => inspectEscrowSpendPsbt(psbt, { ...params, destinationAddress: addrFor(secp256k1.getPublicKey(privKeyByte(5), true)) })).toThrow(
      'wrong destination',
    )
    expect(() => inspectEscrowSpendPsbt(psbt, { ...params, feeSats: 2000 })).toThrow('output amount')
    expect(() => inspectEscrowSpendPsbt(psbt, { ...params, escrowUtxo: { ...utxo, valueSats: 120_000 } })).toThrow('input amount')
    expect(() => inspectEscrowSpendPsbt(psbt, { ...params, escrowUtxo: { ...utxo, txid: '22'.repeat(32) } })).toThrow('wrong UTXO txid')
    // A key not in the multisig cannot sign.
    expect(() => coSignAndFinalizeEscrowPsbt(psbt, privKeyByte(9))).toThrow('does not match')
    // Seller co-signs, finalizes, extracts raw tx.
    const finalized = coSignAndFinalizeEscrowPsbt(psbt, sellerPriv)
    expect(finalized.txid).toMatch(/^[0-9a-f]{64}$/)
    expect(finalized.txHex).toMatch(/^[0-9a-f]+$/)
    const psbtTx = btc.Transaction.fromPSBT(b64ToBytes(finalized.psbt))
    expect(psbtTx.id).toBe(finalized.txid)
    expect(psbtTx.extract().length).toBeGreaterThan(100)
    // Build refund PSBT (buyer receives, destination is buyer's refund address).
    const refundAddress = addrFor(secp256k1.getPublicKey(privKeyByte(4), true))
    const refundParams = { ...params, destinationAddress: refundAddress }
    const refundPsbt = createEscrowSpendPsbt(refundParams, sellerPriv)
    expect(inspectEscrowSpendPsbt(refundPsbt, refundParams).outputValueSats).toBe(99_000)
    const refundFinal = coSignAndFinalizeEscrowPsbt(refundPsbt, buyerPriv)
    expect(refundFinal.txid).not.toBe(finalized.txid)
    // Dust amount after fee is rejected.
    expect(() => createEscrowSpendPsbt({ ...params, escrowUtxo: { ...utxo, valueSats: 1500 } }, buyerPriv)).toThrow('dust')
  })

  it('reads UTXOs and broadcasts through an Esplora-compatible API', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.endsWith('/address/bc1qtest/utxo')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { txid: 'aa'.repeat(32), vout: 1, value: 123_456, status: { confirmed: true } },
            { txid: 'bad', vout: 0, value: 10 },
            { txid: 'bb'.repeat(32), vout: 0, value: 'nope' },
          ],
        } as unknown as Response
      }
      if (url.endsWith('/tx')) {
        return { ok: true, status: 200, text: async () => 'cc'.repeat(32) } as unknown as Response
      }
      return { ok: false, status: 500, json: async () => ({}), text: async () => 'boom' } as unknown as Response
    }) as typeof fetch

    const utxos = await fetchEscrowUtxos('bc1qtest', { apiBase: 'http://mock.btc/api/', fetchImpl })
    expect(utxos).toEqual([{ txid: 'aa'.repeat(32), vout: 1, valueSats: 123_456 }])
    expect(calls[0].url).toBe('http://mock.btc/api/address/bc1qtest/utxo')

    const rawHex = `02${'00'.repeat(20)}`
    const txid = await broadcastEscrowTx(rawHex, { apiBase: 'http://mock.btc/api', fetchImpl })
    expect(txid).toBe('cc'.repeat(32))
    expect(calls[1].url).toBe('http://mock.btc/api/tx')
    expect(calls[1].init?.method).toBe('POST')
    expect(calls[1].init?.body).toBe(rawHex)
    await expect(broadcastEscrowTx('bad', { apiBase: 'http://mock.btc/api', fetchImpl })).rejects.toThrow('Invalid raw')
  })
})

describe('self-escrow Nostr protocol', () => {
  const buyerBtcPriv = privKeyByte(1)
  const sellerBtcPriv = privKeyByte(2)
  const buyerBtcPubkey = pubHex(buyerBtcPriv)
  const sellerBtcPubkey = pubHex(sellerBtcPriv)
  const buyerRefundAddress = addrFor(secp256k1.getPublicKey(privKeyByte(12), true))
  const sellerPayoutAddress = addrFor(secp256k1.getPublicKey(privKeyByte(13), true))
  const escrow = computeEscrowAddress(buyerBtcPubkey, sellerBtcPubkey, 'mainnet')

  function makeContract(overrides: Partial<EscrowContractPayload> = {}): EscrowContractPayload {
    return normalizeEscrowContractPayload({
      v: 1,
      type: 'escrow-contract',
      contractId: 'ord-escrow1',
      orderId: 'ord-escrow1',
      storeId: 'store-alice',
      storePubkey: sellerNostrPk,
      storeName: 'Alice Gadgets',
      productId: 'prd-1',
      productName: 'USB-C hub',
      buyerPubkey: buyerNostrPk,
      sellerPubkey: sellerNostrPk,
      buyerBtcPubkey,
      sellerBtcPubkey,
      buyerRefundAddress,
      sellerPayoutAddress,
      escrowAddress: escrow.escrowAddress,
      witnessScript: escrow.witnessScript,
      network: 'mainnet',
      amountFiat: 100,
      currency: 'USD',
      amountSats: 100_000,
      feeSats: 1000,
      createdAt: 1_766_000_000_000,
      ...overrides,
    })
  }

  function makeAction(
    action: EscrowActionType,
    actorPubkey: string,
    data: Record<string, unknown> = {},
    createdAt = 1_766_000_001_000,
  ): EscrowActionRecordLike {
    const payload = normalizeEscrowActionPayload({
      v: 1,
      type: 'escrow-action',
      orderId: 'ord-escrow1',
      contractId: 'ord-escrow1',
      action,
      actorPubkey,
      data,
      createdAt,
    })
    const id = (
      actorPubkey.slice(2, 56) +
      action.length.toString(16).padStart(2, '0') +
      (createdAt % 0xffffffff).toString(16).padStart(8, '0')
    ).slice(0, 64)
    return { id, actorPubkey, payload, eventCreatedAt: createdAt / 1000 }
  }

  it('validates and builds the escrow request DM payload', () => {
    const request = normalizeEscrowRequestPayload({
      v: 1,
      type: 'escrow-request',
      orderId: 'ord-escrow1',
      storeId: 'store-alice',
      storePubkey: sellerNostrPk,
      storeName: 'Alice Gadgets',
      productId: 'prd-1',
      productName: 'USB-C hub',
      buyerPubkey: buyerNostrPk,
      buyerBtcPubkey,
      buyerRefundAddress,
      network: 'mainnet',
      amountFiat: 100,
      currency: 'USD',
      amountSats: 100_000,
      feeSats: 1000,
      createdAt: 1_766_000_000_000,
    })
    expect(request.amountSats).toBe(100_000)
    const roundTrip = parseDmContent(serializeEscrowRequest(request))
    expect(roundTrip).toEqual({ kind: 'escrow-request', request })
    expect(() => normalizeEscrowRequestPayload({ ...request, network: 'regtest' })).toThrow(ProtocolError)
    expect(() => normalizeEscrowRequestPayload({ ...request, buyerBtcPubkey: 'bad' })).toThrow(ProtocolError)
    expect(() => normalizeEscrowRequestPayload({ ...request, buyerRefundAddress: 'not-an-address' })).toThrow(ProtocolError)
    expect(() => normalizeEscrowRequestPayload({ ...request, feeSats: 100_000 })).toThrow(ProtocolError)
  })

  it('builds and parses co-signed escrow contract events', () => {
    const contract = makeContract()
    const template = buildEscrowContractTemplate(contract, { hashtag: 'nostr-webrtc', createdAt: 1_766_000_000 })
    expect(template.kind).toBe(30073)
    expect(template.tags).toContainEqual(['d', 'ord-escrow1'])
    expect(template.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(template.tags).toContainEqual(['t', ESCROW_MARKERS.CONTRACT])
    expect(template.tags).toContainEqual(['a', `30072:${buyerNostrPk}:ord-escrow1`])
    expect(JSON.parse(template.content)).toEqual(contract)

    const cloneTemplate = () => ({ ...template, tags: template.tags.map((t) => [...t]) })
    const buyerEvent = finalizeEvent(cloneTemplate(), buyerNostrSk)
    const sellerEvent = finalizeEvent(cloneTemplate(), sellerNostrSk)
    expect(parseEscrowContractEvent(buyerEvent)).toEqual({ payload: contract, role: 'buyer' })
    expect(parseEscrowContractEvent(sellerEvent)).toEqual({ payload: contract, role: 'seller' })
    expect(escrowContractTermsEqual(parseEscrowContractEvent(buyerEvent).payload, parseEscrowContractEvent(sellerEvent).payload)).toBe(true)

    // Invalid signer / tampered terms / mismatched d tag are rejected.
    const strangerSk = generateSecretKey()
    const stranger = finalizeEvent({ ...template, tags: template.tags.map((t) => [...t]) }, strangerSk)
    expect(() => parseEscrowContractEvent(stranger)).toThrow('neither buyer nor seller')
    expect(() => parseEscrowContractEvent({ ...buyerEvent, tags: buyerEvent.tags.map((t) => (t[0] === 'd' ? ['d', 'other'] : t)) })).toThrow('d tag')
    expect(() => normalizeEscrowContractPayload({ ...contract, escrowAddress: addrFor(secp256k1.getPublicKey(privKeyByte(14), true)) })).toThrow('Escrow address')
    expect(() => normalizeEscrowContractPayload({ ...contract, witnessScript: '00'.repeat(71) })).toThrow('witness script')
    expect(() => normalizeEscrowContractPayload({ ...contract, sellerPayoutAddress: buyerRefundAddress + 'x' })).toThrow(ProtocolError)
    expect(() => normalizeEscrowContractPayload({ ...contract, buyerPubkey: sellerPubkeyAsString() })).toThrow(ProtocolError)
    function sellerPubkeyAsString() {
      return sellerNostrPk
    }
  })

  it('builds and validates escrow actions and rejects wrong actors/data', () => {
    const contract = makeContract()
    const funded = buildEscrowActionTemplate(
      normalizeEscrowActionPayload({
        v: 1,
        type: 'escrow-action',
        orderId: contract.orderId,
        contractId: contract.orderId,
        action: 'funded',
        actorPubkey: buyerNostrPk,
        data: { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 },
        createdAt: 1_766_000_001_000,
      }),
      { hashtag: 'nostr-webrtc', buyerPubkey: buyerNostrPk, sellerPubkey: sellerNostrPk, createdAt: 1_766_000_001 },
    )
    expect(funded.kind).toBe(1074)
    expect(funded.tags).toContainEqual(['t', ESCROW_MARKERS.ACTION])
    expect(funded.tags).toContainEqual(['order', contract.orderId])
    const cloneActionTemplate = () => ({ ...funded, tags: funded.tags.map((t) => [...t]) })
    const event = finalizeEvent(cloneActionTemplate(), buyerNostrSk)
    expect(parseEscrowActionEvent(event).action).toBe('funded')
    // Actor mismatch with event signer.
    const forged = finalizeEvent(cloneActionTemplate(), sellerNostrSk)
    expect(() => parseEscrowActionEvent(forged)).toThrow('does not match event signer')
    // Invalid action data shapes.
    expect(() => normalizeEscrowActionPayload({ v: 1, type: 'escrow-action', orderId: contract.orderId, contractId: contract.orderId, action: 'funded', actorPubkey: buyerNostrPk, data: {}, createdAt: 1 })).toThrow('txid')
    expect(() => normalizeEscrowActionPayload({ v: 1, type: 'escrow-action', orderId: contract.orderId, contractId: contract.orderId, action: 'release-psbt', actorPubkey: buyerNostrPk, data: { psbt: 'not base64!' }, createdAt: 1 })).toThrow('psbt')
    expect(() => normalizeEscrowActionPayload({ v: 1, type: 'escrow-action', orderId: contract.orderId, contractId: contract.orderId, action: 'released', actorPubkey: sellerNostrPk, data: {}, createdAt: 1 })).toThrow('txid')
    expect(() => normalizeEscrowActionPayload({ v: 1, type: 'escrow-action', orderId: contract.orderId, contractId: contract.orderId, action: 'nope', actorPubkey: buyerNostrPk, data: {}, createdAt: 1 })).toThrow('Invalid escrow action type')
  })

  it('folds valid actions into deterministic accepted → funded → delivered → releasing → released state', () => {
    const contract = makeContract()
    const psbt = 'cHNidP8' + 'A'.repeat(40)
    const ops = { buyerSigned: true, sellerSigned: true, matched: true }
    // Not matched yet.
    expect(deriveEscrowState(contract, { buyerSigned: false, sellerSigned: true, matched: false }, []).status).toBe('proposed')
    expect(deriveEscrowState(contract, ops, []).status).toBe('accepted')

    const t = 1_766_000_001_000
    const buyerFunded = makeAction('funded', buyerNostrPk, { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 }, t + 1)
    const sellerFunded = makeAction('funded', sellerNostrPk, { txid: '22'.repeat(32), vout: 0, valueSats: 100_000 }, t + 2)
    let state = deriveEscrowState(contract, ops, [sellerFunded, buyerFunded])
    expect(state.status).toBe('funded')
    expect(state.funding?.id).toBe(buyerFunded.id) // seller-funded ignored

    const buyerDelivered = makeAction('delivered', buyerNostrPk, {}, t + 3)
    const sellerDelivered = makeAction('delivered', sellerNostrPk, {}, t + 4)
    state = deriveEscrowState(contract, ops, [sellerFunded, buyerFunded, buyerDelivered, sellerDelivered])
    expect(state.status).toBe('delivered')
    expect(state.delivery?.id).toBe(sellerDelivered.id)

    const buyerRelease = makeAction('release-psbt', buyerNostrPk, { psbt, feeSats: 1000 }, t + 5)
    const sellerRelease = makeAction('release-psbt', sellerNostrPk, { psbt, feeSats: 1000 }, t + 6)
    state = deriveEscrowState(contract, ops, [buyerFunded, sellerDelivered, sellerRelease, buyerRelease])
    expect(state.status).toBe('releasing')
    expect(state.releasePsbt?.id).toBe(buyerRelease.id)

    const badReleased = makeAction('released', buyerNostrPk, { txid: '33'.repeat(32), txHex: `02${'00'.repeat(20)}`, psbtEventId: buyerRelease.id }, t + 7)
    const wrongPsbtReleased = makeAction('released', sellerNostrPk, { txid: '33'.repeat(32), txHex: `02${'00'.repeat(20)}`, psbtEventId: 'f'.repeat(64) }, t + 8)
    const wrongActorReleased = makeAction('released', sellerNostrPk, { txid: '33'.repeat(32), txHex: `02${'00'.repeat(20)}`, psbtEventId: buyerRelease.id }, t + 9)
    // Make wrongActorReleased actually signed by the buyer / wrong role: buyer cannot broadcast release.
    const buyerReleased = { ...wrongActorReleased, actorPubkey: buyerNostrPk, payload: { ...wrongActorReleased.payload, actorPubkey: buyerNostrPk } }
    state = deriveEscrowState(contract, ops, [buyerFunded, sellerDelivered, buyerRelease, badReleased, wrongPsbtReleased, buyerReleased])
    expect(state.status).toBe('releasing')
    expect(state.released).toBe(false)
    state = deriveEscrowState(contract, ops, [buyerFunded, sellerDelivered, buyerRelease, badReleased, wrongPsbtReleased, buyerReleased, wrongActorReleased])
    expect(state.status).toBe('released')
    expect(state.released).toBe(true)
    expect(state.releasedAction?.id).toBe(wrongActorReleased.id)
  })

  it('handles refunds, cancellation, disputes and ignores invalid/terminal transitions', () => {
    const contract = makeContract()
    const psbt = 'cHNidP8' + 'B'.repeat(40)
    const ops = { buyerSigned: true, sellerSigned: true, matched: true }
    const t = 1_766_000_001_000
    const funded = makeAction('funded', buyerNostrPk, { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 }, t + 1)

    // Cancel allowed only before funding.
    const cancelBefore = makeAction('cancelled', sellerNostrPk, {}, t + 2)
    expect(deriveEscrowState(contract, ops, [cancelBefore]).status).toBe('cancelled')
    expect(deriveEscrowState(contract, ops, [funded, cancelBefore]).status).toBe('funded')
    // Cancel after funding ignored and funding still blocks accepted cancel.
    const cancelAfter = makeAction('cancelled', buyerNostrPk, {}, t + 3)
    expect(deriveEscrowState(contract, ops, [funded, cancelAfter]).status).toBe('funded')

    // Refund flow: seller signs refund PSBT -> buyer co-signs/broadcasts refunded.
    const refundPsbt = makeAction('refund-psbt', sellerNostrPk, { psbt, feeSats: 1000 }, t + 4)
    let state = deriveEscrowState(contract, ops, [funded, refundPsbt])
    expect(state.status).toBe('refund_pending')
    const sameActorRefunded = makeAction('refunded', sellerNostrPk, { txid: '44'.repeat(32), txHex: `02${'00'.repeat(20)}`, psbtEventId: refundPsbt.id }, t + 5)
    state = deriveEscrowState(contract, ops, [funded, refundPsbt, sameActorRefunded])
    expect(state.status).toBe('refund_pending')
    const buyerRefunded = makeAction('refunded', buyerNostrPk, { txid: '55'.repeat(32), txHex: `02${'00'.repeat(20)}`, psbtEventId: refundPsbt.id }, t + 6)
    state = deriveEscrowState(contract, ops, [funded, refundPsbt, sameActorRefunded, buyerRefunded])
    expect(state.status).toBe('refunded')
    expect(state.refundedAction?.id).toBe(buyerRefunded.id)

    // Dispute can be flagged after funding, and release/refund flows remain possible.
    const disputed = makeAction('disputed', buyerNostrPk, { reason: 'Not delivered' }, t + 7)
    state = deriveEscrowState(contract, ops, [funded, disputed])
    expect(state.status).toBe('disputed')
    expect(state.disputed).toBe(true)
    expect(state.disputedAction?.payload.data.reason).toBe('Not delivered')
    // Non-participant actions are ignored entirely.
    const stranger = generateSecretKey()
    const strangerAction = makeAction('delivered', getPublicKey(stranger), {}, t + 8)
    state = deriveEscrowState(contract, ops, [funded, strangerAction])
    expect(state.status).toBe('funded')
    expect(state.validActions).toHaveLength(1)
  })
})
