<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from '@lucide/vue'

const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    size?: 'md' | 'lg' | 'xl'
    closeDisabled?: boolean
    closeOnBackdrop?: boolean
  }>(),
  { closeOnBackdrop: true },
)

const emit = defineEmits<{ (e: 'close'): void }>()
const modalEl = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Escape' && !props.closeDisabled) {
    emit('close')
    return
  }
  if (ev.key !== 'Tab' || !modalEl.value) return
  const focusable = [...modalEl.value.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((el) => el.offsetParent !== null || el === document.activeElement)
  if (!focusable.length) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault()
    last.focus()
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault()
    first.focus()
  }
}

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  window.addEventListener('keydown', onKey)
  const prev = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  ;(document.body as HTMLElement & { dataset: DOMStringMap }).dataset.prevOverflow = prev
  requestAnimationFrame(() => {
    if (!modalEl.value) return
    const autofocus = modalEl.value.querySelector<HTMLElement>('[autofocus]')
    if (autofocus) autofocus.focus()
    else modalEl.value.focus()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.body.style.overflow = (document.body as HTMLElement & { dataset: DOMStringMap }).dataset.prevOverflow ?? ''
  if (previousFocus && document.contains(previousFocus)) {
    try {
      previousFocus.focus()
    } catch {
      /* ignore */
    }
  }
})
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @mousedown.self="!closeDisabled && closeOnBackdrop && emit('close')">
      <div ref="modalEl" class="modal" :class="`modal--${size ?? 'md'}`" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1">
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
  background: rgba(9,9,11, 0.78);
  backdrop-filter: blur(8px);
  animation: backdropIn 0.18s ease both;
}
.modal:focus {
  outline: none;
}
.modal {
  position: relative;
  width: 100%;
  max-width: 560px;
  border-radius: 22px;
  background:
    linear-gradient(180deg, #141417 0%, #0c0c0f 100%);
  border: 1px solid rgba(255,255,255, 0.22);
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
