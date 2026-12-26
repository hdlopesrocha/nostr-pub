/**
 * Blossom (NIP-B7 / BUD-02) media upload client with NIP-98 HTTP auth.
 *
 * No upload service is hardcoded: users configure one or more servers. When no
 * server is configured (or an upload fails), callers fall back to the existing
 * Nostr Pub chunked kind-30077 media system.
 */
import { reactive } from 'vue'
import { sha256 } from '@noble/hashes/sha2.js'
import type { Event, EventTemplate } from 'nostr-tools'
import { nostr as defaultNostr, loadStored, store, type NostrService } from './nostr'
import { bytesToB64, bytesToHex, b64ToBytes } from './crypto'
import { CLIENT_TAG, KINDS, nowSec, verifySignedEvent } from './protocol'
import { mediaKindForMime, type StandardMediaAttachment } from './socialProtocol'

const STORAGE_KEY = 'nw.v1.blossom.servers'
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const HEX64_RE = /^[0-9a-f]{64}$/

function normalizeServerUrl(input: string): string {
  const raw = input.trim()
  if (!raw) throw new Error('Enter a Blossom server URL')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Invalid Blossom server URL')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))) {
    throw new Error('Blossom servers must use HTTPS (HTTP is only allowed for localhost testing)')
  }
  url.hash = ''
  url.search = ''
  return url.toString().replace(/\/$/, '')
}

function parseDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim())
  if (!match) throw new Error('Invalid media data URL for Blossom upload')
  return { bytes: b64ToBytes(match[2]), mime: match[1].toLowerCase() }
}

export async function buildNip98AuthHeader(
  nostr: NostrService,
  input: { url: string; method: string; body?: Uint8Array; createdAt?: number },
): Promise<string> {
  if (!nostr.pubkey.value) throw new Error('No Nostr identity available')
  const tags: string[][] = [
    ['u', input.url],
    ['method', input.method.toUpperCase()],
  ]
  if (input.body && input.body.length) tags.push(['payload', bytesToHex(sha256(input.body))])
  const template: EventTemplate = {
    kind: KINDS.HTTP_AUTH,
    created_at: input.createdAt ?? nowSec(),
    tags,
    content: '',
  }
  const event = (await nostr.signTemplateAsync(template)) as Event
  if (!verifySignedEvent(event)) throw new Error('NIP-98 auth event signature is invalid')
  return `Nostr ${bytesToB64(new TextEncoder().encode(JSON.stringify(event)))}`
}

export class BlossomService {
  readonly servers = reactive<string[]>(loadStored<string[]>(STORAGE_KEY, []).filter((s) => typeof s === 'string'))
  readonly uploads = reactive<Record<string, { status: 'uploading' | 'done' | 'error'; url?: string; error?: string }>>({})

  private readonly nostr: NostrService

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  getServers(): string[] {
    return [...this.servers]
  }

  hasConfiguredServer(): boolean {
    return this.servers.length > 0
  }

  addServer(input: string): string {
    const url = normalizeServerUrl(input)
    if (this.servers.includes(url)) throw new Error('That Blossom server is already configured')
    const next = [...this.servers, url]
    this.servers.splice(0, this.servers.length, ...next)
    store(STORAGE_KEY, next)
    return url
  }

  removeServer(input: string): void {
    const raw = input.trim().replace(/\/$/, '')
    const next = this.servers.filter((s) => s !== raw)
    if (next.length === this.servers.length) return
    this.servers.splice(0, this.servers.length, ...next)
    store(STORAGE_KEY, next)
  }

  setServers(input: string[]): string[] {
    const out: string[] = []
    for (const raw of input) {
      const norm = normalizeServerUrl(raw)
      if (!out.includes(norm)) out.push(norm)
    }
    this.servers.splice(0, this.servers.length, ...out)
    store(STORAGE_KEY, out)
    return out
  }

  async uploadDataUrl(
    dataUrl: string,
    opts: { name?: string; alt?: string; mime?: string; server?: string } = {},
  ): Promise<StandardMediaAttachment> {
    const server = opts.server ? normalizeServerUrl(opts.server) : this.servers[0]
    if (!server) throw new Error('No Blossom upload server is configured')
    if (!this.nostr.pubkey.value) throw new Error('No Nostr identity available')
    const parsed = parseDataUrl(dataUrl)
    const mime = (opts.mime ?? parsed.mime).toLowerCase().split(';')[0].trim()
    const kind = mediaKindForMime(mime)
    if (!kind) throw new Error('Unsupported media MIME type for Blossom upload')
    if (parsed.bytes.length > MAX_UPLOAD_BYTES) throw new Error('Media is too large for Blossom upload (max 10 MB)')
    const digest = bytesToHex(sha256(parsed.bytes))
    const uploadUrl = `${server}/upload`
    this.uploads[digest] = { status: 'uploading' }
    try {
      const authorization = await buildNip98AuthHeader(this.nostr, {
        url: uploadUrl,
        method: 'PUT',
        body: parsed.bytes,
      })
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20_000)
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          Authorization: authorization,
          'Content-Type': mime,
          'X-SHA-256': digest,
        },
        body: parsed.bytes as BodyInit,
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`Blossom upload failed (HTTP ${res.status})${text ? `: ${text.slice(0, 160)}` : ''}`)
      }
      let responseUrl = ''
      let responseSha = digest
      try {
        const body = (await res.json()) as Record<string, unknown>
        if (typeof body.url === 'string' && /^https?:\/\//i.test(body.url)) responseUrl = body.url
        if (typeof body.sha256 === 'string' && HEX64_RE.test(body.sha256.toLowerCase())) responseSha = body.sha256.toLowerCase()
        const descriptor = body.descriptor && typeof body.descriptor === 'object' ? (body.descriptor as Record<string, unknown>) : null
        if (!responseUrl && descriptor && typeof descriptor.url === 'string' && /^https?:\/\//i.test(descriptor.url)) {
          responseUrl = descriptor.url
        }
      } catch {
        /* some servers return empty/plain responses; use canonical hash URL */
      }
      if (responseSha !== digest) throw new Error('Blossom server returned a conflicting SHA-256 hash')
      if (!responseUrl) responseUrl = `${server}/${digest}`
      const parsedUrl = new URL(responseUrl)
      if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1'))) {
        throw new Error('Blossom server returned an unsafe media URL')
      }
      this.uploads[digest] = { status: 'done', url: responseUrl }
      return {
        url: responseUrl,
        type: kind,
        mime,
        source: 'imeta',
        sha256: digest,
        ...(opts.alt ? { alt: opts.alt.slice(0, 300) } : {}),
      }
    } catch (err) {
      this.uploads[digest] = { status: 'error', error: (err as Error)?.message ?? 'Upload failed' }
      throw err
    }
  }

  async uploadFile(file: File, opts: { alt?: string; server?: string } = {}): Promise<StandardMediaAttachment> {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
      reader.readAsDataURL(file)
    })
    return await this.uploadDataUrl(dataUrl, { ...opts, name: file.name, mime: file.type })
  }
}

export const blossomService = new BlossomService(defaultNostr)
