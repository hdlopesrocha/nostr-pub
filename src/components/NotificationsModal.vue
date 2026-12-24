<script setup lang="ts">
import { onMounted } from 'vue'
import { Bell, Bitcoin, Heart, MessageSquare, Package, Scale, Trash2, Users, X } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import {
  clearNotifications,
  markNotificationRead,
  markNotificationsRead,
  notifications,
  type NotificationKind,
} from '../lib/notifications'

const emit = defineEmits<{ (e: 'close'): void }>()

function iconFor(kind: NotificationKind): unknown {
  if (kind === 'speaking' || kind === 'moderation') return Users
  if (kind === 'donation') return Bitcoin
  if (kind === 'order') return Package
  if (kind === 'dating') return Heart
  return MessageSquare
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function open(item: (typeof notifications.value)[number]): void {
  markNotificationRead(item.id)
  if (item.href) {
    location.hash = item.href.replace(/^#/, '')
    emit('close')
  }
}

onMounted(() => {
  markNotificationsRead()
})
</script>

<template>
  <BaseModal title="Notifications" subtitle="Quiet updates from your discussions, audio rooms, Dating matches/messages/moderation, donations and shop orders." size="lg" @close="emit('close')">
    <div class="notif-head">
      <span class="badge"><Bell :size="11" /> {{ notifications.length }} recent</span>
      <button v-if="notifications.length" type="button" class="btn btn-ghost btn-sm" @click="clearNotifications">
        <Trash2 :size="13" /> Clear all
      </button>
    </div>
    <div v-if="!notifications.length" class="empty-notif">
      <Bell :size="24" />
      <strong>Nothing new right now</strong>
      <p class="muted small">Speaking requests, replies, Dating likes/matches/messages/moderation updates, confirmed donations and shop updates will appear here.</p>
    </div>
    <ul v-else class="notif-list">
      <li v-for="item in notifications" :key="item.id" class="notif-item" :class="{ unread: !item.read }">
        <span class="notif-icon"><component :is="iconFor(item.kind)" :size="15" /></span>
        <div class="notif-copy">
          <strong>{{ item.title }}</strong>
          <p>{{ item.body }}</p>
          <span class="muted small">{{ formatWhen(item.ts) }}</span>
        </div>
        <button v-if="item.href" type="button" class="btn btn-ghost btn-sm" @click="open(item)">Open</button>
        <button v-else type="button" class="icon-btn" aria-label="Dismiss notification" @click="markNotificationRead(item.id)">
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
