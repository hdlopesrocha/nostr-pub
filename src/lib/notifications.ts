/** In-app, non-blocking notification center backed by localStorage. */
import { computed, ref } from 'vue'

export type NotificationKind = 'discussion' | 'speaking' | 'moderation' | 'donation' | 'order' | 'dating' | 'game'

export interface AppNotification {
  id: string
  ts: number
  kind: NotificationKind
  title: string
  body: string
  href?: string
  read: boolean
}

const STORAGE_KEY = 'nw.v1.notifications.v1'
const MAX_NOTIFICATIONS = 80
const seen = new Set<string>()

function load(): AppNotification[] {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is AppNotification => {
        if (!item || typeof item !== 'object') return false
        const rec = item as Record<string, unknown>
        return (typeof rec.id === 'string' && typeof rec.title === 'string' && typeof rec.body === 'string' && typeof rec.ts === 'number' && ['discussion', 'speaking', 'moderation', 'donation', 'order', 'dating', 'game'].includes(String(rec.kind))) as boolean
      })
      .slice(0, MAX_NOTIFICATIONS)
  } catch {
    return []
  }
}

export const notifications = ref<AppNotification[]>(load())
export const unreadNotifications = computed(() => notifications.value.filter((n) => !n.read).length)

function persist(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(notifications.value.slice(0, MAX_NOTIFICATIONS)))
  } catch {
    /* storage unavailable */
  }
}

export function pushNotification(input: Omit<AppNotification, 'id' | 'ts' | 'read'> & { id?: string; ts?: number; manager?: string }): AppNotification | null {
  if (input.id && notifications.value.some((item) => item.id === input.id)) return null
  const key = `${input.manager ?? 'default'}:${input.id ?? `${input.kind}:${input.title}:${input.body}`}`
  if (seen.has(key)) return null
  seen.add(key)
  if (seen.size > 500) {
    const first = seen.values().next().value
    if (first !== undefined) seen.delete(first)
  }
  const item: AppNotification = {
    id: input.id ?? `ntf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    ts: input.ts ?? Date.now(),
    kind: input.kind,
    title: input.title.slice(0, 120),
    body: input.body.slice(0, 400),
    ...(input.href ? { href: input.href } : {}),
    read: false,
  }
  notifications.value = [item, ...notifications.value].slice(0, MAX_NOTIFICATIONS)
  persist()
  return item
}

export function markNotificationsRead(): void {
  if (!unreadNotifications.value) return
  notifications.value = notifications.value.map((item) => ({ ...item, read: true }))
  persist()
}

export function markNotificationRead(id: string): void {
  notifications.value = notifications.value.map((item) => (item.id === id ? { ...item, read: true } : item))
  persist()
}

export function clearNotifications(): void {
  notifications.value = []
  persist()
}

/** Test helper to reset module-level de-duplication and persisted state. */
export function resetNotificationsForTests(): void {
  seen.clear()
  notifications.value = []
}
