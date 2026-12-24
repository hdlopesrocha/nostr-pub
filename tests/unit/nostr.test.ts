import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NostrService } from '../../src/lib/nostr'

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
