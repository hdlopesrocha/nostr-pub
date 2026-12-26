/** Watches app services and feeds unobtrusive in-app notifications. */
import { watch } from 'vue'
import { pushNotification } from './notifications'
import { donationService } from './donationService'
import { orderService } from './orderService'
import { audioService } from './audioService'
import { shortNpub } from './protocol'

let started = false

export function startNotificationWatchers(): void {
  if (started) return
  started = true
  // Social interactions/replies/mentions/reactions/followers/DMs/zaps are
  // handled by SocialNotificationService so the global feed does not generate
  // notifications for unrelated public notes.
  let donationBaseline = false
  const seenDonationIds = new Set<string>()
  watch(
    () => donationService.donations.value.map((d) => `${d.payload.donationId}:${d.status}`).join('|'),
    () => {
      const list = donationService.donations.value
      if (!donationBaseline) {
        donationBaseline = true
        for (const d of list) seenDonationIds.add(`${d.payload.donationId}:${d.status}`)
        return
      }
      for (const record of list) {
        if (record.status !== 'confirmed') continue
        const key = `${record.payload.donationId}:${record.status}`
        if (seenDonationIds.has(key)) continue
        seenDonationIds.add(key)
        pushNotification({
          id: `donation:${record.payload.donationId}`,
          kind: 'donation',
          title: 'Confirmed Bitcoin donation',
          body: `${record.payload.donorName} donated ${record.payload.amountSats.toLocaleString('en-US')} sats.`,
          href: '#/social',
        })
      }
    },
  )

  let ordersBaseline = false
  const seenOrderIds = new Set<string>()
  watch(
    () => orderService.orders.value.map((o) => `${o.snapshot.orderId}:${o.role}`).join('|'),
    () => {
      const list = orderService.orders.value
      if (!ordersBaseline) {
        ordersBaseline = true
        for (const o of list) seenOrderIds.add(o.snapshot.orderId)
        return
      }
      for (const order of list) {
        if (seenOrderIds.has(order.snapshot.orderId)) continue
        seenOrderIds.add(order.snapshot.orderId)
        pushNotification({
          id: `order:${order.snapshot.orderId}`,
          kind: 'order',
          title: order.role === 'seller' ? 'New shop order' : 'Order snapshot created',
          body: `${order.snapshot.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} · ${order.snapshot.totalSats.toLocaleString('en-US')} sats`,
          href: '#/orders',
        })
      }
    },
  )

  watch(
    () => audioService.activeSession.value?.state.pendingRequests.map((r) => `${r.requestId}:${r.status}`).join('|') ?? '',
    () => {
      // AudioRoomSession itself emits speaking/moderation notifications; this watcher only ensures
      // a visible unread badge updates when an audio session has pending moderation work.
      const session = audioService.activeSession.value
      if (!session) return
      if (!(session.state.myRole === 'creator' || session.state.myRole === 'moderator')) return
      for (const req of session.state.pendingRequests) {
        pushNotification({
          id: `audio-pending:${req.requestId}`,
          kind: 'speaking',
          title: 'Speaking request pending',
          body: `${shortNpub(req.requesterPubkey, 12, 4)} requested permission to speak.`,
          href: '#/social',
        })
      }
    },
  )
}
