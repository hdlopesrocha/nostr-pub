import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  AUDIO_MARKERS,
  buildAudioPresenceTemplate,
  normalizeAudioPresencePayload,
  parseAudioPresenceEvent,
} from '../../src/lib/audioProtocol'
import {
  VIDEO_CHUNK_BYTES,
  VIDEO_MAX_CHUNKS,
  VIDEO_PACKET_HEADER_BYTES,
  VIDEO_PACKET_VERSION,
  VideoPacketDeduper,
  buildVideoPacketAad,
  concatVideoChunks,
  decodeVideoKind,
  encodeVideoKind,
  forwardVideoPacket,
  isVideoPacket,
  openVideoChunk,
  packVideoChunk,
  parseVideoPacketHeader,
  splitVideoFrame,
} from '../../src/lib/videoFrames'
import { generateAudioMediaKey } from '../../src/lib/audioPackets'
import { describeVideoError } from '../../src/lib/videoMedia'
import {
  BITCOIN_ADDRESS,
  DEVELOPER_PORTFOLIO_URL,
  DONATE_DEFAULT_SATS,
  DONATE_PRESETS_SATS,
  LIGHTNING_ADDRESS,
  LNURLP_ENDPOINT,
  LnurlRangeError,
  parseDonationQuery,
  requestLightningInvoice,
  type DonationFetch,
} from '../../src/lib/donate'
import { bytesToHex } from '@noble/hashes/utils.js'

const streamId = 'ab'.repeat(32)

describe('encrypted camera/screen video frames', () => {
  it('packs, encrypts, parses, forwards and decrypts chunked JPEG frames end-to-end', async () => {
    const key = await generateAudioMediaKey()
    const frame = new Uint8Array(14_000)
    for (let i = 0; i < frame.length; i++) frame[i] = (i * 31 + 7) % 256
    const chunks = splitVideoFrame(frame)
    expect(chunks.length).toBe(3)
    expect(chunks.every((c) => c.length <= VIDEO_CHUNK_BYTES)).toBe(true)

    const packets: Uint8Array[] = []
    for (let i = 0; i < chunks.length; i++) {
      packets.push(
        await packVideoChunk({
          streamId,
          kind: 'screen',
          seq: 42,
          timestampMs: 1_700_000_000_000,
          chunkIndex: i,
          chunkCount: chunks.length,
          chunk: chunks[i],
          ttl: 5,
          key: key.cryptoKey,
        }),
      )
    }
    expect(packets.every((p) => isVideoPacket(p))).toBe(true)
    const header = parseVideoPacketHeader(packets[0])
    expect(header).toMatchObject({
      version: VIDEO_PACKET_VERSION,
      ttl: 5,
      streamId,
      seq: 42,
      kind: 'screen',
      chunkIndex: 0,
      chunkCount: 3,
    })
    expect(header!.aad.length).toBe(3 + (VIDEO_PACKET_HEADER_BYTES - 4))
    expect(buildVideoPacketAad(packets[0].slice(0, VIDEO_PACKET_HEADER_BYTES))).toEqual(header!.aad)

    // Relay forwards the ciphertext while decrementing mutable TTL, without the key.
    const forwarded = forwardVideoPacket(packets[0])
    expect(forwarded).not.toBeNull()
    expect(parseVideoPacketHeader(forwarded!)?.ttl).toBe(4)
    expect(forwardVideoPacket(new Uint8Array([...packets[0].slice(0, 3), 1, ...packets[0].slice(4)]))).toBeNull()

    const decrypted: Uint8Array[] = []
    for (const packet of packets) {
      const opened = await openVideoChunk(packet, key.cryptoKey)
      expect(opened).not.toBeNull()
      expect(opened!.header.kind).toBe('screen')
      expect(opened!.header.chunkIndex).toBe(decrypted.length)
      decrypted.push(opened!.chunk)
    }
    expect(bytesToHex(concatVideoChunks(decrypted))).toBe(bytesToHex(frame))

    // Wrong key and tampered ciphertext/header are rejected.
    const otherKey = await generateAudioMediaKey()
    expect(await openVideoChunk(packets[0], otherKey.cryptoKey)).toBeNull()
    const tampered = packets[0].slice()
    tampered[tampered.length - 1] ^= 0xff
    expect(await openVideoChunk(tampered, key.cryptoKey)).toBeNull()
    const badKind = packets[0].slice()
    badKind[44] = 9
    expect(parseVideoPacketHeader(badKind)).toBeNull()
    const badChunk = packets[0].slice()
    badChunk[60] = 0
    badChunk[61] = 3
    expect(parseVideoPacketHeader(badChunk)).toBeNull()
    expect(isVideoPacket(packets[0].slice(0, 20))).toBe(false)
  })

  it('rejects invalid chunk sizes/counts and validates kind encoding', async () => {
    const key = await generateAudioMediaKey()
    expect(encodeVideoKind('camera')).toBe(1)
    expect(encodeVideoKind('screen')).toBe(2)
    expect(decodeVideoKind(1)).toBe('camera')
    expect(decodeVideoKind(2)).toBe('screen')
    expect(decodeVideoKind(3)).toBeNull()
    await expect(
      packVideoChunk({
        streamId,
        kind: 'camera',
        seq: 1,
        timestampMs: 1,
        chunkIndex: 0,
        chunkCount: 1,
        chunk: new Uint8Array(VIDEO_CHUNK_BYTES + 1),
        key: key.cryptoKey,
      }),
    ).rejects.toThrow('size')
    await expect(
      packVideoChunk({
        streamId,
        kind: 'camera',
        seq: 1,
        timestampMs: 1,
        chunkIndex: 0,
        chunkCount: 0,
        chunk: new Uint8Array(10),
        key: key.cryptoKey,
      }),
    ).rejects.toThrow('count')
    await expect(
      packVideoChunk({
        streamId: 'nothex',
        kind: 'camera',
        seq: 1,
        timestampMs: 1,
        chunkIndex: 0,
        chunkCount: 1,
        chunk: new Uint8Array(10),
        key: key.cryptoKey,
      }),
    ).rejects.toThrow('stream id')
    expect(VIDEO_MAX_CHUNKS).toBeGreaterThanOrEqual(32)
    expect(splitVideoFrame(new Uint8Array(1)).length).toBe(1)
    expect(() => splitVideoFrame(new Uint8Array(0))).toThrow('empty')
  })

  it('dedupes per stream/kind/frame/chunk with bounded windows', () => {
    const deduper = new VideoPacketDeduper(2, 2)
    expect(deduper.accept(streamId, 'camera', 1, 0)).toBe(true)
    expect(deduper.accept(streamId, 'camera', 1, 0)).toBe(false)
    expect(deduper.accept(streamId, 'camera', 1, 1)).toBe(true)
    expect(deduper.accept(streamId, 'camera', 1, 2)).toBe(true)
    expect(deduper.has(streamId, 'camera', 1, 0)).toBe(false) // evicted per-frame window
    expect(deduper.has(streamId, 'camera', 1, 1)).toBe(true)
    // Same seq but different kind is independent.
    expect(deduper.accept(streamId, 'screen', 1, 0)).toBe(true)
    // Bounded frame map evicts the oldest frame key.
    expect(deduper.accept(streamId, 'camera', 2, 0)).toBe(true)
    expect(deduper.has(streamId, 'camera', 1, 1)).toBe(false)
    deduper.clear()
    expect(deduper.has(streamId, 'screen', 1, 0)).toBe(false)
  })

  it('maps camera/screen capture errors to actionable messages', () => {
    expect(describeVideoError({ name: 'NotAllowedError' }, 'camera')).toContain('Camera permission was denied')
    expect(describeVideoError({ name: 'NotFoundError' }, 'camera')).toContain('No camera was found')
    expect(describeVideoError({ name: 'NotAllowedError' }, 'screen')).toContain('Screen sharing permission was denied')
    expect(describeVideoError({ name: 'NotSupportedError' }, 'screen')).toContain('not supported')
    expect(describeVideoError({ name: 'AbortError' }, 'screen')).toContain('cancelled')
  })
})

describe('audio presence camera/screen extensions', () => {
  it('publishes/parses optional cameraEnabled and screenSharing flags with legacy defaults', () => {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const base = {
      conversationId: 'conv_video_test',
      pubkey: pk,
      name: 'Alice',
      online: true,
      ts: Date.now(),
      seq: 1,
      maxChildren: 4,
      load: 0,
      health: 1,
      parentId: null,
      depth: 0,
    }
    const withVideo = parseAudioPresenceEvent(
      finalizeEvent(
        buildAudioPresenceTemplate({ ...base, cameraEnabled: true, screenSharing: true } as never, { hashtag: 'nostr-webrtc' }),
        sk,
      ),
    )
    expect(withVideo).toMatchObject({ cameraEnabled: true, screenSharing: true })
    expect(AUDIO_MARKERS.PRESENCE).toBe('nostr-audio-presence')
    const legacy = normalizeAudioPresencePayload({ v: 1, type: 'audio-presence', ...base })
    expect(legacy).toMatchObject({ cameraEnabled: false, screenSharing: false, micEnabled: false, transmitting: false })
  })
})

describe('donation page Lightning LNURL-pay helpers', () => {
  it('uses the same donation system constants as hdlopesrocha.github.io', () => {
    expect(LIGHTNING_ADDRESS).toBe('hdlrocha@walletofsatoshi.com')
    expect(LNURLP_ENDPOINT).toBe('https://walletofsatoshi.com/.well-known/lnurlp/hdlrocha')
    expect(BITCOIN_ADDRESS.startsWith('sp1qq')).toBe(true)
    expect(DONATE_PRESETS_SATS).toEqual([21, 100, 1000, 21000])
    expect(DONATE_DEFAULT_SATS).toBe(100)
    expect(DEVELOPER_PORTFOLIO_URL).toBe('https://hdlopesrocha.github.io/')
  })

  it('requests a Lightning invoice with amount and optional sanitized comment', async () => {
    const calls: string[] = []
    const fetchImpl: DonationFetch = async (url) => {
      calls.push(url)
      if (url === LNURLP_ENDPOINT) {
        return {
          ok: true,
          json: async () => ({
            tag: 'payRequest',
            callback: 'https://wallet.example/lnurlp/callback',
            minSendable: 21_000,
            maxSendable: 100_000_000,
            commentAllowed: 12,
          }),
        }
      }
      return { ok: true, json: async () => ({ pr: 'lnbc4200n1testinvoice' }) }
    }
    const result = await requestLightningInvoice({ amountSats: 420, comment: 'cheers and more text', fetchImpl })
    expect(result).toEqual({ invoice: 'lnbc4200n1testinvoice', amountSats: 420 })
    expect(calls[0]).toBe(LNURLP_ENDPOINT)
    const callback = new URL(calls[1])
    expect(callback.origin + callback.pathname).toBe('https://wallet.example/lnurlp/callback')
    expect(callback.searchParams.get('amount')).toBe('420000')
    expect(callback.searchParams.get('comment')).toBe('cheers and m')
  })

  it('rejects invalid amounts, LNURL ranges, unreachable wallets and bad invoices', async () => {
    await expect(requestLightningInvoice({ amountSats: 0 })).rejects.toThrow('at least 1 sat')
    const rangeFetch: DonationFetch = async (url) =>
      url === LNURLP_ENDPOINT
        ? { ok: true, json: async () => ({ tag: 'payRequest', callback: 'https://w/c', minSendable: 100_000, maxSendable: 5_000_000 }) }
        : { ok: true, json: async () => ({ pr: 'lnbc1' }) }
    await expect(requestLightningInvoice({ amountSats: 21, fetchImpl: rangeFetch })).rejects.toMatchObject({
      name: 'LnurlRangeError',
      minSats: 100,
      maxSats: 5000,
    })
    try {
      await requestLightningInvoice({ amountSats: 21, fetchImpl: rangeFetch })
    } catch (err) {
      expect(err).toBeInstanceOf(LnurlRangeError)
    }
    const badTag: DonationFetch = async () => ({ ok: true, json: async () => ({ tag: 'channelRequest' }) })
    await expect(requestLightningInvoice({ amountSats: 100, fetchImpl: badTag })).rejects.toThrow('not a payable')
    const unreachable: DonationFetch = async () => ({ ok: false, json: async () => ({}) })
    await expect(requestLightningInvoice({ amountSats: 100, fetchImpl: unreachable })).rejects.toThrow('could not be fetched')
    const badInvoice: DonationFetch = async (url) =>
      url === LNURLP_ENDPOINT
        ? { ok: true, json: async () => ({ tag: 'payRequest', callback: 'https://w/c', minSendable: 1000, maxSendable: 100000 }) }
        : { ok: true, json: async () => ({ pr: 'not-an-invoice' }) }
    await expect(requestLightningInvoice({ amountSats: 100, fetchImpl: badInvoice })).rejects.toThrow('valid Lightning invoice')
  })

  it('parses donation deep-link query params safely', () => {
    expect(parseDonationQuery('?sats=21000&comment=great%20work')).toEqual({ sats: 21000, comment: 'great work' })
    expect(parseDonationQuery('?amount=333&message=beer')).toEqual({ sats: 333, comment: 'beer' })
    expect(parseDonationQuery('?sats=bad')).toEqual({})
    expect(parseDonationQuery('?sats=-5')).toEqual({})
    expect(parseDonationQuery('?comment=' + 'x'.repeat(300))).toEqual({ comment: 'x'.repeat(200) })
  })
})
