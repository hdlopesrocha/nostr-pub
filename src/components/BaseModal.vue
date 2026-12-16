<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { X } from '@lucide/vue'

const props = defineProps<{
  title: string
  subtitle?: string
  size?: 'md' | 'lg' | 'xl'
  closeDisabled?: boolean
}>()

const emit = defineEmits<{ (e: 'close'): void }>()

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Escape' && !props.closeDisabled) emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  const prev = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  ;(document.body as HTMLElement & { dataset: DOMStringMap }).dataset.prevOverflow = prev
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.body.style.overflow = (document.body as HTMLElement & { dataset: DOMStringMap }).dataset.prevOverflow ?? ''
})
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @mousedown.self="!closeDisabled && emit('close')">
      <div class="modal" :class="`modal--${size ?? 'md'}`" role="dialog" aria-modal="true" :aria-label="title">
        <header class="modal-head">
          <div class="modal-head-text">
            <h2 class="modal-title">{{ title }}</h2>
            <p v-if="subtitle" class="modal-subtitle">{{ subtitle }}</p>
          </div>
          <button
            type="button"
            class="icon-btn"
            aria-label="Close dialog"
            :disabled="closeDisabled"
            @click="emit('close')"
          >
            <X :size="18" />
          </button>
        </header>
        <div class="modal-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="modal-foot">
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 5vh 16px 32px;
  overflow-y: auto;
  background: rgba(3, 6, 13, 0.72);
  backdrop-filter: blur(8px);
  animation: backdropIn 0.18s ease both;
}
.modal {
  position: relative;
  width: 100%;
  max-width: 560px;
  border-radius: 22px;
  background:
    radial-gradient(120% 90% at 0% 0%, rgba(139, 124, 255, 0.12), transparent 50%),
    linear-gradient(180deg, #101a2e 0%, #0b1322 100%);
  border: 1px solid rgba(148, 163, 184, 0.22);
  box-shadow: var(--shadow-lg);
  animation: modalIn 0.22s cubic-bezier(0.2, 0.9, 0.3, 1.05) both;
  margin: auto 0;
}
.modal--lg {
  max-width: 680px;
}
.modal--xl {
  max-width: 860px;
}
.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 22px 24px 0;
}
.modal-title {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.modal-subtitle {
  margin-top: 4px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.5;
}
.modal-body {
  padding: 18px 24px 22px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.modal-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 0 24px 22px;
  flex-wrap: wrap;
}
@keyframes backdropIn {
  from {
    opacity: 0;
  }
}
@keyframes modalIn {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.985);
  }
}
@media (max-width: 560px) {
  .modal-head {
    padding: 18px 18px 0;
  }
  .modal-body {
    padding: 14px 18px 18px;
  }
  .modal-foot {
    padding: 0 18px 18px;
  }
}
</style>
