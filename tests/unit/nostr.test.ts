import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools'
import { NostrService } from '../../src/lib/nostr'
import { KINDS } from '../../src/lib/protocol'

class FakeStorage {
  private map = new Map<string, string>()

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }

  removeItem(key: string): void {
    this.map.delete(key)
  }

  clear(): void {
    this.map.clear()
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }

  get length(): number {
    return this.map.size
  }
}

const previousStorage = (globalThis as { localStorage?: unknown }).localStorage

beforeEach(() => {
  ;(globalThis as { localStorage?: unknown }).localStorage = new FakeStorage()
})

afterEach(() => {
  if (previousStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = previousStorage
})

describe('NostrService hashtag default and migration', () => {
  it('defaults to the nostr-pub app hashtag', () => {
    const service = new NostrService()
    service.init()
    expect(service.hashtag.value).toBe('nostr-pub')
    expect(service.getConfig().hashtag).toBe('nostr-pub')
  })

  it('migrates the legacy default hashtag stored in localStorage', () => {
    localStorage.setItem('nw.v1.hashtag', JSON.stringify('nostr-webrtc'))
    const service = new NostrService()
    service.init()
    expect(service.hashtag.value).toBe('nostr-pub')
    expect(localStorage.getItem('nw.v1.hashtag')).toBe(JSON.stringify('nostr-pub'))
  })

  it('keeps explicit custom hashtags', () => {
    localStorage.setItem('nw.v1.hashtag', JSON.stringify('my-room'))
    const service = new NostrService()
    service.init()
    expect(service.hashtag.value).toBe('my-room')
    expect(localStorage.getItem('nw.v1.hashtag')).toBe(JSON.stringify('my-room'))
  })
})

describe('NostrService NIP-49, NIP-07 and relay routing', () => {
  it('exports and imports NIP-49 encrypted keys only on explicit calls, preserving local identity and never logging key material', () => {
    const service = new NostrService()
    service.init()
    const pk = service.pubkey.value
    const nsec = service.exportNsec()
    const secretHex = service.getSecretKeyHex()
    expect(nsec).toMatch(/^nsec1/)
    const ncryptsec = service.exportNcryptsec('correct horse battery staple', 12)
    expect(ncryptsec).toMatch(/^ncryptsec1/)
    expect(ncryptsec).not.toContain(secretHex)
    expect(ncryptsec).not.toContain(nsec.slice(4, 24))
    // Export/import logging must never include the secret key or ncryptsec material.
    const logged = service.logs.value.map((l) => `${l.scope} ${l.text}`).join('\n')
    expect(logged).not.toContain(secretHex)
    expect(logged).not.toContain(nsec)
    expect(logged).not.toContain(ncryptsec)

    // Importing into a fresh service restores the same identity.
    localStorage.removeItem('nw.v1.secretKey')
    const restored = new NostrService()
    restored.init()
    expect(restored.pubkey.value).not.toBe(pk)
    restored.importNcryptsec(ncryptsec, 'correct horse battery staple')
    expect(restored.pubkey.value).toBe(pk)
    expect(restored.getSecretKeyHex()).toBe(secretHex)
    // Wrong password fails without changing the current identity.
    expect(() => restored.importNcryptsec(ncryptsec, 'wrong password')).toThrow(/Could not decrypt key/)
    expect(restored.pubkey.value).toBe(pk)
    expect(restored.logs.value.map((l) => l.text).join('\n')).not.toContain(secretHex)
  })

  it('supports NIP-07 asynchronously for public events and signing NIP-42 auth, while preserving the local key for switching back', async () => {
    const local = new NostrService()
    local.init()
    const localPk = local.pubkey.value
    const extSk = generateSecretKey()
    const extPk = getPublicKey(extSk)
    const previousWindow = (globalThis as { window?: unknown }).window
    let signCalls = 0
    const fakeWindow = {
      nostr: {
        getPublicKey: async () => extPk,
        signEvent: async (template: any) => {
          signCalls++
          return finalizeEvent(template, extSk)
        },
      },
    }
    ;(globalThis as { window?: unknown }).window = fakeWindow
    try {
      const connection = await local.connectNip07()
      expect(connection).toEqual({ pubkey: extPk, npub: local.npub.value })
      expect(local.signerKind.value).toBe('nip07')
      expect(local.pubkey.value).toBe(extPk)
      expect(local.getSecretKeyHex()).toBe('')
      // Local nsec export is disabled while a remote signer is active.
      expect(() => local.exportNsec()).toThrow(/local identity signer/)
      const signed = await local.signTemplateAsync({ kind: 1, created_at: 100, tags: [], content: 'signed via nip07' })
      expect(verifyEvent(signed)).toBe(true)
      expect(signed.pubkey).toBe(extPk)
      expect(signCalls).toBe(1)
      const auth = await local.signRelayAuth('wss://relay.example', 'challenge-123', 200)
      expect(auth.kind).toBe(KINDS.AUTH)
      expect(auth.tags).toContainEqual(['relay', 'wss://relay.example'])
      expect(auth.tags).toContainEqual(['challenge', 'challenge-123'])
      expect(local.relayStates['wss://relay.example']?.authRequired).toBe(true)
      expect(local.relayStates['wss://relay.example']?.authenticated).toBe(true)
      // A signer that changes pubkey after connection is rejected.
      fakeWindow.nostr.signEvent = async (template: any) => finalizeEvent(template, generateSecretKey())
      await expect(local.signTemplateAsync({ kind: 1, created_at: 101, tags: [], content: 'x' })).rejects.toThrow(/public key changed/)
      // Disconnecting restores the local identity and signer.
      local.disconnectNip07()
      expect(local.signerKind.value).toBe('local')
      expect(local.pubkey.value).toBe(localPk)
      local.logs.value.forEach((entry) => {
        expect(entry.text).not.toContain(local.getSecretKeyHex())
      })
    } finally {
      if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previousWindow
    }
  })

  it('persists per-relay read/write/enabled permissions and routes reads and writes accordingly', () => {
    const service = new NostrService()
    service.init()
    service.setRelays([
      'wss://read.example',
      'wss://write.example',
      'wss://both.example',
      'wss://disabled.example',
    ])
    service.updateRelayConfig('wss://read.example', { write: false })
    service.updateRelayConfig('wss://write.example', { read: false })
    service.updateRelayConfig('wss://disabled.example', { enabled: false })
    expect(service.readRelayUrls()).toEqual(['wss://read.example', 'wss://both.example'])
    expect(service.writeRelayUrls()).toEqual(['wss://write.example', 'wss://both.example'])
    expect(service.readRelayUrls(['wss://extra.example'])).toContain('wss://extra.example')
    // Reload from storage keeps permissions.
    const reloaded = new NostrService()
    reloaded.init()
    expect(reloaded.getRelayConfigs().find((c) => c.url === 'wss://read.example')).toEqual({
      url: 'wss://read.example',
      read: true,
      write: false,
      enabled: true,
    })
    expect(reloaded.readRelayUrls()).toEqual(['wss://read.example', 'wss://both.example'])
    // Updating disables reads immediately; disabling all read relays falls back to configured relay list.
    service.updateRelayConfig('wss://both.example', { read: false })
    expect(service.readRelayUrls()).toEqual(['wss://read.example'])
  })
})
