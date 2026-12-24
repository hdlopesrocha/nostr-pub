import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools'
import { ref } from 'vue'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  DONATION_MARKERS,
  buildDonationConfigTemplate,
  buildDonationTemplate,
  formatDonationBtc,
  formatDonationSats,
  normalizeDonationConfig,
  normalizeDonationPayload,
  parseDonationEvent,
  type DonationPayload,
} from '../../src/lib/donationProtocol'
import { DonationService, type DonationChainVerifier } from '../../src/lib/donationService'
import { SocialService } from '../../src/lib/socialService'
import type { NostrService } from '../../src/lib/nostr'
import { deriveIdentityEscrowWallet } from '../../src/lib/escrowBitcoin'

function makeFakeLocalStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  }
}

let prevStorage: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage: unknown }).localStorage = makeFakeLocalStorage()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
})

interface HubClient {
  sk: Uint8Array
  pk: string
  service: NostrService
  published: Event[]
}

function makeHub() {
  const listeners = new Set<{ filters: any[]; onevent: (event: Event) => void }>()
  const matches = (filters: any[], event: Event) => {
    if (!filters.length) return true
    return filters.some((filter) => {
      if (filter?.kinds && !filter.kinds.includes(event.kind)) return false
      for (const key of Object.keys(filter ?? {})) {
        if (!key.startsWith('#') || key.length < 2) continue
        const want = filter[key]
        if (!Array.isArray(want)) continue
        const tag = key.slice(1)
        if (!event.tags.some((t) => t[0] === tag && want.includes(t[1]))) return false
      }
      return true
    })
  }
  function client(): HubClient {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const published: Event[] = []
    const svc: any = {
      relays: ref(['wss://relay.example']),
      hashtag: ref('nostr-webrtc'),
      pubkey: ref(pk),
      npub: ref(`npub1${pk.slice(0, 12)}`),
      identityVersion: ref(0),
      logs: ref([]),
      sign: (template: any) => finalizeEvent(template, sk),
      publishSigned: async (event: Event) => {
        if (!verifyEvent(event)) throw new Error('bad signature')
        published.push(event)
        for (const listener of [...listeners]) {
          if (matches(listener.filters, event)) listener.onevent(event)
        }
        return { ok: 1, total: 1 }
      },
      fetchEvents: async () => [],
      subscribe: (filters: any, handlers: any) => {
        const listener = { filters, onevent: handlers.onevent }
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      log: () => {},
      getSecretKeyHex: () => bytesToHex(sk),
      encryptDm: () => '',
      decryptDm: () => '',
    }
    return { sk, pk, service: svc as NostrService, published }
  }
  return {
    client,
    emitRaw: (event: Event) => {
      for (const listener of [...listeners]) {
        if (matches(listener.filters, event)) listener.onevent(event)
      }
    },
  }
}

class FakeVerifier implements DonationChainVerifier {
  results = new Map<
    string,
    {
      confirmed: boolean
      confirmations: number
      totalPaidSats: number
      meetsAmount: boolean
      meetsConfirmations: boolean
    }
  >()

  async verifyPayment(opts: { txid: string; address: string; minAmountSats: number }) {
    const result = this.results.get(opts.txid)
    if (!result) throw new Error('Transaction not found')
    return {
      tx: { status: { confirmed: result.confirmed, confirmations: result.confirmations } },
      totalPaidSats: result.totalPaidSats,
      meetsAmount: result.meetsAmount,
      meetsConfirmations: result.meetsConfirmations,
      confirmations: result.confirmations,
    }
  }

  explorerTxUrl(txid: string): string {
    return `https://mempool.space/tx/${txid}`
  }
}

const postId = 'a'.repeat(64)
const makeAddress = (sk: Uint8Array, pk: string) => deriveIdentityEscrowWallet(bytesToHex(sk), pk, 'mainnet').address

describe('post donation protocol', () => {
  it('builds and parses signed config/donation events and rejects malformed or forged payloads', () => {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const other = generateSecretKey()
    const otherPk = getPublicKey(other)
    const address = makeAddress(sk, pk)
    const configTemplate = buildDonationConfigTemplate(
      { postEventId: postId, authorPubkey: pk, address, network: 'mainnet', updatedAt: 100 },
      { hashtag: 'nostr-webrtc', createdAt: 1_700_000_000 },
    )
    expect(configTemplate.kind).toBe(30080)
    const configEvent = finalizeEvent(configTemplate, sk)
    expect(configEvent.tags).toContainEqual(['t', DONATION_MARKERS.CONFIG])
    const parsedConfig = parseDonationEvent(configEvent)
    expect(parsedConfig?.kind).toBe('config')
    expect(parsedConfig?.config).toMatchObject({ postEventId: postId, authorPubkey: pk, address, network: 'mainnet' })
    // Wrong signer for config is rejected by parse (signer must equal authorPubkey).
    expect(parseDonationEvent(finalizeEvent({ ...configTemplate, content: JSON.stringify({ ...JSON.parse(configTemplate.content), authorPubkey: otherPk }) }, sk))).toBeNull()

    const payload = normalizeDonationPayload({
      v: 1,
      type: 'donation',
      donationId: 'don_abc123',
      postEventId: postId,
      postAuthorPubkey: pk,
      donorPubkey: otherPk,
      donorName: 'BitcoinFan',
      amountSats: 21_000,
      address,
      network: 'mainnet',
      createdAt: 1000,
      expiresAt: 2000,
    })
    expect(formatDonationSats(payload.amountSats)).toBe('21,000 sats')
    expect(formatDonationBtc(payload.amountSats)).toBe('0.00021 BTC')
    const donationTemplate = buildDonationTemplate(payload, { hashtag: 'nostr-webrtc', createdAt: 1_700_000_010 })
    const donationEvent = finalizeEvent(donationTemplate, other)
    expect(donationEvent.tags).toContainEqual(['t', DONATION_MARKERS.DONATION])
    expect(donationEvent.tags).toContainEqual(['e', postId])
    const parsed = parseDonationEvent(donationEvent)
    expect(parsed?.kind).toBe('donation')
    expect(parsed?.donation).toMatchObject({ donorPubkey: otherPk, amountSats: 21_000, donorName: 'BitcoinFan' })
    // Signed by the wrong donor key => rejected.
    const forged = finalizeEvent(donationTemplate, sk)
    expect(parseDonationEvent(forged)).toBeNull()

    // Validation rejects fractional/negative/huge amounts, bad networks/addresses/txids.
    const base = { ...payload }
    expect(() => normalizeDonationPayload({ ...base, amountSats: 0 })).toThrow('positive integer')
    expect(() => normalizeDonationPayload({ ...base, amountSats: -5 })).toThrow('positive integer')
    expect(() => normalizeDonationPayload({ ...base, amountSats: 1.5 })).toThrow('positive integer')
    expect(() => normalizeDonationPayload({ ...base, amountSats: 22_000_000 * 100_000_000 })).toThrow('positive integer')
    expect(() => normalizeDonationPayload({ ...base, network: 'regtest' })).toThrow('mainnet or testnet')
    expect(() => normalizeDonationPayload({ ...base, address: 'not-a-bitcoin-address' })).toThrow('address')
    expect(() => normalizeDonationPayload({ ...base, txid: 'abc123' })).toThrow('txid')
    expect(() => normalizeDonationConfig({ ...parsedConfig!.config, address: 'bad', network: 'mainnet' })).toThrow('address')
  })
})

describe('DonationService chain-verified states and post linking', () => {
  it('never counts pending/detected/failed/expired donations until confirmed, and dedupes repeat verification', async () => {
    const hub = makeHub()
    const seller = hub.client()
    const buyer = hub.client()
    const buyer2 = hub.client()
    const sellerSocial = new SocialService(seller.service)
    sellerSocial.start()
    const verifier = new FakeVerifier()
    const sellerDonations = new DonationService(seller.service, verifier, sellerSocial)
    const buyerDonations = new DonationService(buyer.service, verifier, sellerSocial)
    buyerDonations.start()
    sellerDonations.start()

    const post = await sellerSocial.publishPost({ title: 'Support my work', body: 'Post donations' })
    const postEventId = post.eventId
    const otherPost = await sellerSocial.publishPost({ title: 'Second post', body: 'Other discussion' })
    const address = makeAddress(seller.sk, seller.pk)

    // Only the post author can configure donations.
    await expect(buyerDonations.setPostDonationConfig(postEventId, { address, network: 'mainnet' })).rejects.toThrow('Only the post author')
    await sellerDonations.setPostDonationConfig(postEventId, { address, network: 'mainnet' })
    expect(buyerDonations.configFor(postEventId)?.address).toBe(address)
    expect(JSON.stringify(seller.published.find((e) => e.kind === 30080)?.content)).not.toContain('privatekey')

    const created = await buyerDonations.createDonation({ postEventId, amountSats: 1000, donorName: 'BitcoinFan' })
    expect(created.status).toBe('pending')
    expect(created.payload.donorPubkey).toBe(buyer.pk)
    expect(buyerDonations.summaryFor(postEventId)).toMatchObject({ totalSats: 0, count: 0, pendingCount: 1 })
    expect(buyerDonations.summaryFor(otherPost.eventId)).toMatchObject({ totalSats: 0, count: 0, pendingCount: 0 })

    // Wrong donor cannot attach a payment; invalid txids are rejected.
    await expect(sellerDonations.attachPayment(created.payload.donationId, '1'.repeat(64))).rejects.toThrow('Only the donor')
    await expect(buyerDonations.attachPayment(created.payload.donationId, 'bad')).rejects.toThrow('64-character')

    const tx1 = '1'.repeat(64)
    verifier.results.set(tx1, {
      confirmed: false,
      confirmations: 0,
      totalPaidSats: 1000,
      meetsAmount: true,
      meetsConfirmations: false,
    })
    const detected = await buyerDonations.attachPayment(created.payload.donationId, tx1)
    expect(detected.status).toBe('detected')
    expect(buyerDonations.summaryFor(postEventId).totalSats).toBe(0)
    expect(buyerDonations.summaryFor(postEventId).pendingCount).toBe(1)

    verifier.results.set(tx1, {
      confirmed: true,
      confirmations: 1,
      totalPaidSats: 1000,
      meetsAmount: true,
      meetsConfirmations: true,
    })
    const confirmed = await buyerDonations.verifyDonation(created.payload.donationId)
    expect(confirmed?.status).toBe('confirmed')
    expect(confirmed?.confirmations).toBe(1)
    expect(confirmed?.payload.txid).toBe(tx1)
    expect(confirmed?.explorerTxUrl).toContain(tx1)
    expect(buyerDonations.summaryFor(postEventId)).toMatchObject({ totalSats: 1000, count: 1, pendingCount: 0 })
    // Repeated verification does not duplicate totals.
    await buyerDonations.verifyDonation(created.payload.donationId)
    await buyerDonations.verifyPending()
    expect(buyerDonations.summaryFor(postEventId)).toMatchObject({ totalSats: 1000, count: 1 })

    // Underpayment fails verification and is never counted.
    const under = await buyerDonations.createDonation({ postEventId, amountSats: 2000, donorName: 'Underpayer' })
    const tx2 = '2'.repeat(64)
    verifier.results.set(tx2, {
      confirmed: true,
      confirmations: 2,
      totalPaidSats: 500,
      meetsAmount: false,
      meetsConfirmations: true,
    })
    const failed = await buyerDonations.attachPayment(under.payload.donationId, tx2)
    expect(failed.status).toBe('failed')
    expect(failed.error).toContain('below the requested')
    expect(buyerDonations.summaryFor(postEventId)).toMatchObject({ totalSats: 1000, count: 1 })

    // Another donor's confirmed payment is received over relays, verified, and linked to the right post.
    const tx3 = '3'.repeat(64)
    verifier.results.set(tx3, {
      confirmed: true,
      confirmations: 1,
      totalPaidSats: 3000,
      meetsAmount: true,
      meetsConfirmations: true,
    })
    const otherDonation = await buyer2DonationEvent(hub, buyer2, postEventId, seller.pk, address, 3000, tx3)
    // Allow the live subscription verification promise to complete.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(buyerDonations.donationsFor(postEventId).some((d) => d.payload.donationId === otherDonation && d.status === 'confirmed')).toBe(true)
    expect(buyerDonations.summaryFor(postEventId)).toMatchObject({ totalSats: 4000, count: 2 })
    expect(buyerDonations.summaryFor(otherPost.eventId)).toMatchObject({ totalSats: 0, count: 0 })
    expect(buyerDonations.recentConfirmedDonations(1)).toHaveLength(1)

    // Expired pending donation transitions to expired and stays out of confirmed totals.
    const expiredPayload: DonationPayload = normalizeDonationPayload({
      v: 1,
      type: 'donation',
      donationId: 'don_expired_1',
      postEventId,
      postAuthorPubkey: seller.pk,
      donorPubkey: buyer.pk,
      donorName: 'Late',
      amountSats: 500,
      address,
      network: 'mainnet',
      createdAt: Date.now() - 10_000,
      expiresAt: Date.now() - 5_000,
    })
    const expiredEvent = finalizeEvent(buildDonationTemplate(expiredPayload, { hashtag: 'nostr-webrtc' }), buyer.sk)
    hub.emitRaw(expiredEvent)
    const expired = await buyerDonations.verifyDonation('don_expired_1')
    expect(expired?.status).toBe('expired')
    expect(buyerDonations.summaryFor(postEventId).totalSats).toBe(4000)

    // Tampered event is ignored by signature verification.
    const tampered = { ...expiredEvent, id: expiredEvent.id, content: expiredEvent.content.replace('500', '99999') }
    hub.emitRaw(tampered as Event)
    expect(buyerDonations.donationsFor(postEventId).find((d) => d.payload.donationId === 'don_expired_1')?.payload.amountSats).toBe(500)

    buyerDonations.stop()
    sellerDonations.stop()
    sellerSocial.stop()
  })
})

async function buyer2DonationEvent(
  hub: ReturnType<typeof makeHub>,
  donor: HubClient,
  postEventId: string,
  postAuthor: string,
  address: string,
  amountSats: number,
  txid: string,
): Promise<string> {
  // The donor publishes a signed donation update event carrying the payment txid.
  const payload = normalizeDonationPayload({
    v: 1,
    type: 'donation',
    donationId: 'don_second_donor',
    postEventId,
    postAuthorPubkey: postAuthor,
    donorPubkey: donor.pk,
    donorName: 'Second Fan',
    amountSats,
    address,
    network: 'mainnet',
    txid,
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  })
  const event = finalizeEvent(buildDonationTemplate(payload, { hashtag: 'nostr-webrtc' }), donor.sk)
  hub.emitRaw(event)
  return payload.donationId
}
