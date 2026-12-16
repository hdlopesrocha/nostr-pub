<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { MessageSquare, Send } from '@lucide/vue'
import type { ChatMessage } from '../lib/types'

const props = withDefaults(
  defineProps<{
    messages: ChatMessage[]
    disabled?: boolean
    disabledReason?: string
    placeholder?: string
  }>(),
  { disabled: false, disabledReason: '', placeholder: 'Write a message…' },
)

const emit = defineEmits<{ (e: 'send', text: string): void }>()

const draft = ref('')
const scrollEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function initial(name: string): string {
  const trimmed = name.trim()
  return trimmed ? trimmed[0].toUpperCase() : '?'
}

const avatarPalette = [
  'linear-gradient(135deg,#8b7cff,#5b8cff)',
  'linear-gradient(135deg,#22d3ee,#3b82f6)',
  'linear-gradient(135deg,#34d399,#0ea5e9)',
  'linear-gradient(135deg,#fbbf24,#f97316)',
  'linear-gradient(135deg,#fb7185,#a855f7)',
  'linear-gradient(135deg,#a78bfa,#ec4899)',
]

function avatarBg(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return avatarPalette[hash % avatarPalette.length]
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  const el = scrollEl.value
  if (el) el.scrollTop = el.scrollHeight
}

function autoGrow(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(110, el.scrollHeight)}px`
}

function submit(): void {
  if (props.disabled) return
  const text = draft.value.trim()
  if (!text) return
  emit('send', text)
  draft.value = ''
  void nextTick(autoGrow)
}

watch(
  () => props.messages.length,
  () => {
    void scrollToBottom()
  },
)

onMounted(() => {
  void scrollToBottom()
})
</script>

<template>
  <section class="chat panel">
    <header class="chat-head">
      <span class="chat-title"><MessageSquare :size="16" /> Chat</span>
      <span class="chat-count">{{ messages.filter((m) => !m.system).length }}</span>
    </header>

    <div ref="scrollEl" class="chat-messages">
      <div v-if="!messages.length" class="chat-empty">
        <MessageSquare :size="20" />
        <span>No messages yet. Say hello!</span>
      </div>
      <template v-for="m in messages" :key="m.id">
        <div v-if="m.system" class="chat-system">
          <span>{{ m.text }}</span>
        </div>
        <div v-else class="chat-row" :class="{ self: m.self }">
          <span v-if="!m.self" class="chat-avatar" :style="{ background: avatarBg(m.from) }">{{ initial(m.from) }}</span>
          <div class="chat-bubble-wrap">
            <div class="chat-meta">
              <span class="chat-from">{{ m.self ? 'You' : m.from }}</span>
              <span class="chat-time">{{ formatTime(m.ts) }}</span>
            </div>
            <div class="chat-bubble">{{ m.text }}</div>
          </div>
        </div>
      </template>
    </div>

    <form class="chat-form" @submit.prevent="submit">
      <textarea
        ref="inputEl"
        v-model="draft"
        class="chat-input"
        rows="1"
        maxlength="4000"
        :placeholder="disabled ? disabledReason || 'Chat is unavailable' : placeholder"
        :disabled="disabled"
        @input="autoGrow"
        @keydown.enter.exact.prevent="submit"
      ></textarea>
      <button
        type="submit"
        class="btn btn-primary btn-icon chat-send"
        :disabled="disabled || !draft.trim()"
        aria-label="Send message"
      >
        <Send :size="17" />
      </button>
    </form>
    <p v-if="disabled && disabledReason" class="chat-note">{{ disabledReason }}</p>
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-height: 280px;
  flex: 1;
  overflow: hidden;
}
.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
  flex: none;
}
.chat-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
}
.chat-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 7px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}
.chat-messages {
  flex: 1;
  min-height: 160px;
  overflow-y: auto;
  padding: 14px 14px 8px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  scroll-behavior: smooth;
}
.chat-empty {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 10px;
  color: var(--faint);
  font-size: 12.5px;
  text-align: center;
}
.chat-system {
  display: flex;
  justify-content: center;
  text-align: center;
}
.chat-system span {
  max-width: 92%;
  padding: 4px 10px;
  border-radius: 99px;
  background: rgba(148, 163, 184, 0.08);
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.45;
}
.chat-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 92%;
}
.chat-row.self {
  align-self: flex-end;
  flex-direction: row-reverse;
}
.chat-avatar {
  flex: none;
  width: 26px;
  height: 26px;
  margin-top: 16px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 700;
  color: #06111f;
}
.chat-bubble-wrap {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.chat-row.self .chat-bubble-wrap {
  align-items: flex-end;
}
.chat-meta {
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 0 3px;
  font-size: 11px;
}
.chat-from {
  font-weight: 700;
  color: var(--text-soft);
}
.chat-time {
  color: var(--faint);
}
.chat-bubble {
  padding: 8px 11px;
  border-radius: 13px;
  border-top-left-radius: 4px;
  background: rgba(148, 163, 184, 0.11);
  border: 1px solid rgba(148, 163, 184, 0.1);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
.chat-row.self .chat-bubble {
  border-top-left-radius: 13px;
  border-top-right-radius: 4px;
  background: linear-gradient(135deg, rgba(139, 124, 255, 0.28), rgba(34, 211, 238, 0.18));
  border-color: rgba(139, 124, 255, 0.3);
  color: #f2f0ff;
  text-align: left;
}
.chat-form {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border);
  flex: none;
}
.chat-input {
  flex: 1;
  min-height: 40px;
  max-height: 110px;
  resize: none;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: rgba(6, 10, 19, 0.65);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.45;
  outline: none;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}
.chat-input:focus {
  border-color: rgba(139, 124, 255, 0.7);
  box-shadow: 0 0 0 3px rgba(139, 124, 255, 0.16);
}
.chat-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.chat-input::placeholder {
  color: var(--faint);
}
.chat-send {
  flex: none;
  border-radius: 12px;
}
.chat-note {
  padding: 0 14px 11px;
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.4;
  flex: none;
}
</style>
