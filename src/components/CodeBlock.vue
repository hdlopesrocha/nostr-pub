<script setup lang="ts">
import { ref } from 'vue'
import { Check, Copy } from '@lucide/vue'

const props = withDefaults(
  defineProps<{
    code: string
    language?: string
    title?: string
  }>(),
  { language: 'text', title: '' },
)

const copied = ref(false)
let timer: number | null = null

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.code)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = props.code
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand('copy')
    } catch {
      /* ignore */
    }
    ta.remove()
  }
  copied.value = true
  if (timer !== null) window.clearTimeout(timer)
  timer = window.setTimeout(() => (copied.value = false), 1600)
}
</script>

<template>
  <div class="code-block">
    <div class="code-head">
      <span class="code-title">
        <span class="code-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        {{ title || language }}
      </span>
      <button type="button" class="code-copy" :aria-label="copied ? 'Copied' : 'Copy code'" @click="copy">
        <component :is="copied ? Check : Copy" :size="14" />
        <span>{{ copied ? 'Copied' : 'Copy' }}</span>
      </button>
    </div>
    <pre class="code-body"><code>{{ code }}</code></pre>
  </div>
</template>

<style scoped>
.code-block {
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(5, 9, 17, 0.82);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}
.code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 8px 7px 13px;
  border-bottom: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.05);
}
.code-title {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--muted);
  letter-spacing: 0.02em;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.code-dots {
  display: inline-flex;
  gap: 4px;
  flex: none;
}
.code-dots i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(148, 163, 184, 0.28);
}
.code-dots i:nth-child(1) {
  background: rgba(251, 113, 133, 0.6);
}
.code-dots i:nth-child(2) {
  background: rgba(251, 191, 36, 0.6);
}
.code-dots i:nth-child(3) {
  background: rgba(52, 211, 153, 0.6);
}
.code-copy {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
  flex: none;
}
.code-copy:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.06);
}
.code-body {
  margin: 0;
  padding: 14px 16px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.65;
  color: #cbd7ee;
  tab-size: 2;
}
.code-body code {
  font-family: inherit;
  white-space: pre;
}
</style>
