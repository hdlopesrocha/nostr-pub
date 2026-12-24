<script setup lang="ts">
import { CircleCheck, CircleX, Info, TriangleExclamationPoint, X } from '@lucide/vue'
import { dismissToast, toasts } from '../lib/ui'

const icons = {
  info: Info,
  success: CircleCheck,
  error: CircleX,
  warning: TriangleExclamationPoint,
} as const
</script>

<template>
  <Teleport to="body">
    <div class="toast-host" aria-live="polite">
      <TransitionGroup name="toast">
        <div v-for="t in toasts" :key="t.id" class="toast" :class="`toast--${t.type}`">
          <component :is="icons[t.type]" :size="17" class="toast-icon" />
          <span class="toast-text">{{ t.message }}</span>
          <button type="button" class="icon-btn toast-close" aria-label="Dismiss" @click="dismissToast(t.id)">
            <X :size="14" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-host {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(380px, calc(100vw - 32px));
  pointer-events: none;
}
.toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 10px 11px 13px;
  border-radius: 13px;
  background: rgba(13, 21, 38, 0.96);
  border: 1px solid var(--border-strong);
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(12px);
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-soft);
}
.toast-icon {
  flex: none;
  margin-top: 1px;
}
.toast--info .toast-icon {
  color: var(--cyan);
}
.toast--success {
  border-color: rgba(143, 184, 138, 0.35);
}
.toast--success .toast-icon {
  color: var(--green);
}
.toast--error {
  border-color: rgba(217, 122, 108, 0.4);
}
.toast--error .toast-icon {
  color: var(--red);
}
.toast--warning {
  border-color: rgba(224, 179, 109, 0.35);
}
.toast--warning .toast-icon {
  color: var(--amber);
}
.toast-text {
  flex: 1;
  min-width: 0;
  word-break: break-word;
}
.toast-close {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 7px;
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.22s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}
</style>
