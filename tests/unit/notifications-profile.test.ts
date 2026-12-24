import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  clearNotifications,
  markNotificationRead,
  markNotificationsRead,
  notifications,
  pushNotification,
  resetNotificationsForTests,
  unreadNotifications,
} from '../../src/lib/notifications'
import { ProfileService, parseProfileMetadata } from '../../src/lib/profileService'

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
  resetNotificationsForTests()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
})

describe('in-app notifications', () => {
  it('deduplicates by manager/id, tracks unread count, marks read and clears', () => {
    const first = pushNotification({ id: 'req:1', kind: 'speaking', title: 'Request to speak', body: 'Alice asked to speak', href: '#/social' })
    expect(first).not.toBeNull()
    expect(unreadNotifications.value).toBe(1)
    // Duplicate for the same event/request is dropped.
    expect(pushNotification({ id: 'req:1', kind: 'speaking', title: 'Request to speak', body: 'duplicate' })).toBeNull()
    expect(notifications.value).toHaveLength(1)
    pushNotification({ id: 'donation:1', kind: 'donation', title: 'Confirmed donation', body: '1,000 sats' })
    pushNotification({ id: 'order:1', kind: 'order', title: 'New shop order', body: 'Hoodie' })
    expect(notifications.value).toHaveLength(3)
    expect(unreadNotifications.value).toBe(3)
    markNotificationRead(notifications.value[0].id)
    expect(unreadNotifications.value).toBe(2)
    markNotificationsRead()
    expect(unreadNotifications.value).toBe(0)
    clearNotifications()
    expect(notifications.value).toHaveLength(0)
  })
})

describe('kind-0 profile metadata parsing', () => {
  it('accepts valid signed metadata with sanitized fields and rejects tampered/unsafe events', () => {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const event = finalizeEvent(
      {
        kind: 0,
        created_at: 1_700_000_000,
        tags: [],
        content: JSON.stringify({
          name: 'alice',
          display_name: 'Alice 🍻',
          about: 'Pub regular\nwith newline',
          picture: 'https://example.com/alice.png',
          nip05: 'alice@example.com',
        }),
      },
      sk,
    )
    expect(parseProfileMetadata(event)).toMatchObject({
      pubkey: pk,
      name: 'alice',
      displayName: 'Alice 🍻',
      about: 'Pub regular with newline',
      picture: 'https://example.com/alice.png',
      nip05: 'alice@example.com',
    })
    // javascript: or non-http picture URLs are stripped.
    const unsafe = finalizeEvent({ kind: 0, created_at: 1, tags: [], content: JSON.stringify({ name: 'bad', picture: 'javascript:alert(1)' }) }, sk)
    expect(parseProfileMetadata(unsafe)?.picture).toBe('')
    // Wrong kind or tampered signature rejected.
    expect(parseProfileMetadata({ ...event, kind: 1 })).toBeNull()
    expect(parseProfileMetadata({ ...event, content: '{"name":"evil"}' })).toBeNull()
  })
})

describe('ProfileService publishing', () => {
  it('publishes signed kind-0 metadata and updates the local profile cache', async () => {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const published: any[] = []
    const fake: any = {
      pubkey: { value: pk },
      npub: { value: `npub1${pk.slice(0, 12)}` },
      sign: (template: any) => finalizeEvent(template, sk),
      publishSigned: async (event: any) => {
        if (!event || event.kind !== 0) throw new Error('bad event')
        published.push(event)
        return { ok: 1, total: 1 }
      },
      fetchEvents: async () => [],
      log: () => {},
    }
    const service = new ProfileService(fake)
    const profile = await service.publishProfile({
      name: 'alice',
      displayName: 'Alice 🍻',
      about: 'Pub regular',
      picture: 'javascript:alert(1)',
      nip05: 'alice@example.com',
    })
    expect(published).toHaveLength(1)
    expect(published[0].kind).toBe(0)
    expect(JSON.parse(published[0].content)).toMatchObject({ name: 'alice', display_name: 'Alice 🍻', about: 'Pub regular' })
    expect(JSON.parse(published[0].content).picture).toBeUndefined()
    expect(profile).toMatchObject({ pubkey: pk, name: 'alice', displayName: 'Alice 🍻', picture: '' })
    expect(service.displayName(pk)).toBe('Alice 🍻')
    await expect(service.publishProfile({ name: ' ', displayName: '' })).rejects.toThrow('profile name')
  })
})
