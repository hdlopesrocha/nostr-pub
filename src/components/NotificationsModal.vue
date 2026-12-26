<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Bell, Bitcoin, Gamepad2, Heart, MessageSquare, Package, Scale, Trash2, UserPlus, Users, X, Zap } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { profileHref } from '../lib/profileNavigation'
import {
  clearNotifications,
  markNotificationRead,
  markNotificationsRead,
  notifications,
  type NotificationKind,
} from '../lib/notifications'
import { socialNotificationService, type SocialNotificationType } from '../lib/socialNotificationService'

const emit = defineEmits<{ (e: 'close'): void }>()

interface UnifiedNotification {
  id: string
  ts: number
  kind: NotificationKind | 'social'
  title: string
  body: string
  href?: string
  read: boolean
  social?: boolean
  socialType?: SocialNotificationType
  actorPubkey?: string | null
}

const combined = computed<UnifiedNotification[]>(() => {
  const base: UnifiedNotification[] = notifications.value.map((item) => ({
    id: item.id,
    ts: item.ts,
    kind: item.kind,
    title: item.title,
    body: item.body,
    ...(item.href ? { href: item.href } : {}),
    read: item.read,
  }))
  const social: UnifiedNotification[] = socialNotificationService.visibleItems.map((item) => ({
    id: item.id,
    ts: item.createdAt,
    kind: 'social',
    title: socialNotificationService.profileLabel(item.actorPubkey),
    body: item.preview,
    ...(item.href ? { href: item.href } : {}),
    read: item.read,
    social: true,
    socialType: item.type,
    actorPubkey: item.actorPubkey,
  }))
  return [...base, ...social].sort((a, b) => b.ts - a.ts)
})

function iconFor(item: UnifiedNotification): unknown {
  if (item.social) {
    if (item.socialType === 'follow') return UserPlus
    if (item.socialType === 'zap') return Zap
    if (item.socialType === 'reaction') return Heart
  }
  if (item.kind === 'speaking' || item.kind === 'moderation') return Users
  if (item.kind === 'donation') return Bitcoin
  if (item.kind === 'order') return Package
  if (item.kind === 'dating') return Heart
  if (item.kind === 'game') return Gamepad2
  return MessageSquare
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function open(item: UnifiedNotification): void {
  if (item.social) socialNotificationService.markRead(item.id)
  else markNotificationRead(item.id)
  if (item.href) {
    location.hash = item.href.replace(/^#/, '')
    emit('close')
  }
}

function clearAll(): void {
  clearNotifications()
  socialNotificationService.clear()
}

function markOne(item: UnifiedNotification): void {
  if (item.social) socialNotificationService.markRead(item.id)
  else markNotificationRead(item.id)
}

function openActorProfile(item: UnifiedNotification): void {
  markOne(item)
  emit('close')
}

onMounted(() => {
  markNotificationsRead()
  socialNotificationService.markAllRead()
})
</script>

<template>
  <BaseModal title="Notifications" subtitle="Social replies/mentions/reactions/reposts/follows/DMs/zaps plus Games, audio rooms, Dating, donations and shop orders." size="lg" @close="emit('close')">
    <div class="notif-head">
      <span class="badge"><Bell :size="11" /> {{ combined.length }} recent</span>
      <button v-if="combined.length" type="button" class="btn btn-ghost btn-sm" @click="clearAll">
        <Trash2 :size="13" /> Clear all
      </button>
    </div>
    <div v-if="!combined.length" class="empty-notif">
      <Bell :size="24" />
      <strong>Nothing new right now</strong>
      <p class="muted small">Replies, mentions, reactions, reposts, followers, private messages, zaps, game invitations/turns/results, audio requests, Dating updates, confirmed donations and shop orders appear here.</p>
    </div>
    <ul v-else class="notif-list">
      <li v-for="item in combined" :key="item.id" class="notif-item" :class="{ unread: !item.read }" :data-notification-type="item.social ? item.socialType : item.kind">
        <span class="notif-icon"><component :is="iconFor(item)" :size="15" /></span>
        <div class="notif-copy">
          <strong>{{ item.title }}</strong>
          <p>{{ item.body }}</p>
          <span class="muted small">{{ formatWhen(item.ts) }}</span>
        </div>
        <a v-if="item.actorPubkey" class="btn btn-ghost btn-sm" :href="profileHref(item.actorPubkey)" data-testid="notification-profile-link" @click="openActorProfile(item)">Profile</a>
        <button v-if="item.href" type="button" class="btn btn-ghost btn-sm" @click="open(item)">Open</button>
        <button v-else type="button" class="icon-btn" aria-label="Dismiss notification" @click="markOne(item)">
          <X :size="14" />
        </button>
      </li>
    </ul>
  </BaseModal>
</template>

<style scoped>
.notif-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.empty-notif { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 26px 12px; text-align: center; color: var(--faint); }
.empty-notif strong { color: var(--text); }
.notif-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.notif-item { display: flex; align-items: flex-start; gap: 9px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); }
.notif-item.unread { border-color: rgba(255,255,255,0.35); background: rgba(255,255,255,0.055); }
.notif-icon { width: 32px; height: 32px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; background: var(--accent-soft); color: var(--amber); flex: none; }
.notif-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.notif-copy strong { font-size: 13px; }
.notif-copy p { font-size: 12px; color: var(--text-soft); line-height: 1.45; }
.muted { color: var(--faint); }
.small { font-size: 11px; }
</style>
