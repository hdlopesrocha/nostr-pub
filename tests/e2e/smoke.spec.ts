import { expect, test } from '@playwright/test'
import {
  createRoom,
  expectChat,
  expectGuestConnected,
  newClient,
  openJoinAndSubmit,
  relayEvents,
  resetRelay,
  sendChat,
  videoStats,
} from './helpers'

test('host creates a public duplex room, guest joins, media + chat flow, posts are cleaned up', async ({
  browser,
  request,
}) => {
  await resetRelay(request)
  const host = await newClient(browser)
  const guest = await newClient(browser)

  await createRoom(host.page, { title: 'Smoke room', slots: 2, hostName: 'Alice' })
  await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('2/2', { timeout: 25_000 })

  // Turn on host camera + mic so the guest should receive them.
  await host.page.locator('[data-testid="host-cam"]').click()
  await host.page.locator('[data-testid="host-mic"]').click()
  await expect(host.page.locator('.tile')).toHaveCount(1, { timeout: 15_000 })

  // Feed on the guest shows ONE card for the room, bundling its 2 open slots.
  const cards = guest.page.locator('.offer-card', { hasText: 'Smoke room' })
  await expect(cards).toHaveCount(1, { timeout: 25_000 })
  await expect(cards.first()).toContainText('Send & receive')
  await expect(cards.first()).toContainText('Public')
  await expect(cards.first()).toContainText('2 open slots')
  await expect(cards.first()).toHaveAttribute('data-slots', '2')

  await openJoinAndSubmit(guest.page, 'Smoke room', { name: 'Bob' })
  await expectGuestConnected(guest.page)
  await expect(guest.page.locator('[data-testid="guest-title"]')).toHaveText('Smoke room')

  // Host sees the guest and a replacement offer slot is published.
  await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
  await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('2/2', { timeout: 25_000 })
  await expect(host.page.locator('.tile')).toHaveCount(3, { timeout: 20_000 }) // host cam preview + guest cam + guest audio
  await expect(guest.page.locator('.tile')).toHaveCount(3, { timeout: 20_000 }) // guest cam preview + host cam + host audio

  // Video actually decodes on both sides.
  await expect
    .poll(async () => (await videoStats(guest.page)).playing, { timeout: 25_000 })
    .toBeGreaterThanOrEqual(1)
  await expect
    .poll(async () => (await videoStats(host.page)).playing, { timeout: 25_000 })
    .toBeGreaterThanOrEqual(1)

  // Chat both ways.
  await sendChat(host.page, 'hello from alice')
  await expectChat(guest.page, 'hello from alice')
  await sendChat(guest.page, 'hi alice, bob here')
  await expectChat(host.page, 'hi alice, bob here')

  // Relay storage: 2 open offers, guest's answer deleted, consumed offer deleted.
  await expect
    .poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 })
    .toBe(2)
  await expect
    .poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 })
    .toBe(0)
  await expect.poll(async () => (await relayEvents(request, 5)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
  await expect(guest.page.locator('[data-testid="guest-answer-state"]')).toHaveText('Deleted', { timeout: 15_000 })

  // Close the room: offers disappear from relay and from the guest feed.
  await host.page.locator('[data-testid="host-close"]').click()
  await expect(host.page.getByRole('button', { name: /Create a room/i }).first()).toBeVisible({ timeout: 15_000 })
  await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
  await expect
    .poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 })
    .toBe(0)

  await host.context.close()
  await guest.context.close()
})
