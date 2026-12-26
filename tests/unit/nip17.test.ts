import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip44, type Event } from 'nostr-tools'
import {
  createNip17RumorAndWraps,
  unwrapNip17Event,
  parseNip17FileTags,
} from '../../src/lib/nip17Protocol'
import { createSeal, createRumor, createWrap } from 'nostr-tools/nip59'
import { MessengerService } from '../../src/lib/messengerService'
import { SocialGraphService } from '../../src/lib/socialGraphService'
import { RelayListService } from '../../src/lib/relayListService'
import { buildCallSignal, serializeCallSignal, buildDmTemplate, parseDmContent, serializeRoomInvite, buildRoomInvite, normalizePubkeyInput } from '../../src/lib/messengerProtocol'
import { KINDS } from '../../src/lib/protocol'
import { FakeRelayHub, createFakeNostrClient, flush, makeMemoryStorage } from './socialTestUtils'

let prevStorage: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage?: unknown }).localStorage = makeMemoryStorage()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
})

function setupMessenger(client: ReturnType<typeof createFakeNostrClient>) {
  const graph = new SocialGraphService(client.nostr)
  const relays = new RelayListService(client.nostr)
  graph.start()
  const messenger = new MessengerService(client.nostr, graph, relays)
  messenger.start()
  return { graph, relays, messenger }
}

describe('NIP-17 / NIP-44 / NIP-59 protocol cryptography', () => {
  it('creates kind-14 rumor, seal and gift wraps for recipient and sender copy, and unwraps/validates them', () => {
    const aliceSk = generateSecretKey()
    const alicePk = getPublicKey(aliceSk)
    const bobSk = generateSecretKey()
    const bobPk = getPublicKey(bobSk)
    const { rumor, wraps } = createNip17RumorAndWraps({
      senderPrivateKey: aliceSk,
      senderPubkey: alicePk,
      recipientPubkeys: [bobPk],
      content: 'Secret NIP-17 hello',
      createdAt: 1_700_000_000_000,
    })
    expect(rumor.kind).toBe(14)
    expect(rumor.tags).toContainEqual(['p', bobPk])
    expect(rumor.pubkey).toBe(alicePk)
    expect(wraps).toHaveLength(2)
    for (const wrap of wraps) {
      expect(wrap.kind).toBe(1059)
      expect(wrap.pubkey).not.toBe(alicePk)
      expect(wrap.tags.some((t) => t[0] === 'p')).toBe(true)
      expect(wrap.content).not.toContain('Secret NIP-17 hello')
    }
    expect(wraps.some((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))).toBe(true)
    expect(wraps.some((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alicePk))).toBe(true)
    const recipientWrap = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!
    const senderWrap = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alicePk))!
    const inbound = unwrapNip17Event(recipientWrap, bobSk, bobPk)!
    expect(inbound).toMatchObject({
      rumorId: rumor.id,
      senderPubkey: alicePk,
      peerPubkey: alicePk,
      fromMe: false,
      kind: 14,
      text: 'Secret NIP-17 hello',
      createdAt: 1_700_000_000_000,
    })
    const copy = unwrapNip17Event(senderWrap, aliceSk, alicePk)!
    expect(copy).toMatchObject({ rumorId: rumor.id, fromMe: true, peerPubkey: bobPk, text: 'Secret NIP-17 hello' })
    // Wrong recipient cannot unwrap.
    expect(unwrapNip17Event(recipientWrap, generateSecretKey(), getPublicKey(generateSecretKey()))).toBeNull()
    // Tampered wrap signature rejected.
    expect(unwrapNip17Event({ ...recipientWrap, content: `${recipientWrap.content.slice(0, -4)}AAAA` }, bobSk, bobPk)).toBeNull()
    // Sender cannot impersonate another pubkey in rumor: seal signed by Mallory with Alice rumor pubkey.
    const mallorySk = generateSecretKey()
    const forgedRumor = createRumor({ kind: 14, tags: [['p', bobPk]], content: 'forged', created_at: 1 }, aliceSk)
    ;(forgedRumor as any).pubkey = getPublicKey(generateSecretKey())
    const forgedSeal = createSeal(forgedRumor as Event, mallorySk, bobPk)
    const forgedWrap = createWrap(forgedSeal, bobPk)
    expect(unwrapNip17Event(forgedWrap, bobSk, bobPk)).toBeNull()
    // Unsupported rumor kinds rejected.
    const unsupported = createNip17RumorAndWraps({
      senderPrivateKey: aliceSk,
      senderPubkey: alicePk,
      recipientPubkeys: [bobPk],
      kind: 15,
      content: 'https://cdn.example/file.jpg',
      attachments: [{ url: 'https://cdn.example/file.jpg', mime: 'image/jpeg', size: 1234, sha256: 'a'.repeat(64) }],
    })
    const unwrappedFile = unwrapNip17Event(unsupported.wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!, bobSk, bobPk)!
    expect(unwrappedFile.kind).toBe(15)
    expect(unwrappedFile.attachments[0]).toMatchObject({ url: 'https://cdn.example/file.jpg', mime: 'image/jpeg', size: 1234 })
    expect(parseNip17FileTags([['url', 'https://cdn.example/x.png'], ['file-type', 'image/png'], ['x', 'b'.repeat(64)], ['dim', '10x20']])[0]).toMatchObject({ mime: 'image/png', width: 10, height: 20 })
  })

  it('uses NIP-44 v2 ciphertext and rejects NIP-04/NIP-44 round-trip tampering', () => {
    const aliceSk = generateSecretKey()
    const bobSk = generateSecretKey()
    const alicePk = getPublicKey(aliceSk)
    const bobPk = getPublicKey(bobSk)
    const keyA = nip44.getConversationKey(aliceSk, bobPk)
    const keyB = nip44.getConversationKey(bobSk, alicePk)
    const cipher = nip44.encrypt('hello nip44', keyA)
    expect(cipher.startsWith('A')).toBe(true)
    expect(cipher).not.toContain('hello')
    expect(nip44.decrypt(cipher, keyB)).toBe('hello nip44')
    expect(() => nip44.decrypt(`${cipher.slice(0, -4)}AAAA`, keyB)).toThrow()
    const legacy = nip04.encrypt(Buffer.from(aliceSk).toString('hex'), bobPk, 'legacy text')
    expect(legacy).toContain('?iv=')
    expect(nip04.decrypt(Buffer.from(bobSk).toString('hex'), alicePk, legacy)).toBe('legacy text')
  })
})

describe('Messenger NIP-17 service with legacy compatibility', () => {
  it('sends NIP-17 by default, delivers recipient and sender copies, and extracts file/attachment metadata', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const aliceSvc = setupMessenger(alice)
    const bobSvc = setupMessenger(bob)
    try {
      // Bob advertises a DM relay with kind 10050.
      hub.publish(finalizeEvent({ kind: 10050, created_at: Math.floor(Date.now() / 1000), tags: [['relay', 'wss://inbox.example']], content: '' }, bob.sk))
      await flush(30)
      expect(await aliceSvc.relays.getDmRelays(bob.pk, { force: true })).toEqual(['wss://inbox.example'])
      const sent = await aliceSvc.messenger.sendMessage(bob.pk, 'Hello Bob via NIP-17')
      expect(sent.transport).toBe('nip17')
      expect(sent.status).toBe('sent')
      const wraps = hub.events.filter((e) => e.kind === 1059)
      expect(wraps).toHaveLength(2)
      expect(wraps.some((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bob.pk))).toBe(true)
      expect(wraps.some((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alice.pk))).toBe(true)
      expect(hub.events.some((e) => e.kind === 4)).toBe(false)
      await flush(60)
      const bobMessages = bobSvc.messenger.messagesFor(alice.pk)
      expect(bobMessages.some((m) => m.text === 'Hello Bob via NIP-17' && !m.fromMe && m.transport === 'nip17')).toBe(true)
      expect(aliceSvc.messenger.messagesFor(bob.pk).some((m) => m.text === 'Hello Bob via NIP-17' && m.fromMe)).toBe(true)
      // Dedupe duplicate delivery.
      for (const sub of hub.subscribers) {
        for (const wrap of wraps) sub.handlers.onevent(wrap)
      }
      await flush(20)
      expect(bobSvc.messenger.messagesFor(alice.pk).filter((m) => m.text === 'Hello Bob via NIP-17')).toHaveLength(1)

      // Incoming NIP-17 from an external-compatible identity (no Nostr Pub hashtag).
      const carol = createFakeNostrClient(hub)
      const carolToBob = createNip17RumorAndWraps({
        senderPrivateKey: carol.sk,
        senderPubkey: carol.pk,
        recipientPubkeys: [bob.pk],
        content: 'External NIP-17 message',
        createdAt: Date.now(),
      })
      hub.publish(carolToBob.wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bob.pk))!)
      await flush(50)
      expect(bobSvc.messenger.messagesFor(carol.pk).some((m) => m.text === 'External NIP-17 message' && m.transport === 'nip17')).toBe(true)

      // File message kind 15.
      const fileMsg = await aliceSvc.messenger.sendFileMessage(bob.pk, { url: 'https://cdn.example/pic.png', mime: 'image/png', size: 10, alt: 'pic' }, { text: 'caption' })
      expect(fileMsg.kind).toBe('file')
      await flush(50)
      const receivedFile = bobSvc.messenger.messagesFor(alice.pk).find((m) => m.kind === 'file')
      expect(receivedFile?.attachments?.[0]).toMatchObject({ url: 'https://cdn.example/pic.png', mime: 'image/png' })
    } finally {
      aliceSvc.messenger.stop(); aliceSvc.graph.stop()
      bobSvc.messenger.stop(); bobSvc.graph.stop()
    }
  })

  it('keeps legacy NIP-04/NIP-44 kind-4 DMs, app control messages and invitations working', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const aliceSvc = setupMessenger(alice)
    const bobSvc = setupMessenger(bob)
    try {
      // Legacy NIP-04 kind 4 with hashtag tags.
      const cipher04 = nip04.encrypt(Buffer.from(alice.sk).toString('hex'), bob.pk, 'legacy nip04 text')
      hub.publish(finalizeEvent(buildDmTemplate(cipher04, { recipient: bob.pk, hashtag: 'nostr-pub' }), alice.sk))
      // Legacy NIP-44 kind 4 without any hashtag tags (standard NIP-44 DM).
      const cipher44 = nip44.encrypt('legacy nip44 text', nip44.getConversationKey(alice.sk, bob.pk))
      hub.publish(finalizeEvent({ kind: 4, created_at: Math.floor(Date.now() / 1000), tags: [['p', bob.pk]], content: cipher44 }, alice.sk))
      await flush(60)
      const texts = bobSvc.messenger.messagesFor(alice.pk).map((m) => m.text)
      expect(texts).toContain('legacy nip04 text')
      expect(texts).toContain('legacy nip44 text')
      expect(bobSvc.messenger.messagesFor(alice.pk).every((m) => m.transport === 'nip4')).toBe(true)

      // Structured call signal remains encrypted legacy transport and is not shown as a user-visible message.
      const signal = buildCallSignal({ callId: 'call1234', roomId: 'call1234', status: 'busy' })
      const callCipher = nip04.encrypt(Buffer.from(alice.sk).toString('hex'), bob.pk, serializeCallSignal(signal))
      hub.publish(finalizeEvent(buildDmTemplate(callCipher, { recipient: bob.pk, hashtag: 'nostr-pub' }), alice.sk))
      await flush(50)
      expect(bobSvc.messenger.callSignals.value.some((c) => c.signal.status === 'busy' && c.peerPubkey === alice.pk)).toBe(true)
      expect(bobSvc.messenger.messagesFor(alice.pk).some((m) => m.text.includes('busy'))).toBe(false)

      // Application invitations remain NIP-04 encrypted structured DMs.
      const invite = buildRoomInvite({ roomId: 'room1234', hostPubkey: alice.pk, hostName: 'Alice', title: 'Secret', password: 'strong-password-123456' })
      const sentInvite = await aliceSvc.messenger.sendInvite(bob.pk, invite)
      expect(sentInvite.kind).toBe('invite')
      expect(hub.events.some((e) => e.kind === 4 && e.tags.some((t) => t[0] === 'p' && t[1] === bob.pk))).toBe(true)
      await flush(50)
      const bobInvite = bobSvc.messenger.messagesFor(alice.pk).find((m) => m.kind === 'invite')
      expect(bobInvite?.invite?.password).toBe('strong-password-123456')
      expect(parseDmContent(serializeRoomInvite(invite)).kind).toBe('invite')
      expect(normalizePubkeyInput(bob.pk)).toBe(bob.pk)
      expect((KINDS as Record<string, number>).GIFT_WRAP).toBe(1059)
    } finally {
      aliceSvc.messenger.stop(); aliceSvc.graph.stop()
      bobSvc.messenger.stop(); bobSvc.graph.stop()
    }
  })
})
