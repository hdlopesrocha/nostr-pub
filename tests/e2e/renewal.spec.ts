import { expect, test } from '@playwright/test'
import { createRoom, expectGuestConnected, newClient, openJoinAndSubmit, relayEvents, resetRelay } from './helpers'

const RENEW_QUERY = '?iceMs=500&renewMs=2500&offerTtl=8&answerTtl=8&answerWaitMs=7000&renegMs=6000'

function tag(ev: { tags: string[][] }, name: string): string | undefined {
  return ev.tags.find((t) => t[0] === name)?.[1]
}

test('offers renew automatically before expiry and keep the same d tag while replacing the event', async ({
  browser,
  request,
}) => {
  await resetRelay(request)
  const host = await newClient(browser, RENEW_QUERY)
  const guest = await newClient(browser, RENEW_QUERY)

  await createRoom(host.page, { title: 'Renewing room', slots: 1, hostName: 'Alice' })
  await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })

  const first = await relayEvents(request, 30069)
  expect(first.length).toBe(1)
  const firstEv = first[0]
  const offerId = tag(firstEv, 'd')
  const firstCreated = firstEv.created_at
  const firstExpiry = Number(tag(firstEv, 'expiration'))
  expect(offerId).toBeTruthy()
  expect(firstEv.kind).toBe(30069)
  expect(firstExpiry - firstCreated).toBeGreaterThanOrEqual(7)
  expect(firstExpiry - firstCreated).toBeLessThanOrEqual(9)

  // Wait for the periodic renewal: same address (d), new event id, newer created_at & expiration.
  await expect
    .poll(async () => (await relayEvents(request, 30069))[0]?.id, { timeout: 10_000, intervals: [250] })
    .not.toBe(firstEv.id)
  const second = await relayEvents(request, 30069)
  expect(second.length).toBe(1)
  const secondEv = second[0]
  expect(tag(secondEv, 'd')).toBe(offerId)
  expect(secondEv.pubkey).toBe(firstEv.pubkey)
  expect(secondEv.created_at).toBeGreaterThan(firstCreated)
  expect(Number(tag(secondEv, 'expiration'))).toBeGreaterThan(firstExpiry)
  expect(secondEv.content).toBe(firstEv.content) // same SDP payload, only timestamps/tags changed
  await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1')

  // Guest can still join after renewals; consumed slot is deleted and re-issued.
  await openJoinAndSubmit(guest.page, 'Renewing room', { name: 'Bob', mic: false, cam: false })
  await expectGuestConnected(guest.page)
  await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
  await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
  const afterJoin = await relayEvents(request, 30069)
  expect(afterJoin.length).toBe(1)
  expect(tag(afterJoin[0], 'd')).not.toBe(offerId) // replacement offer has a fresh slot id
  expect(tag(afterJoin[0], 'd')).toContain('-s2')
  await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)

  // Renewal continues while the guest is connected and the call survives it.
  const beforeRenew = afterJoin[0]
  await expect
    .poll(async () => (await relayEvents(request, 30069))[0]?.id, { timeout: 10_000, intervals: [250] })
    .not.toBe(beforeRenew.id)
  const renewed = await relayEvents(request, 30069)
  expect(renewed.length).toBe(1)
  expect(renewed[0].created_at).toBeGreaterThanOrEqual(beforeRenew.created_at)
  expect(tag(renewed[0], 'd')).toBe(tag(beforeRenew, 'd'))
  await expect(guest.page.locator('[data-testid="guest-status"]')).toContainText('Connected')
  await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1')

  // Abandoned offers expire on relays (NIP-40) even without a deletion request.
  await host.page.locator('[data-testid="host-close"]').click()
  await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)

  await host.context.close()
  await guest.context.close()
})

test('expired offers disappear from the feed and cannot be joined', async ({ browser, request }) => {
  await resetRelay(request)
  // Short TTL and very long renewal so the offer expires by itself.
  const host = await newClient(browser, '?iceMs=400&renewMs=600000&offerTtl=5&answerTtl=6&answerWaitMs=5000&renegMs=5000')
  const guest = await newClient(browser, '?iceMs=400&renewMs=600000&offerTtl=5&answerTtl=6&answerWaitMs=5000&renegMs=5000')

  await createRoom(host.page, { title: 'Ephemeral offer', slots: 1, hostName: 'Alice' })
  await expect(guest.page.locator('.offer-card', { hasText: 'Ephemeral offer' })).toBeVisible({ timeout: 25_000 })

  // NIP-40: relay prunes expired events; client feed hides them even before that.
  await expect
    .poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000, intervals: [300] })
    .toBe(0)
  await expect(guest.page.locator('.offer-card', { hasText: 'Ephemeral offer' })).toHaveCount(0, { timeout: 15_000 })

  await host.context.close()
  await guest.context.close()
})
