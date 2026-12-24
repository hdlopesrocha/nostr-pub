<script setup lang="ts">
import { computed } from 'vue'
import { HardDrive } from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import FileExplorer from './FileExplorer.vue'
import { FS_LIMIT_BYTES, localFs } from '../lib/localFs'
import { bytesToBlob, formatBytes, percentOf, triggerBrowserDownload } from '../lib/files'
import type { HostRoom } from '../lib/hostRoom'
import { toast } from '../lib/ui'

const props = defineProps<{ room: HostRoom }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const nodes = computed(() => localFs.nodes.value)
const usedBytes = computed(() => localFs.usedBytes.value)
const usedPct = computed(() => percentOf(usedBytes.value, FS_LIMIT_BYTES))
const sharedCount = computed(() => localFs.getSharedNodes().length)

function onUpload(files: File[], parentId: string | null): void {
  void props.room.addFiles(files, parentId)
}

function onCreateFolder(parentId: string | null, name: string): void {
  props.room.createFolder(parentId, name)
}

function onRename(id: string, name: string): void {
  props.room.renameNode(id, name)
}

function onMove(id: string, newParentId: string | null): void {
  props.room.moveNode(id, newParentId)
}

function onDelete(id: string): void {
  props.room.deleteNode(id)
}

function onSetShared(id: string, shared: boolean): void {
  props.room.setNodeShared(id, shared)
}

function onSetAllShared(shared: boolean): void {
  props.room.setAllShared(shared)
}

function onSelfDownload(fileId: string): void {
  const node = localFs.getNode(fileId)
  const bytes = localFs.getBytes(fileId)
  if (!node || !bytes) {
    toast('That file is not stored locally anymore', 'warning')
    return
  }
  triggerBrowserDownload(bytesToBlob(bytes, node.mime), node.name)
}
</script>

<template>
  <BaseModal
    title="File manager"
    :subtitle="`Shared files for “${room.state.title}” · stored in this browser’s localStorage`"
    size="xl"
    @close="emit('close')"
  >
    <div class="fm-storage">
      <div class="fm-storage-top">
        <span class="fm-storage-label"><HardDrive :size="14" /> localStorage usage</span>
        <span class="mono fm-storage-bytes">{{ formatBytes(usedBytes) }} / {{ formatBytes(FS_LIMIT_BYTES) }}</span>
      </div>
      <div class="fm-bar"><i :style="{ width: usedPct + '%' }"></i></div>
      <p class="fm-note">
        Create folders, upload files, rename, move, delete, or toggle <strong>Shared</strong>. Guests only see shared
        items (and only when every parent folder is shared) and file bytes are streamed only when a guest requests a
        download. Nothing is published to Nostr relays. This file space belongs to your Pub.
      </p>
    </div>

    <FileExplorer
      mode="host"
      :nodes="nodes"
      :transfers="room.state.transfers"
      @upload="onUpload"
      @create-folder="onCreateFolder"
      @rename="onRename"
      @move="onMove"
      @delete="onDelete"
      @set-shared="onSetShared"
      @set-all-shared="onSetAllShared"
      @self-download="onSelfDownload"
    />

    <template #footer>
      <span class="fm-foot-count">{{ sharedCount }} shared item{{ sharedCount === 1 ? '' : 's' }}</span>
      <button type="button" class="btn btn-primary" @click="emit('close')">Done</button>
    </template>
  </BaseModal>
</template>

<style scoped>
.fm-storage {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px 14px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.fm-storage-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-soft);
}
.fm-storage-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.fm-storage-label svg {
  color: var(--accent-2);
}
.fm-storage-bytes {
  font-size: 11.5px;
  color: var(--muted);
  font-weight: 500;
}
.fm-bar {
  height: 6px;
  border-radius: 99px;
  background: rgba(235, 213, 186, 0.16);
  overflow: hidden;
}
.fm-bar i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent-grad);
  transition: width 0.2s ease;
}
.fm-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--muted);
}
.fm-note strong {
  color: var(--text-soft);
}
.fm-foot-count {
  margin-right: auto;
  font-size: 12px;
  color: var(--muted);
}
</style>
