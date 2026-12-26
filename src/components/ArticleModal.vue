<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Check, Edit3, LoaderCircle, Save, Trash2 } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { articleService, type ArticleRecord } from '../lib/articleService'
import { nostr } from '../lib/nostr'
import { profileService } from '../lib/profileService'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ article?: ArticleRecord | null; startEditing?: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', article: ArticleRecord): void }>()

const me = computed(() => nostr.pubkey.value?.toLowerCase() ?? '')
const isOwn = computed(() => !!props.article && props.article.authorPubkey === me.value)
const editing = ref(!props.article || props.startEditing === true)
const busy = ref(false)
const error = ref('')
const form = reactive({
  identifier: props.article?.identifier ?? '',
  title: props.article?.title ?? '',
  summary: props.article?.summary ?? '',
  image: props.article?.image ?? '',
  hashtags: props.article?.hashtags?.join(' ') ?? '',
  content: props.article?.content ?? '',
})
const authorName = computed(() =>
  props.article ? profileService.displayName(props.article.authorPubkey, props.article.authorPubkey.slice(0, 10)) : '',
)

function when(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })
  } catch {
    return ''
  }
}

async function save(): Promise<void> {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const saved = await articleService.publishArticle({
      identifier: form.identifier.trim() || undefined,
      title: form.title,
      summary: form.summary,
      image: form.image,
      content: form.content,
      hashtags: form.hashtags.split(/[\s,]+/).filter(Boolean),
      ...(props.article && isOwn.value ? { publishedAt: props.article.publishedAt } : {}),
    })
    toast('Article published to Nostr relays', 'success')
    emit('saved', saved)
    emit('close')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}

async function remove(): Promise<void> {
  if (!props.article || !isOwn.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await articleService.deleteArticle(props.article.identifier)
    toast('Article deletion request published', 'success')
    emit('close')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <BaseModal
    :title="editing ? (isOwn ? 'Edit article' : 'Write long-form article') : 'Article'"
    subtitle="NIP-23 long-form content · kind 30023 addressable event"
    size="lg"
    @close="emit('close')"
  >
    <form v-if="editing" class="article-form" data-testid="article-editor" @submit.prevent="save">
      <label class="field">
        <span class="field-label">Title</span>
        <input v-model="form.title" class="input" maxlength="160" required data-testid="article-title-input" />
      </label>
      <label class="field">
        <span class="field-label">Summary (optional)</span>
        <input v-model="form.summary" class="input" maxlength="500" />
      </label>
      <label class="field">
        <span class="field-label">Cover image URL (optional, HTTPS)</span>
        <input v-model="form.image" class="input mono" maxlength="1000" placeholder="https://…" />
      </label>
      <label class="field">
        <span class="field-label">Hashtags (optional)</span>
        <input v-model="form.hashtags" class="input" placeholder="nostr writing" />
      </label>
      <label class="field">
        <span class="field-label">Identifier (optional, reused for edits)</span>
        <input v-model="form.identifier" class="input mono" maxlength="128" placeholder="auto-generated" :disabled="!!article && isOwn" />
      </label>
      <label class="field">
        <span class="field-label">Content</span>
        <textarea v-model="form.content" class="textarea article-content-input" rows="12" required data-testid="article-content-input"></textarea>
      </label>
      <div v-if="error" class="banner banner-error">{{ error }}</div>
      <div class="article-actions">
        <button type="submit" class="btn btn-primary" :disabled="busy" data-testid="article-save-btn">
          <LoaderCircle v-if="busy" :size="14" class="spin" /><Save v-else :size="14" /> Publish article
        </button>
        <button v-if="article" type="button" class="btn btn-outline" @click="editing = false">Cancel</button>
      </div>
    </form>
    <article v-else-if="article" class="article-view" data-testid="article-view">
      <img v-if="article.image" :src="article.image" :alt="article.title" class="article-cover" />
      <h2>{{ article.title }}</h2>
      <p class="article-meta">
        {{ authorName }} · {{ when(article.publishedAt) }} · <code class="mono">kind 30023</code>
      </p>
      <p v-if="article.summary" class="article-summary">{{ article.summary }}</p>
      <div class="article-tags">
        <span v-for="tag in article.hashtags" :key="tag" class="badge">#{{ tag }}</span>
      </div>
      <div class="article-body">{{ article.content }}</div>
      <div v-if="error" class="banner banner-error">{{ error }}</div>
      <div v-if="isOwn" class="article-actions">
        <button type="button" class="btn btn-outline btn-sm" @click="editing = true"><Edit3 :size="13" /> Edit</button>
        <button type="button" class="btn btn-danger btn-sm" :disabled="busy" @click="remove"><Trash2 :size="13" /> Delete</button>
      </div>
      <p v-else class="muted small"><Check :size="12" /> Read-only article from another Nostr identity.</p>
    </article>
    <template #footer>
      <button type="button" class="btn btn-outline" @click="emit('close')">Close</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.article-form { display: flex; flex-direction: column; gap: 10px; }
.article-content-input { font-family: var(--font-body); line-height: 1.65; }
.article-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.article-view { display: flex; flex-direction: column; gap: 10px; }
.article-cover { width: 100%; max-height: 300px; object-fit: cover; border-radius: 12px; }
.article-view h2 { font-family: var(--font-display); font-size: 24px; }
.article-meta { color: var(--muted); font-size: 12px; }
.article-summary { color: var(--text-soft); font-style: italic; }
.article-tags { display: flex; gap: 6px; flex-wrap: wrap; }
.article-body { white-space: pre-wrap; line-height: 1.75; color: var(--text-soft); overflow-wrap: anywhere; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
