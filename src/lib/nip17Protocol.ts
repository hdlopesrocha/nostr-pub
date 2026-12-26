/**
 * NIP-17 private direct messages with NIP-44 encryption and NIP-59 gift wrap.
 *
 * Uses nostr-tools' audited nip44/nip59 implementations. A rumor (kind 14 text
 * or kind 15 file message) is sealed by the sender and gift-wrapped separately
 * to every recipient and to the sender.
 */
import { getEventHash, type Event, type EventTemplate } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import { KINDS, verifySignedEvent } from './protocol'

const HEX64_RE = /^[0-9a-f]{64}$/

export interface Nip17FileAttachment {
  url: string
  mime: string
  size?: number
  sha256?: string
  originalSha256?: string
  encryptionAlgorithm?: string
  decryptionKey?: string
  decryptionNonce?: string
  width?: number
  height?: number
  blurhash?: string
  alt?: string
}

export interface Nip17Rumor {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
}

export interface Nip17UnwrappedMessage {
  rumorId: string
  senderPubkey: string
  recipientPubkeys: string[]
  peerPubkey: string | null
  fromMe: boolean
  kind: 14 | 15
  text: string
  createdAt: number
  subject: string
  replyTo: string | null
  attachments: Nip17FileAttachment[]
  wrapId: string
}

export interface Nip17WrapInput {
  senderPrivateKey: Uint8Array
  senderPubkey: string
  recipientPubkeys: string[]
  kind?: 14 | 15
  content: string
  subject?: string
  replyTo?: string
  attachments?: Nip17FileAttachment[]
  createdAt?: number
}

function cleanContent(value: unknown, max = 4000): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\r/g, '').trim().slice(0, max)
}

export function parseNip17FileTags(tags: string[][], fallbackUrl = ''): Nip17FileAttachment[] {
  const get = (name: string) => tags.find((t) => t[0] === name)?.[1]
  const url = get('url') ?? fallbackUrl
  if (!url) return []
  const mime = get('file-type') ?? ''
  const sizeRaw = get('size')
  const dim = /^(\d+)x(\d+)$/.exec(get('dim') ?? '')
  return [
    {
      url,
      mime,
      ...(sizeRaw && /^\d+$/.test(sizeRaw) ? { size: Number(sizeRaw) } : {}),
      ...(get('x') ? { sha256: get('x') } : {}),
      ...(get('ox') ? { originalSha256: get('ox') } : {}),
      ...(get('encryption-algorithm') ? { encryptionAlgorithm: get('encryption-algorithm') } : {}),
      ...(get('decryption-key') ? { decryptionKey: get('decryption-key') } : {}),
      ...(get('decryption-nonce') ? { decryptionNonce: get('decryption-nonce') } : {}),
      ...(dim ? { width: Number(dim[1]), height: Number(dim[2]) } : {}),
      ...(get('blurhash') ? { blurhash: get('blurhash') } : {}),
      ...(get('alt') ? { alt: get('alt') } : {}),
    },
  ]
}

export function createNip17RumorAndWraps(input: Nip17WrapInput): {
  rumor: Nip17Rumor
  wraps: Event[]
} {
  const sender = input.senderPubkey.toLowerCase()
  if (!HEX64_RE.test(sender)) throw new Error('Invalid NIP-17 sender public key')
  const recipients = [...new Set(input.recipientPubkeys.map((p) => p.toLowerCase()).filter((p) => HEX64_RE.test(p)))]
  if (!recipients.length) throw new Error('At least one NIP-17 recipient is required')
  if (recipients.includes(sender)) throw new Error('A NIP-17 recipient cannot be the sender')
  const kind = input.kind ?? KINDS.PRIVATE_DM
  if (kind !== KINDS.PRIVATE_DM && kind !== KINDS.FILE_DM) throw new Error('Unsupported NIP-17 rumor kind')
  const fileUrl = kind === KINDS.FILE_DM ? cleanContent(input.attachments?.[0]?.url ?? input.content, 1500) : ''
  const content = kind === KINDS.FILE_DM ? fileUrl : cleanContent(input.content, 4000)
  if (kind === KINDS.PRIVATE_DM && !content) throw new Error('Write a message first')
  if (kind === KINDS.FILE_DM && !content) throw new Error('File message requires a file URL')
  const tags: string[][] = recipients.map((pk) => ['p', pk])
  if (input.replyTo && HEX64_RE.test(input.replyTo.toLowerCase())) tags.push(['e', input.replyTo.toLowerCase(), '', 'reply'])
  const subject = cleanContent(input.subject ?? '', 120)
  if (subject) tags.push(['subject', subject])
  if (kind === KINDS.FILE_DM) {
    for (const att of input.attachments ?? []) {
      if (att.mime) tags.push(['file-type', att.mime])
      if (att.encryptionAlgorithm) tags.push(['encryption-algorithm', att.encryptionAlgorithm])
      if (att.decryptionKey) tags.push(['decryption-key', att.decryptionKey])
      if (att.decryptionNonce) tags.push(['decryption-nonce', att.decryptionNonce])
      if (att.sha256) tags.push(['x', att.sha256])
      if (att.originalSha256) tags.push(['ox', att.originalSha256])
      if (att.size !== undefined) tags.push(['size', String(att.size)])
      if (att.width && att.height) tags.push(['dim', `${att.width}x${att.height}`])
      if (att.blurhash) tags.push(['blurhash', att.blurhash])
      if (att.alt) tags.push(['alt', att.alt])
    }
  }
  const unsigned: Partial<Event> = {
    kind,
    created_at: Math.floor((input.createdAt ?? Date.now()) / 1000),
    tags,
    content,
  }
  const rumor = createRumor(unsigned, input.senderPrivateKey) as Nip17Rumor
  if (!rumor.id || !HEX64_RE.test(rumor.id)) throw new Error('Could not derive NIP-17 rumor id')
  const targets = [...recipients, sender]
  const wraps: Event[] = []
  for (const target of targets) {
    const seal = createSeal(rumor as Event, input.senderPrivateKey, target)
    const wrap = createWrap(seal, target)
    wraps.push(wrap)
  }
  return { rumor, wraps }
}

export function unwrapNip17Event(wrap: Event, recipientPrivateKey: Uint8Array, mePubkey: string): Nip17UnwrappedMessage | null {
  try {
    if (!wrap || wrap.kind !== KINDS.GIFT_WRAP) return null
    if (!verifySignedEvent(wrap)) return null
    const rumor = unwrapEvent(wrap, recipientPrivateKey) as unknown as Nip17Rumor
    if (!rumor || typeof rumor !== 'object') return null
    if (rumor.kind !== KINDS.PRIVATE_DM && rumor.kind !== KINDS.FILE_DM) return null
    if (typeof rumor.pubkey !== 'string' || !HEX64_RE.test(rumor.pubkey.toLowerCase())) return null
    if (!Array.isArray(rumor.tags) || typeof rumor.content !== 'string' || typeof rumor.created_at !== 'number') return null
    if (typeof rumor.id !== 'string' || !HEX64_RE.test(rumor.id)) return null
    // Verify the unsigned rumor id matches its serialized fields.
    const recomputed = getEventHash({ ...rumor, pubkey: rumor.pubkey, created_at: rumor.created_at, kind: rumor.kind, tags: rumor.tags, content: rumor.content } as Event)
    if (recomputed.toLowerCase() !== rumor.id.toLowerCase()) return null
    const me = mePubkey.toLowerCase()
    const sender = rumor.pubkey.toLowerCase()
    const recipientPubkeys = [
      ...new Set(
        rumor.tags
          .filter((t) => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
          .map((t) => t[1].toLowerCase()),
      ),
    ]
    if (!recipientPubkeys.length) return null
    const fromMe = sender === me
    if (!fromMe && !recipientPubkeys.includes(me)) return null
    let peerPubkey: string | null
    if (fromMe) {
      const external = recipientPubkeys.find((pk) => pk !== me)
      if (!external) return null
      peerPubkey = external
    } else {
      peerPubkey = sender
    }
    const subject = rumor.tags.find((t) => t[0] === 'subject')?.[1] ?? ''
    const replyTo = rumor.tags.find((t) => t[0] === 'e')?.[1]?.toLowerCase() ?? null
    const attachments = rumor.kind === KINDS.FILE_DM
      ? parseNip17FileTags(rumor.tags, rumor.content).map((att) => ({ ...att, url: att.url || rumor.content }))
      : []
    const text = rumor.kind === KINDS.FILE_DM ? cleanContent(attachments[0]?.alt ?? '', 500) : cleanContent(rumor.content, 4000)
    if (rumor.kind === KINDS.PRIVATE_DM && !text) return null
    if (rumor.kind === KINDS.FILE_DM && !attachments.length && !text) return null
    return {
      rumorId: rumor.id.toLowerCase(),
      senderPubkey: sender,
      recipientPubkeys,
      peerPubkey,
      fromMe,
      kind: rumor.kind as 14 | 15,
      text,
      createdAt: Math.floor(rumor.created_at) * 1000,
      subject: subject.slice(0, 120),
      replyTo: replyTo && HEX64_RE.test(replyTo) ? replyTo : null,
      attachments,
      wrapId: wrap.id,
    }
  } catch {
    return null
  }
}

export function buildNip17RumorTemplateInput(input: {
  kind?: 14 | 15
  recipients: string[]
  content: string
  subject?: string
  replyTo?: string
  attachments?: Nip17FileAttachment[]
  createdAt?: number
}): Partial<Event> {
  const tags: string[][] = input.recipients.map((pk) => ['p', pk.toLowerCase()])
  if (input.replyTo) tags.push(['e', input.replyTo.toLowerCase(), '', 'reply'])
  if (input.subject) tags.push(['subject', input.subject.slice(0, 120)])
  return {
    kind: input.kind ?? KINDS.PRIVATE_DM,
    created_at: Math.floor((input.createdAt ?? Date.now()) / 1000),
    tags,
    content: input.content,
  }
}

export function encodeNip17Recipient(pubkey: string): { publicKey: string; npub: string } {
  return { publicKey: pubkey.toLowerCase(), npub: nip19.npubEncode(pubkey.toLowerCase()) }
}
