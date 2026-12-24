<script setup lang="ts">
import { computed, ref } from 'vue'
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

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const JS_KEYWORDS =
  'async|await|break|case|catch|class|const|continue|debugger|declare|default|delete|do|else|enum|export|extends|finally|for|from|function|get|if|implements|import|in|instanceof|interface|keyof|let|namespace|new|of|private|protected|public|readonly|return|satisfies|set|static|switch|throw|try|type|typeof|var|void|while|with|yield'
const JS_LITERALS = 'true|false|null|undefined|NaN|Infinity|this'
const SHELL_KEYWORDS =
  'cd|curl|echo|export|ffmpeg|ffprobe|for|git|if|in|jq|node|npm|npx|then|fi|do|done|set|source|sudo|cat'

interface HighlightGroup {
  cls: string
  pattern: string
}

function highlight(code: string, rawLanguage: string): string {
  const language = (rawLanguage || 'text').toLowerCase()
  const isJson = language === 'json' || language === 'jsonc'
  const isShell = language === 'bash' || language === 'sh' || language === 'shell' || language === 'console'
  const isJs =
    !isJson &&
    !isShell &&
    ['js', 'javascript', 'ts', 'typescript', 'vue', 'jsx', 'tsx', 'mjs'].includes(language)
  if (!isJson && !isShell && !isJs) return escapeHtml(code)

  const groups: HighlightGroup[] = []
  if (isJs) {
    groups.push({ cls: 'tok-comment', pattern: '//[^\\n]*|/\\*[\\s\\S]*?\\*/' })
    groups.push({ cls: 'tok-key', pattern: '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)' })
    groups.push({ cls: 'tok-string', pattern: '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`' })
    groups.push({ cls: 'tok-number', pattern: '\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b' })
    groups.push({ cls: 'tok-keyword', pattern: `\\b(?:${JS_KEYWORDS})\\b` })
    groups.push({ cls: 'tok-literal', pattern: `\\b(?:${JS_LITERALS})\\b` })
  } else if (isJson) {
    groups.push({ cls: 'tok-key', pattern: '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)' })
    groups.push({ cls: 'tok-string', pattern: '"(?:\\\\.|[^"\\\\\\n])*"' })
    groups.push({ cls: 'tok-number', pattern: '\\b-?(?:\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b' })
    groups.push({ cls: 'tok-literal', pattern: '\\b(?:true|false|null)\\b' })
  } else {
    groups.push({ cls: 'tok-comment', pattern: '#[^\\n]*' })
    groups.push({ cls: 'tok-string', pattern: '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' })
    groups.push({ cls: 'tok-var', pattern: '\\$[A-Za-z_][A-Za-z0-9_]*' })
    groups.push({ cls: 'tok-number', pattern: '\\b\\d+(?:\\.\\d+)?\\b' })
    groups.push({ cls: 'tok-keyword', pattern: `\\b(?:${SHELL_KEYWORDS})\\b` })
  }
  const matcher = new RegExp(groups.map((g) => `(${g.pattern})`).join('|'), 'g')
  let out = ''
  let last = 0
  let match: RegExpExecArray | null
  while ((match = matcher.exec(code)) !== null) {
    if (match.index > last) out += escapeHtml(code.slice(last, match.index))
    let cls = 'tok-plain'
    for (let i = 0; i < groups.length; i++) {
      if (match[i + 1] !== undefined) {
        cls = groups[i].cls
        break
      }
    }
    out += `<span class="${cls}">${escapeHtml(match[0])}</span>`
    last = match.index + match[0].length
    if (match[0].length === 0) matcher.lastIndex++
  }
  if (last < code.length) out += escapeHtml(code.slice(last))
  return out
}

const highlighted = computed(() => highlight(props.code, props.language))
</script>

<template>
  <div class="code-block" :data-language="language">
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
    <pre class="code-body"><code v-html="highlighted"></code></pre>
  </div>
</template>

<style scoped>
.code-block {
  border-radius: 14px;
  overflow: hidden;
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--border);
  background: rgba(20, 15, 12, 0.82);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.03);
}
.code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 8px 7px 13px;
  border-bottom: 1px solid var(--border);
  background: rgba(235, 213, 186, 0.05);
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
  background: rgba(235, 213, 186, 0.28);
}
.code-dots i:nth-child(1) {
  background: rgba(217, 122, 108, 0.6);
}
.code-dots i:nth-child(2) {
  background: rgba(224, 179, 109, 0.6);
}
.code-dots i:nth-child(3) {
  background: rgba(143, 184, 138, 0.6);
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
.code-body :deep(.tok-comment) {
  color: #7f8ea8;
  font-style: italic;
}
.code-body :deep(.tok-key) {
  color: #e6c086;
}
.code-body :deep(.tok-string) {
  color: #a8cf9c;
}
.code-body :deep(.tok-number) {
  color: #e79c7f;
}
.code-body :deep(.tok-keyword) {
  color: #c8b3f5;
}
.code-body :deep(.tok-literal) {
  color: #f0a8a0;
}
.code-body :deep(.tok-var) {
  color: #8fc4c9;
}
</style>
