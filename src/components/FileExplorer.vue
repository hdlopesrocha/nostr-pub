<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Check,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  House,
  Pencil,
  Trash2,
  Upload,
  X,
} from '@lucide/vue'
import { formatBytes, percentOf } from '../lib/files'
import { childrenOf, isDescendant, isEffectivelyShared, nodePath } from '../lib/localFs'
import type { FsNode, HostTransferInfo, IncomingFileState } from '../lib/types'

const props = withDefaults(
  defineProps<{
    mode: 'host' | 'guest'
    nodes: FsNode[]
    transfers?: HostTransferInfo[]
    incoming?: IncomingFileState | null
    disabled?: boolean
    disabledReason?: string
    compact?: boolean
  }>(),
  {
    transfers: () => [],
    incoming: null,
    disabled: false,
    disabledReason: '',
    compact: false,
  },
)

const emit = defineEmits<{
  (e: 'upload', files: File[], parentId: string | null): void
  (e: 'create-folder', parentId: string | null, name: string): void
  (e: 'rename', id: string, name: string): void
  (e: 'move', id: string, newParentId: string | null): void
  (e: 'delete', id: string): void
  (e: 'set-shared', id: string, shared: boolean): void
  (e: 'set-all-shared', shared: boolean): void
  (e: 'download', fileId: string): void
  (e: 'cancel-download'): void
  (e: 'self-download', fileId: string): void
}>()

const currentFolderId = ref<string | null>(null)
const creatingFolder = ref(false)
const newFolderName = ref('')
const newFolderInput = ref<HTMLInputElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const editingId = ref<string | null>(null)
const editingName = ref('')
const confirmDeleteId = ref<string | null>(null)
const moveTargetId = ref<string | null>(null)
const moveDest = ref<string | null>(null)

const byId = computed(() => new Map(props.nodes.map((n) => [n.id, n])))
const effectiveFolderId = computed<string | null>(() => {
  const id = currentFolderId.value
  if (!id) return null
  const node = byId.value.get(id)
  return node && node.kind === 'folder' ? node.id : null
})
const path = computed(() => nodePath(props.nodes, effectiveFolderId.value))
const children = computed(() => childrenOf(props.nodes, effectiveFolderId.value))
const childCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const node of props.nodes) {
    const parent = node.parentId ?? '__root__'
    counts.set(parent, (counts.get(parent) ?? 0) + 1)
  }
  return counts
})
const incomingPct = computed(() => (props.incoming ? percentOf(props.incoming.received, props.incoming.size) : 0))
const downloadsBusy = computed(() => !!props.incoming)
const hasHostNodes = computed(() => props.nodes.length > 0)

watch(effectiveFolderId, (id) => {
  if (id === null && currentFolderId.value !== null) currentFolderId.value = null
})

function childCount(id: string): number {
  return childCounts.value.get(id) ?? 0
}

function effShared(node: FsNode): boolean {
  return props.mode === 'guest' ? true : isEffectivelyShared(props.nodes, node.id)
}

function sharedTitle(node: FsNode): string {
  if (!node.shared) return 'Hidden from guests — click to share'
  return effShared(node) ? 'Shared with guests — click to hide' : 'Marked shared, but a parent folder is hidden'
}

function resetRowState(): void {
  editingId.value = null
  confirmDeleteId.value = null
}

function goTo(id: string | null): void {
  resetRowState()
  currentFolderId.value = id
}

function openFolder(node: FsNode): void {
  if (node.kind !== 'folder') return
  goTo(node.id)
}

function onMainClick(node: FsNode): void {
  if (editingId.value === node.id) return
  if (node.kind === 'folder') openFolder(node)
}

// ---------------------------------------------------------------------------
// Host: upload + new folder
// ---------------------------------------------------------------------------

function pickFiles(): void {
  if (props.mode !== 'host' || props.disabled) return
  fileInput.value?.click()
}

function onFilesPicked(ev: Event): void {
  const input = ev.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  if (files.length) emit('upload', files, effectiveFolderId.value)
}

async function startCreateFolder(): Promise<void> {
  resetRowState()
  creatingFolder.value = true
  newFolderName.value = ''
  await nextTick()
  newFolderInput.value?.focus()
}

function cancelCreateFolder(): void {
  creatingFolder.value = false
  newFolderName.value = ''
}

function submitCreateFolder(): void {
  const name = newFolderName.value.trim()
  if (!name) return
  emit('create-folder', effectiveFolderId.value, name)
  creatingFolder.value = false
  newFolderName.value = ''
}

// ---------------------------------------------------------------------------
// Host: rename / delete / move / share
// ---------------------------------------------------------------------------

async function startRename(node: FsNode): Promise<void> {
  confirmDeleteId.value = null
  editingId.value = node.id
  editingName.value = node.name
  await nextTick()
  const el = document.getElementById(`fx-rename-${node.id}`) as HTMLInputElement | null
  el?.focus()
  el?.select()
}

function commitRename(): void {
  const id = editingId.value
  if (!id) return
  const node = byId.value.get(id)
  const name = editingName.value.trim()
  editingId.value = null
  if (node && name && name !== node.name) emit('rename', id, name)
}

function cancelRename(): void {
  editingId.value = null
}

function doDelete(id: string): void {
  confirmDeleteId.value = null
  emit('delete', id)
}

const moveTarget = computed(() => (moveTargetId.value ? byId.value.get(moveTargetId.value) ?? null : null))
const moveDestinations = computed(() => {
  const target = moveTarget.value
  if (!target) return []
  return props.nodes
    .filter((n) => {
      if (n.kind !== 'folder') return false
      if (n.id === target.id) return false
      if (target.kind === 'folder' && isDescendant(props.nodes, target.id, n.id)) return false
      return true
    })
    .map((n) => ({ id: n.id, label: folderLabel(n.id) }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }))
})

function folderLabel(id: string): string {
  const chain = nodePath(props.nodes, id).map((n) => n.name)
  return chain.length ? chain.join(' / ') : 'Home'
}

function startMove(node: FsNode): void {
  resetRowState()
  moveTargetId.value = node.id
  moveDest.value = node.parentId ?? null
}

function cancelMove(): void {
  moveTargetId.value = null
}

function confirmMove(): void {
  const id = moveTargetId.value
  if (!id) return
  const dest = moveDest.value
  moveTargetId.value = null
  emit('move', id, dest)
}
</script>

<template>
  <section class="fx" :class="{ 'fx--compact': compact, 'fx--guest': mode === 'guest' }">
    <!-- Host toolbar -->
    <div v-if="mode === 'host'" class="fx-toolbar">
      <div class="fx-toolbar-group">
        <button type="button" class="btn btn-soft btn-sm" :disabled="disabled" data-testid="fx-new-folder" @click="startCreateFolder">
          <FolderPlus :size="14" /> New folder
        </button>
        <button type="button" class="btn btn-primary btn-sm" :disabled="disabled" data-testid="fx-upload" @click="pickFiles">
          <Upload :size="14" /> Upload files
        </button>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="disabled" title="Share every item" @click="emit('set-all-shared', true)">
          <Eye :size="14" /> Share all
        </button>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="disabled" title="Hide every item" @click="emit('set-all-shared', false)">
          <EyeOff :size="14" /> Hide all
        </button>
      </div>
      <input
        ref="fileInput"
        class="fx-file-input"
        type="file"
        multiple
        tabindex="-1"
        aria-hidden="true"
        data-testid="explorer-file-input"
        @change="onFilesPicked"
      />
    </div>

    <form v-if="mode === 'host' && creatingFolder" class="fx-new-folder" @submit.prevent="submitCreateFolder">
      <input
        ref="newFolderInput"
        v-model="newFolderName"
        class="input fx-new-folder-input"
        maxlength="80"
        placeholder="Folder name"
        aria-label="New folder name"
        @keydown.esc.prevent="cancelCreateFolder"
      />
      <button type="submit" class="btn btn-primary btn-sm" :disabled="!newFolderName.trim()">Create</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="cancelCreateFolder">Cancel</button>
    </form>

    <!-- Breadcrumb -->
    <nav class="fx-crumbs" aria-label="Folder path">
      <button
        type="button"
        class="fx-crumb"
        :class="{ current: effectiveFolderId === null }"
        data-testid="fx-root-crumb"
        @click="goTo(null)"
      >
        <House :size="13" /> Home
      </button>
      <template v-for="p in path" :key="p.id">
        <ChevronRight :size="13" class="fx-crumb-sep" />
        <button
          type="button"
          class="fx-crumb"
          :class="{ current: p.id === effectiveFolderId }"
          :data-crumb-id="p.id"
          @click="goTo(p.id)"
        >
          {{ p.name }}
        </button>
      </template>
    </nav>

    <!-- Guest active download progress -->
    <div v-if="mode === 'guest' && incoming" class="fx-progress" data-testid="fx-progress">
      <div class="fx-progress-top">
        <span class="fx-progress-name truncate"><Download :size="13" /> {{ incoming.name }}</span>
        <span class="fx-progress-bytes">{{ formatBytes(incoming.received) }} / {{ formatBytes(incoming.size) }}</span>
      </div>
      <div class="fx-bar"><i :style="{ width: incomingPct + '%' }"></i></div>
      <div class="fx-progress-foot">
        <span>{{ incomingPct }}% · streaming on request over the data channel</span>
        <button type="button" class="btn btn-outline btn-sm" data-testid="fx-cancel" @click="emit('cancel-download')">
          <X :size="12" /> Cancel
        </button>
      </div>
    </div>

    <!-- Host active transfers -->
    <div v-if="mode === 'host' && transfers.length" class="fx-transfers">
      <div v-for="t in transfers" :key="t.transferId" class="fx-transfer">
        <div class="fx-transfer-top">
          <span class="truncate"><Upload :size="12" /> {{ t.name }} → {{ t.peerName }}</span>
          <span class="fx-transfer-bytes">{{ formatBytes(t.sent) }} / {{ formatBytes(t.size) }}</span>
        </div>
        <div class="fx-bar"><i :style="{ width: percentOf(t.sent, t.size) + '%' }"></i></div>
      </div>
    </div>

    <!-- List -->
    <div class="fx-list" role="list">
      <div v-if="!children.length" class="fx-empty">
        <template v-if="mode === 'host'">
          <FolderOpen :size="22" />
          <span>This folder is empty. Create a folder or upload files — everything is stored in this browser’s localStorage.</span>
        </template>
        <template v-else-if="!hasHostNodes">
          <FolderOpen :size="22" />
          <span>The Pub Host hasn’t shared any files yet. Shared items will appear here.</span>
        </template>
        <template v-else>
          <FolderOpen :size="22" />
          <span>This folder is empty.</span>
        </template>
      </div>

      <div
        v-for="node in children"
        :key="node.id"
        class="fx-item"
        :class="{
          'is-editing': editingId === node.id,
          'is-hidden-node': mode === 'host' && !effShared(node),
        }"
        role="listitem"
        :data-node-id="node.id"
        :data-kind="node.kind"
        :data-name="node.name"
      >
        <div class="fx-row">
          <div
            class="fx-main"
            :class="{ clickable: node.kind === 'folder' && editingId !== node.id }"
            :role="node.kind === 'folder' && editingId !== node.id ? 'button' : undefined"
            :tabindex="node.kind === 'folder' && editingId !== node.id ? 0 : undefined"
            @click="onMainClick(node)"
            @keydown.enter.prevent="onMainClick(node)"
          >
            <span class="fx-icon" :class="node.kind">
              <component :is="node.kind === 'folder' ? (effectiveFolderId === node.id ? FolderOpen : Folder) : FileText" :size="17" />
            </span>

            <div v-if="editingId === node.id" class="fx-edit" @click.stop>
              <input
                :id="'fx-rename-' + node.id"
                v-model="editingName"
                class="input fx-edit-input"
                maxlength="80"
                aria-label="New name"
                @keydown.enter.prevent="commitRename"
                @keydown.esc.prevent="cancelRename"
              />
              <button type="button" class="icon-btn" aria-label="Save name" title="Save" @click.stop="commitRename">
                <Check :size="15" />
              </button>
              <button type="button" class="icon-btn" aria-label="Cancel rename" title="Cancel" @click.stop="cancelRename">
                <X :size="15" />
              </button>
            </div>

            <div v-else class="fx-info">
              <div class="fx-name-row">
                <span class="fx-name truncate" :title="node.name">{{ node.name }}</span>
                <span
                  v-if="mode === 'host'"
                  class="fx-state"
                  :class="{ on: effShared(node), partial: node.shared && !effShared(node) }"
                  :title="sharedTitle(node)"
                >
                  {{ effShared(node) ? 'Shared' : 'Hidden' }}
                </span>
              </div>
              <span class="fx-meta">
                <template v-if="node.kind === 'file'">
                  {{ formatBytes(node.size) }}<template v-if="!compact"> · {{ node.mime }}</template>
                </template>
                <template v-else>{{ childCount(node.id) }} item{{ childCount(node.id) === 1 ? '' : 's' }}</template>
              </span>
            </div>
          </div>

          <div v-if="editingId !== node.id" class="fx-actions" @click.stop>
            <!-- Guest: download on request -->
            <template v-if="mode === 'guest'">
              <button
                v-if="node.kind === 'file'"
                type="button"
                class="btn btn-soft btn-sm fx-download-btn"
                :disabled="disabled || downloadsBusy"
                :title="downloadsBusy ? 'Finish or cancel the current download first' : `Request ${node.name} from the Pub Host`"
                :aria-label="'Download ' + node.name"
                @click="emit('download', node.id)"
              >
                <Download :size="13" /> Download
              </button>
            </template>

            <!-- Host actions -->
            <template v-else>
              <button
                v-if="node.kind === 'file'"
                type="button"
                class="icon-btn"
                title="Download a local copy"
                :aria-label="'Download copy of ' + node.name"
                @click="emit('self-download', node.id)"
              >
                <Download :size="15" />
              </button>
              <button
                type="button"
                class="icon-btn fx-share-btn"
                :class="{ on: node.shared }"
                :title="sharedTitle(node)"
                :aria-label="(node.shared ? 'Unshare ' : 'Share ') + node.name"
                :aria-pressed="node.shared"
                @click="emit('set-shared', node.id, !node.shared)"
              >
                <component :is="node.shared ? Eye : EyeOff" :size="15" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Rename"
                :aria-label="'Rename ' + node.name"
                @click="startRename(node)"
              >
                <Pencil :size="15" />
              </button>
              <button
                type="button"
                class="icon-btn"
                title="Move to another folder"
                :aria-label="'Move ' + node.name"
                @click="startMove(node)"
              >
                <FolderInput :size="15" />
              </button>
              <button
                type="button"
                class="icon-btn fx-danger"
                title="Delete"
                :aria-label="'Delete ' + node.name"
                @click="confirmDeleteId = node.id"
              >
                <Trash2 :size="15" />
              </button>
            </template>
          </div>
        </div>

        <!-- Inline delete confirmation -->
        <div v-if="mode === 'host' && confirmDeleteId === node.id" class="fx-confirm">
          <span>{{ node.kind === 'folder' ? 'Delete this folder and everything inside it?' : 'Delete this file?' }}</span>
          <div class="fx-confirm-actions">
            <button type="button" class="btn btn-danger btn-sm" data-testid="fx-confirm-delete" @click="doDelete(node.id)">
              Delete
            </button>
            <button type="button" class="btn btn-ghost btn-sm" @click="confirmDeleteId = null">Cancel</button>
          </div>
        </div>
      </div>
    </div>

    <p v-if="mode === 'guest' && disabled && disabledReason" class="fx-hint">{{ disabledReason }}</p>
    <p v-if="mode === 'host' && hasHostNodes" class="fx-hint">
      <template v-if="transfers.length">Streaming {{ transfers.length }} requested file{{ transfers.length === 1 ? '' : 's' }} over the data channel…</template>
      <template v-else>Guests see only shared items; file bytes are sent when a guest requests a download.</template>
    </p>

    <!-- Move dialog (host only) -->
    <Teleport to="body">
      <div v-if="mode === 'host' && moveTarget" class="fx-overlay" @mousedown.self="cancelMove">
        <div class="fx-dialog" role="dialog" aria-modal="true" aria-label="Move item">
          <h4 class="fx-dialog-title">Move “{{ moveTarget.name }}”</h4>
          <label class="field">
            <span class="field-label">Destination folder</span>
            <select v-model="moveDest" class="select" aria-label="Destination folder" data-testid="fx-move-select">
              <option :value="null">Home</option>
              <option v-for="f in moveDestinations" :key="f.id" :value="f.id">{{ f.label }}</option>
            </select>
          </label>
          <div class="fx-dialog-actions">
            <button type="button" class="btn btn-ghost" @click="cancelMove">Cancel</button>
            <button type="button" class="btn btn-primary" data-testid="fx-move-confirm" @click="confirmMove">Move here</button>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.fx {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  position: relative;
}
.fx-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}
.fx-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.fx-toolbar-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.fx-new-folder {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.fx-new-folder-input {
  flex: 1;
  min-width: 140px;
  height: 32px;
  padding: 6px 9px;
  font-size: 13px;
}
.fx-crumbs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 5px 6px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(23, 18, 15, 0.5);
  font-size: 12px;
}
.fx-crumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 180px;
  height: 25px;
  padding: 0 7px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}
.fx-crumb:hover {
  background: rgba(255, 255, 255, 0.07);
  color: var(--text);
}
.fx-crumb.current {
  color: #f6ead8;
  background: rgba(212, 164, 95, 0.15);
}
.fx-crumb-sep {
  color: var(--faint);
  flex: none;
}
.fx-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 340px;
  overflow-y: auto;
  padding-right: 2px;
}
.fx--compact .fx-list {
  max-height: 230px;
  gap: 3px;
}
.fx-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 20px 14px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
  border-radius: 11px;
  border: 1px dashed var(--border);
  background: rgba(255, 255, 255, 0.02);
}
.fx-empty svg {
  color: var(--faint);
}
.fx-item {
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}
.fx-item:hover {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(235, 213, 186, 0.28);
}
.fx-item.is-hidden-node {
  opacity: 0.62;
}
.fx-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 6px 6px 8px;
  min-width: 0;
}
.fx--compact .fx-row {
  padding: 5px 5px 5px 6px;
}
.fx-main {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1;
  min-width: 0;
  padding: 2px;
  border-radius: 8px;
  background: transparent;
  text-align: left;
}
.fx-main.clickable {
  cursor: pointer;
}
.fx-main.clickable:hover .fx-name {
  color: #fff;
}
.fx-main:focus-visible {
  outline: 2px solid rgba(212, 164, 95, 0.8);
  outline-offset: 1px;
}
.fx-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: rgba(235, 213, 186, 0.1);
  color: var(--text-soft);
}
.fx--compact .fx-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
}
.fx-icon.folder {
  background: rgba(224, 179, 109, 0.13);
  color: #e6bc7f;
}
.fx-icon.file {
  background: rgba(127, 168, 160, 0.1);
  color: #d6e6e2;
}
.fx-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.fx-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.fx-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  min-width: 0;
}
.fx--compact .fx-name {
  font-size: 12.5px;
}
.fx-meta {
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fx-state {
  flex: none;
  padding: 1px 6px;
  border-radius: 99px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: rgba(235, 213, 186, 0.12);
  color: var(--muted);
  border: 1px solid rgba(235, 213, 186, 0.16);
}
.fx-state.on {
  background: rgba(143, 184, 138, 0.13);
  color: #a9c9a4;
  border-color: rgba(143, 184, 138, 0.3);
}
.fx-state.partial {
  background: rgba(224, 179, 109, 0.12);
  color: #e6bc7f;
  border-color: rgba(224, 179, 109, 0.3);
}
.fx-edit {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.fx-edit-input {
  flex: 1;
  min-width: 0;
  height: 31px;
  padding: 4px 8px;
  font-size: 13px;
  border-radius: 8px;
}
.fx-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex: none;
}
.fx-actions .icon-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
}
.fx-actions .icon-btn:hover {
  background: rgba(255, 255, 255, 0.09);
}
.fx-share-btn.on {
  color: #a9c9a4;
}
.fx-actions .fx-danger:hover {
  color: #f0c6bf;
  background: rgba(217, 122, 108, 0.16);
}
.fx-download-btn {
  height: 28px;
  padding: 0 9px;
  font-size: 11.5px;
  gap: 4px;
}
.fx-confirm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 6px 6px;
  padding: 7px 9px;
  border-radius: 9px;
  background: rgba(217, 122, 108, 0.09);
  border: 1px solid rgba(217, 122, 108, 0.28);
  color: #f0c6bf;
  font-size: 12px;
}
.fx-confirm-actions {
  display: flex;
  gap: 5px;
}
.fx-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--muted);
}
.fx-bar {
  height: 6px;
  border-radius: 99px;
  background: rgba(235, 213, 186, 0.16);
  overflow: hidden;
}
.fx-bar i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent-grad);
  transition: width 0.12s linear;
}
.fx-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid rgba(212, 164, 95, 0.32);
  background: rgba(212, 164, 95, 0.09);
}
.fx-progress-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.fx-progress-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.fx-progress-name svg {
  flex: none;
  color: var(--accent-2);
}
.fx-progress-bytes {
  flex: none;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
  font-weight: 500;
}
.fx-progress-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--muted);
}
.fx-progress-foot .btn {
  height: 26px;
  padding: 0 8px;
  font-size: 11px;
}
.fx-transfers {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid rgba(143, 184, 138, 0.26);
  background: rgba(143, 184, 138, 0.06);
}
.fx-transfer {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fx-transfer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-soft);
}
.fx-transfer-top span:first-child {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.fx-transfer-bytes {
  flex: none;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--muted);
}

/* Move dialog */
.fx-overlay {
  position: fixed;
  inset: 0;
  z-index: 140;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(10, 7, 5, 0.7);
  backdrop-filter: blur(6px);
}
.fx-dialog {
  width: min(420px, 100%);
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border-radius: 18px;
  border: 1px solid rgba(235, 213, 186, 0.24);
  background: linear-gradient(180deg, #241b15 0%, #1a1410 100%);
  box-shadow: var(--shadow-lg);
}
.fx-dialog-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.fx-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
