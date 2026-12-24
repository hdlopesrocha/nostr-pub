<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ArrowLeft,
  BadgeCheck,
  Bitcoin,
  CircleCheck,
  CircleX,
  Copy,
  Flag,
  Globe,
  Image,
  LoaderCircle,
  LockKeyhole,
  LockOpen,
  MapPin,
  MessageSquare,
  Package,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingCart,
  Store,
  Trash2,
  UserRound,
  Wallet,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import JoinModal from './JoinModal.vue'
import OsmMap from './OsmMap.vue'
import ReportModal from './ReportModal.vue'
import PlatformReportModal from './PlatformReportModal.vue'
import EscrowPanel from './EscrowPanel.vue'
import StoreEditorModal from './StoreEditorModal.vue'
import { app } from '../lib/app'
import { storeService, type OrderRecord, type StoreSummary } from '../lib/storeService'
import {
  isProductAvailable,
  isProductDeprecated,
  isLegacyProduct,
  productCategoryIds,
  productVersionOf,
  storeIdForPubkey,
  type StoreProduct,
} from '../lib/storeProtocol'
import { cartService } from '../lib/cartService'
import { categoryRegistry } from '../lib/categories'
import { orderService } from '../lib/orderService'
import { formatCoords } from '../lib/geo'
import {
  CURRENCY_SYMBOLS,
  formatBtc,
  formatFiat,
  formatSats,
  fx,
  type FiatCurrency,
} from '../lib/fx'
import { MODE_LABELS, type RoomGroup, type RoomMode } from '../lib/types'
import { shortNpub } from '../lib/protocol'
import { nostr, LS_KEYS, loadStoredName } from '../lib/nostr'
import { messengerService } from '../lib/messengerService'
import { reportService } from '../lib/reportService'
import { platformModerationService } from '../lib/platformModerationService'
import { describeError, toast } from '../lib/ui'

const stores = computed(() => storeService.stores.value)
const loading = computed(() => storeService.loading.value)
const hashtag = computed(() => nostr.hashtag.value)
const myStore = computed<StoreSummary | null>(() => stores.value.find((s) => s.isMine) ?? null)

const visibleStores = computed(() => stores.value.filter((store) => !reportService.isStoreHidden(store)))
const hiddenStoreCount = computed(() => stores.value.length - visibleStores.value.length)

const search = ref('')
const selectedAddress = ref('')
const rawSelectedStore = computed<StoreSummary | null>(
  () => stores.value.find((s) => s.address === selectedAddress.value) ?? null,
)
const selectedStore = computed<StoreSummary | null>(() => {
  const store = rawSelectedStore.value
  return store && !reportService.isStoreHidden(store) ? store : null
})
const selectedPayload = computed(() => (selectedStore.value ? storeService.payloadFor(selectedStore.value) : null))
const publicRoom = computed<RoomGroup | null>(() =>
  selectedStore.value ? app.publicRoomForStore(selectedStore.value) : null,
)
const detailName = computed(() => selectedPayload.value?.name ?? selectedStore.value?.name ?? 'Store')
const detailDescription = computed(
  () => selectedPayload.value?.description ?? selectedStore.value?.description ?? '',
)
const detailLocation = computed(() => selectedPayload.value?.location ?? null)

function storeLocation(store: StoreSummary) {
  return storeService.payloadFor(store)?.location ?? null
}

const showEditor = ref(false)
const editorFocusProductId = ref('')
const editorAddProduct = ref(false)
const joinTarget = ref<RoomGroup | null>(null)
const confirmDelete = ref(false)
const deleting = ref(false)

const unlockPassword = ref('')
const unlockError = ref('')
const unlocking = ref(false)

const storeError = ref('')
const lockingProductId = ref('')
const reportTarget = ref<{ store: StoreSummary; product: StoreProduct | null } | null>(null)
const platformReportTarget = ref<{
  targetType: 'store' | 'product' | 'profile'
  targetId: string
  targetPubkey?: string
  storeAddress?: string
  productId?: string
  targetLabel: string
} | null>(null)
const myRestrictions = computed(() => {
  void platformModerationService.clock.value
  void platformModerationService.moderationRevision.value
  return nostr.pubkey.value ? platformModerationService.restrictionsFor(nostr.pubkey.value) : null
})

function openPlatformProfileReport(pubkey: string, label: string): void {
  platformReportTarget.value = {
    targetType: 'profile',
    targetId: pubkey,
    targetPubkey: pubkey,
    targetLabel: label,
  }
}

function openPlatformReport(store: StoreSummary, product: StoreProduct | null): void {
  if (store.isMine) return
  platformReportTarget.value = product
    ? {
        targetType: 'product',
        targetId: `${store.address.toLowerCase()}#${product.id}`,
        targetPubkey: store.pubkey,
        storeAddress: store.address,
        productId: product.id,
        targetLabel: `${product.name} in ${store.name}`,
      }
    : {
        targetType: 'store',
        targetId: store.address,
        targetPubkey: store.pubkey,
        storeAddress: store.address,
        targetLabel: store.name,
      }
}

function openReport(store: StoreSummary, product: StoreProduct | null): void {
  if (store.isMine) return
  reportTarget.value = { store, product }
}

function closeReport(): void {
  reportTarget.value = null
}

const showPublicModal = ref(false)
const publicRoomError = ref('')
const publishingRoom = ref(false)
const publicForm = reactive({
  title: '',
  mode: 'duplex' as RoomMode,
  video: true,
  audio: true,
  data: true,
  poolSize: 3,
})

const filteredStores = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return visibleStores.value
  return visibleStores.value.filter((store) => {
    const payload = storeService.payloadFor(store)
    const visibleProducts = payload
      ? payload.products.filter(
          (product) =>
            !isProductDeprecated(product) &&
            (store.isMine || !reportService.isProductHidden(store, product.id)),
        )
      : []
    const haystack = [
      store.name,
      store.description,
      store.npub,
      store.pubkey,
      ...(payload
        ? [payload.name, payload.description, payload.payment.value, ...visibleProducts.map((p) => p.name)]
        : []),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
})

const productCards = computed(() => {
  const store = selectedStore.value
  const payload = selectedPayload.value
  if (!store || !payload) return []
  return payload.products
    .filter(
      (product) =>
        !isProductDeprecated(product) &&
        (store.isMine || !reportService.isProductHidden(store, product.id)),
    )
    .map((product) => ({
      product,
      order: storeService.orderForProduct(store.pubkey, store.storeId, product.id) ?? null,
      cartItem:
        cartService.items.value.find(
          (item) =>
            item.storePubkey === store.pubkey &&
            item.storeId === store.storeId &&
            item.productId === product.id,
        ) ?? null,
      available: isProductAvailable(product),
      deprecated: isProductDeprecated(product),
      version: productVersionOf(product),
      categoryLabels: productCategoryIds(product).map((id) => categoryRegistry.displayName(id)),
      images: product.images
        .map((ref) => ({ ref, src: storeService.imageFor(store.pubkey, ref.id) ?? '' }))
        .filter((img) => !!img.src),
    }))
})

const deprecatedProductCards = computed(() => {
  const store = selectedStore.value
  const payload = selectedPayload.value
  if (!store || !payload || !store.isMine) return []
  return payload.products.filter((product) => isProductDeprecated(product))
})

const legacyProductCount = computed(() => {
  const store = selectedStore.value
  if (!store || !store.isMine) return 0
  return payloadLegacyCount(store)
})

function payloadLegacyCount(store: StoreSummary): number {
  const payload = storeService.payloadFor(store)
  return payload ? payload.products.filter((product) => isLegacyProduct(product) && !isProductDeprecated(product)).length : 0
}

const pruningProducts = ref(false)

async function pruneDeprecatedFromNostr(): Promise<void> {
  const store = selectedStore.value
  if (!store || !store.isMine || pruningProducts.value) return
  pruningProducts.value = true
  storeError.value = ''
  try {
    const res = await storeService.pruneDeprecatedProducts(store, { includeLegacy: true })
    if (!res.removed.length) {
      toast('No deprecated or legacy products to remove', 'info')
    } else {
      toast(
        `Removed ${res.removed.length} old product(s) and requested NIP-09 deletion of superseded Nostr events`,
        'success',
      )
    }
  } catch (err) {
    storeError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    pruningProducts.value = false
  }
}

const sellerOrdersV2 = computed(() => {
  const store = selectedStore.value
  if (!store || !store.isMine) return []
  return orderService
    .sellerOrders()
    .filter((order) => order.snapshot.sellerPubkey === store.pubkey && order.snapshot.storeId === store.storeId)
})

void sellerOrdersV2

const selectedHiddenProductCount = computed(() => {
  const store = selectedStore.value
  const payload = selectedPayload.value
  if (!store || !payload) return 0
  return payload.products.filter((product) => reportService.isProductHidden(store, product.id)).length
})

const selectedOrders = computed<OrderRecord[]>(() => {
  const store = selectedStore.value
  if (!store || !store.isMine) return []
  return storeService.ordersForStore(store.pubkey, store.storeId)
})

const orderRows = computed(() => {
  const payload = selectedPayload.value
  return selectedOrders.value.map((order) => {
    const product = payload?.products.find((p) => p.id === order.productId)
    return {
      order,
      productName: product?.name ?? 'Product',
      price: product?.price ?? null,
      currency: product?.currency ?? null,
      paymentMethod: payload?.payment.method,
      paymentValue: payload?.payment.value,
      image: product?.images[0] ? storeService.imageFor(order.storePubkey, product.images[0].id) ?? '' : '',
    }
  })
})

const publicProductCount = computed(() =>
  visibleStores.value.reduce((sum, store) => {
    const payload = storeService.payloadFor(store)
    if (!payload) return sum
    return sum + payload.products.filter((product) => !reportService.isProductHidden(store, product.id)).length
  }, 0),
)

// Fetch product images whenever the selected store/payload changes.
watch(
  () => {
    const store = selectedStore.value
    const payload = selectedPayload.value
    if (!store || !payload) return ''
    const ids = payload.products.flatMap((p) => p.images.map((img) => img.id)).join(',')
    return `${store.address}|${store.eventId}|${ids}`
  },
  () => {
    const store = selectedStore.value
    if (store) void storeService.ensureStoreImages(store)
  },
  { immediate: true },
)

watch(
  stores,
  () => {
    if (!pendingStoreAddress.value) return
    const found = stores.value.find((store) => store.address === pendingStoreAddress.value)
    if (found) {
      selectedAddress.value = pendingStoreAddress.value
      pendingStoreAddress.value = ''
    }
  },
)

watch(
  () => selectedAddress.value,
  () => {
    unlockPassword.value = ''
    unlockError.value = ''
    storeError.value = ''
    confirmDelete.value = false
  },
)

function refresh(): void {
  storeService.refresh()
}

function openStore(store: StoreSummary): void {
  selectedAddress.value = store.address
}

function storeFromHash(): string {
  try {
    const q = location.hash.indexOf('?')
    if (q < 0) return ''
    return new URLSearchParams(location.hash.slice(q + 1)).get('store') ?? ''
  } catch {
    return ''
  }
}

const pendingStoreAddress = ref('')

function syncStoreFromHash(): void {
  const address = storeFromHash()
  if (!address) return
  pendingStoreAddress.value = address
  const found = stores.value.find((store) => store.address === address)
  if (found) {
    selectedAddress.value = address
    pendingStoreAddress.value = ''
  }
}

function backToList(): void {
  selectedAddress.value = ''
  if (location.hash.includes('?')) history.replaceState(null, '', '#/stores')
}

function openEditor(target?: 'new' | string): void {
  const targetStore = selectedStore.value ?? myStore.value
  if (!targetStore) {
    showEditor.value = true
    return
  }
  if (targetStore.pubkey !== nostr.pubkey.value) {
    toast('Only the identity that created this store can edit it', 'warning')
    return
  }
  if (targetStore.isPrivate && !storeService.payloadFor(targetStore)) {
    if (selectedAddress.value !== targetStore.address) selectedAddress.value = targetStore.address
    toast('Unlock your private store with its password before editing it', 'warning')
    return
  }
  editorFocusProductId.value = typeof target === 'string' && target !== 'new' ? target : ''
  editorAddProduct.value = target === 'new'
  showEditor.value = true
}

function onStoreSaved(address: string): void {
  showEditor.value = false
  editorFocusProductId.value = ''
  editorAddProduct.value = false
  selectedAddress.value = address
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function paymentLabel(method: 'lnurl' | 'btc'): string {
  return method === 'lnurl' ? 'Lightning (LNURL / Lightning address)' : 'Bitcoin wallet address'
}

function displayStoreName(store: StoreSummary): string {
  return storeService.payloadFor(store)?.name ?? store.name
}

function storeInitial(store: StoreSummary): string {
  const source = store.isPrivate && !storeService.payloadFor(store) ? 'E' : displayStoreName(store) || 'S'
  return source.trim().charAt(0).toUpperCase() || 'S'
}

function roomForStore(store: StoreSummary): RoomGroup | null {
  return app.publicRoomForStore(store)
}

function orderFor(store: StoreSummary, productId: string): OrderRecord | undefined {
  return storeService.orderForProduct(store.pubkey, store.storeId, productId)
}

async function unlockStore(): Promise<void> {
  const store = selectedStore.value
  if (!store || unlocking.value) return
  unlockError.value = ''
  if (!unlockPassword.value) {
    unlockError.value = 'Enter the store password to unlock it.'
    return
  }
  unlocking.value = true
  try {
    await storeService.unlockStore(store, unlockPassword.value)
    unlockPassword.value = ''
    toast('Private store unlocked', 'success')
    void storeService.ensureStoreImages(store)
  } catch (err) {
    unlockError.value =
      err instanceof Error && err.name === 'WrongPasswordError'
        ? 'Wrong password — this store could not be decrypted.'
        : describeError(err)
  } finally {
    unlocking.value = false
  }
}

async function lockProduct(store: StoreSummary, product: StoreProduct): Promise<void> {
  if (lockingProductId.value) return
  storeError.value = ''
  lockingProductId.value = product.id
  try {
    if (isProductDeprecated(product)) throw new Error('This product has been deprecated and is unavailable')
    const payload = storeService.payloadFor(store)
    cartService.addProduct({
      storeAddress: store.address,
      storeId: store.storeId,
      storePubkey: store.pubkey,
      storeName: payload?.name ?? store.name,
      storeNpub: store.npub,
      product,
      quantity: 1,
    })
    toast(`Added “${product.name}” to your cart`, 'success')
  } catch (err) {
    storeError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    lockingProductId.value = ''
  }
}

async function deleteStore(): Promise<void> {
  const store = selectedStore.value
  if (!store || deleting.value) return
  deleting.value = true
  storeError.value = ''
  try {
    await storeService.deleteOwnStore(store)
    selectedAddress.value = ''
    confirmDelete.value = false
    toast('Store deleted from Nostr relays', 'success')
  } catch (err) {
    storeError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    deleting.value = false
  }
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast(label, 'success')
  } catch {
    toast('Copy failed — select the text manually', 'warning')
  }
}

function openPublicModal(): void {
  const store = selectedStore.value
  if (!store) return
  if (app.activeRoom.value || app.activeSession.value) {
    toast('Leave your current Pub or guest session before publishing a Public Pub', 'warning')
    return
  }
  const payload = selectedPayload.value
  publicForm.title = `${payload?.name ?? store.name} · Public Pub`.slice(0, 80)
  publicForm.mode = 'duplex'
  publicForm.video = true
  publicForm.audio = true
  publicForm.data = true
  publicForm.poolSize = 3
  publicRoomError.value = ''
  showPublicModal.value = true
}

async function publishPublicRoom(): Promise<void> {
  const store = selectedStore.value
  if (!store || publishingRoom.value) return
  publicRoomError.value = ''
  if (!publicForm.video && !publicForm.audio && !publicForm.data) {
    publicRoomError.value = 'Enable at least one capability — video, audio or data (chat + files).'
    return
  }
  publishingRoom.value = true
  try {
    await app.publishStorePublicRoom(store.address, {
      title: publicForm.title.trim() || undefined,
      mode: publicForm.mode,
      caps: { video: publicForm.video, audio: publicForm.audio, data: publicForm.data },
      poolSize: publicForm.poolSize,
    })
    showPublicModal.value = false
    toast('Your Public Pub is live under your store name', 'success')
    location.hash = '#/'
  } catch (err) {
    publicRoomError.value = describeError(err)
  } finally {
    publishingRoom.value = false
  }
}

function joinPublic(room: RoomGroup): void {
  joinTarget.value = room
}

function onJoinModalClose(): void {
  joinTarget.value = null
  if (app.activeSession.value) location.hash = '#/'
}

async function messageBuyer(order: OrderRecord): Promise<void> {
  await messengerService.ensureContact(order.buyerPubkey, order.buyerName)
  location.hash = `#/messenger?peer=${order.buyerPubkey}`
}

onMounted(() => {
  window.addEventListener('hashchange', syncStoreFromHash)
  syncStoreFromHash()
  if (selectedAddress.value && !selectedStore.value && !pendingStoreAddress.value) selectedAddress.value = ''
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', syncStoreFromHash)
})
</script>

<template>
  <div class="stores-view">
    <!-- Store detail -->
    <template v-if="selectedStore">
      <section class="store-detail container">
        <button type="button" class="btn btn-ghost btn-sm back-btn" @click="backToList">
          <ArrowLeft :size="15" /> All stores
        </button>

        <div class="detail-head panel fade-up">
          <div class="detail-main">
            <div class="detail-badges">
              <span v-if="selectedStore.isMine" class="badge badge-violet"><UserRound :size="12" /> Your store</span>
              <span v-if="selectedStore.isPrivate" class="badge badge-amber">
                <LockKeyhole :size="12" /> Encrypted
              </span>
              <span v-else class="badge badge-green"><Globe :size="12" /> Public</span>
              <span v-if="selectedStore.isMine" class="badge badge-cyan">
                <BadgeCheck :size="12" /> {{ selectedStore.storeId }}
              </span>
            </div>
            <h1 class="detail-title">{{ detailName }}</h1>
            <p v-if="detailDescription" class="detail-desc">{{ detailDescription }}</p>
            <div class="seller-line">
              <span class="host-avatar" :class="{ private: selectedStore.isPrivate }">
                {{ storeInitial(selectedStore) }}
              </span>
              <div>
                <div class="seller-name">
                  Sold by <strong>{{ detailName }}</strong>
                </div>
                <div class="seller-npub mono">{{ shortNpub(selectedStore.npub, 22, 8) }}</div>
              </div>
              <span class="detail-updated mono">updated {{ formatWhen(selectedStore.updatedAt) }}</span>
            </div>
          </div>
          <div v-if="!selectedStore.isMine" class="detail-actions">
            <button
              type="button"
              class="btn btn-ghost btn-sm report-store-btn"
              data-testid="report-store-btn"
              @click="openReport(selectedStore, null)"
            >
              <Flag :size="14" /> Report store
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              data-testid="platform-report-store-btn"
              @click="openPlatformReport(selectedStore, null)"
            >
              <Flag :size="14" /> Report to moderators
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              data-testid="platform-report-store-owner-btn"
              @click="openPlatformProfileReport(selectedStore.pubkey, `store owner ${selectedStore.npub}`)"
            >
              <Flag :size="14" /> Report owner
            </button>
          </div>
          <div v-if="selectedStore.isMine" class="detail-actions">
            <button
              v-if="!selectedStore.isPrivate || selectedPayload"
              type="button"
              class="btn btn-outline btn-sm edit-store-btn"
              data-testid="edit-store-btn"
              @click="openEditor()"
            >
              <Pencil :size="14" /> Edit store
            </button>
            <button
              v-if="!confirmDelete"
              type="button"
              class="btn btn-danger btn-sm delete-store-btn"
              @click="confirmDelete = true"
            >
              <Trash2 :size="14" /> Delete store
            </button>
            <template v-else>
              <button
                type="button"
                class="btn btn-danger btn-sm confirm-delete-btn"
                :disabled="deleting"
                @click="deleteStore"
              >
                <LoaderCircle v-if="deleting" :size="14" class="spin" />
                <Trash2 v-else :size="14" /> Confirm delete
              </button>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="deleting" @click="confirmDelete = false">
                Cancel
              </button>
            </template>
          </div>
        </div>

        <!-- Store GPS location (optional, rendered on OpenStreetMap) -->
        <div v-if="detailLocation" class="store-location-panel panel fade-up" data-testid="store-location-panel">
          <div class="store-location-head">
            <span class="payment-icon"><MapPin :size="19" /></span>
            <div>
              <h3>Store location</h3>
              <p>
                {{ detailLocation.label || 'Pinned store location' }} ·
                <span class="mono">{{ formatCoords(detailLocation) }}</span>
              </p>
            </div>
            <a
              class="btn btn-outline btn-sm"
              :href="`https://www.openstreetmap.org/?mlat=${detailLocation.lat}&mlon=${detailLocation.lng}#map=15/${detailLocation.lat}/${detailLocation.lng}`"
              target="_blank"
              rel="noopener"
            >
              <MapPin :size="14" /> Open in OSM
            </a>
          </div>
          <OsmMap
            :points="[
              {
                lat: detailLocation.lat,
                lng: detailLocation.lng,
                label: detailLocation.label || 'Store location',
                kind: 'store',
              },
            ]"
            :fit="true"
            height="220px"
            :aria-label="`OpenStreetMap location for ${detailName}`"
          />
        </div>

        <!-- Public seller room (published under the seller/store name) -->
        <div
          v-if="publicRoom || selectedStore.isMine"
          class="public-room-panel panel fade-up"
          :class="{ live: !!publicRoom }"
        >
          <div class="public-room-info">
            <span v-if="publicRoom" class="badge badge-green">
              <span class="live-dot"></span> Public Pub live
            </span>
            <span v-else class="badge"><Radio :size="12" /> Public Pub</span>
            <h3>{{ publicRoom ? publicRoom.title : 'Open a Public Pub under your store name' }}</h3>
            <p v-if="publicRoom">
              Pub Host <strong>{{ publicRoom.hostName || detailName }}</strong> ·
              {{ publicRoom.openSlots }} open slot{{ publicRoom.openSlots === 1 ? '' : 's' }} · {{ publicRoom.mode ? MODE_LABELS[publicRoom.mode] : 'Public Pub' }}
              — anyone viewing your store can pull up a seat without a password.
            </p>
            <p v-else>
              Open a public P2P Pub linked to this store. It appears in Pubs Open Now and right here under
              <strong>{{ detailName }}</strong>, so viewers can enter your Pub directly.
            </p>
          </div>
          <div class="public-room-actions">
            <template v-if="publicRoom">
              <a v-if="publicRoom.isMine" class="btn btn-outline btn-sm" href="#/">
                <Radio :size="14" /> Open hosted Pub
              </a>
              <button v-else type="button" class="btn btn-primary btn-sm join-public-btn" @click="joinPublic(publicRoom)">
                <Radio :size="14" /> Enter the Pub
              </button>
            </template>
            <button
              v-else-if="selectedStore.isMine"
              type="button"
              class="btn btn-soft btn-sm publish-room-btn"
              @click="openPublicModal"
            >
              <Radio :size="14" /> Open a Public Pub
            </button>
          </div>
        </div>

        <!-- Private store lock -->
        <form
          v-if="selectedStore.isPrivate && !selectedPayload"
          class="unlock-panel panel fade-up"
          @submit.prevent="unlockStore"
        >
          <div class="unlock-head">
            <span class="unlock-icon"><LockKeyhole :size="20" /></span>
            <div>
              <h3>This store is password-encrypted</h3>
              <p>
                Unlock it locally with the seller's password to view products, prices and BTC payment details. Nothing
                is sent to a server.
              </p>
            </div>
          </div>
          <div class="unlock-row">
            <input
              id="store-unlock-password"
              v-model="unlockPassword"
              class="input"
              type="password"
              placeholder="Store password"
              autocomplete="off"
            />
            <button type="submit" class="btn btn-primary unlock-submit-btn" :disabled="unlocking">
              <LoaderCircle v-if="unlocking" :size="16" class="spin" />
              <LockOpen v-else :size="16" />
              <span>{{ unlocking ? 'Unlocking…' : 'Unlock store' }}</span>
            </button>
          </div>
          <div v-if="unlockError" class="banner banner-error">
            <CircleX :size="16" />
            <span>{{ unlockError }}</span>
          </div>
        </form>

        <!-- Decrypted / public store content -->
        <template v-if="selectedPayload">
          <div class="payment-panel panel fade-up">
            <div class="payment-head">
              <span class="payment-icon"><Wallet :size="19" /></span>
              <div>
                <h3>Pay in BTC directly with the seller</h3>
                <p>
                  Prices are shown in {{ selectedPayload.defaultCurrency }} and converted from live BTC rates — transfers
                  always settle in BTC. Add a product to your cart first; payment is arranged on delivery/confirmation
                  via Nostr messages.
                </p>
              </div>
            </div>
            <div class="payment-details">
              <div class="payment-method">
                <span class="field-label">{{ paymentLabel(selectedPayload.payment.method) }}</span>
                <code class="mono payment-value">{{ selectedPayload.payment.value }}</code>
              </div>
              <button
                type="button"
                class="btn btn-outline btn-sm copy-payment-btn"
                @click="copyText(selectedPayload.payment.value, 'Payment details copied')"
              >
                <Copy :size="14" /> Copy
              </button>
            </div>
            <div class="fx-line">
              <Bitcoin :size="13" />
              <span>
                1 BTC ≈ {{ formatFiat(fx.rates.EUR, 'EUR') }} / {{ formatFiat(fx.rates.USD, 'USD') }} /
                {{ formatFiat(fx.rates.GBP, 'GBP') }} / {{ formatFiat(fx.rates.CHF, 'CHF') }}
                <span class="fx-source">({{ fx.source === 'live' ? 'live rates' : 'fallback rates' }})</span>
              </span>
            </div>
          </div>

          <div v-if="storeError" class="banner banner-error store-error">
            <CircleX :size="16" />
            <span>{{ storeError }}</span>
          </div>

          <!-- Seller view: orders from buyers -->
          <div v-if="selectedStore.isMine && orderRows.length" class="store-orders panel fade-up">
            <div class="orders-head">
              <div>
                <h3><Package :size="17" /> Buyer orders ({{ orderRows.length }})</h3>
                <p>
                  Marketplace checkout creates encrypted immutable order snapshots and non-custodial 2-of-3 Bitcoin
                  escrow (buyer + seller + independent arbitrator). Message each buyer to coordinate.
                </p>
              </div>
            </div>
            <div class="order-list">
              <div v-for="row in orderRows" :key="row.order.address" class="order-card">
                <div class="order-row" :data-order-id="row.order.orderId">
                  <div v-if="row.image" class="order-thumb"><img :src="row.image" alt="" /></div>
                  <span class="badge" :class="row.order.status === 'paid' ? 'badge-green' : 'badge-amber'">
                    <component :is="row.order.status === 'paid' ? CircleCheck : ShoppingCart" :size="12" />
                    {{ row.order.status === 'paid' ? 'Paid' : 'Pending' }}
                  </span>
                  <div class="order-main">
                    <strong>{{ row.productName }}</strong>
                    <span>{{ row.order.buyerName }} · {{ shortNpub(row.order.buyerNpub, 12, 5) }}</span>
                  </div>
                  <div v-if="row.price !== null && row.currency" class="order-price">
                    <span>{{ formatFiat(row.price, row.currency as FiatCurrency) }}</span>
                    <span class="mono">≈ {{ formatBtc(row.price, row.currency as FiatCurrency) }}</span>
                  </div>
                  <button
                    type="button"
                    class="btn btn-outline btn-sm message-buyer-btn"
                    @click="messageBuyer(row.order)"
                  >
                    <MessageSquare :size="14" /> Message buyer
                  </button>
                </div>
                <EscrowPanel
                  :order-id="row.order.orderId"
                  :buyer-pubkey="row.order.buyerPubkey"
                  :seller-pubkey="row.order.storePubkey"
                  :order-status="row.order.status"
                  :product-name="row.productName"
                  :price="row.price"
                  :currency="row.currency"
                  :store-payment-method="row.paymentMethod"
                  :store-payment-value="row.paymentValue"
                />
              </div>
            </div>
          </div>

          <div class="products-head">
            <div>
              <h2>Products <span class="count-pill">{{ productCards.length }}</span></h2>
              <p>Add products to your cart, then checkout with non-custodial 2-of-3 Bitcoin escrow.</p>
              <p v-if="selectedHiddenProductCount > 0" class="moderation-note" data-testid="hidden-products-note">
                <Flag :size="13" />
                <span>
                  {{ selectedHiddenProductCount }} product{{ selectedHiddenProductCount === 1 ? '' : 's' }} hidden by
                  community reports.
                </span>
              </p>
              <p v-if="selectedStore.isMine && deprecatedProductCards.length > 0" class="moderation-note" data-testid="deprecated-products-note">
                <Trash2 :size="13" />
                <span>
                  {{ deprecatedProductCards.length }} deprecated product{{ deprecatedProductCards.length === 1 ? '' : 's' }} hidden from buyers.
                  <button
                    type="button"
                    class="btn btn-soft btn-sm prune-deprecated-btn"
                    :disabled="pruningProducts"
                    @click="pruneDeprecatedFromNostr"
                  >
                    <LoaderCircle v-if="pruningProducts" :size="13" class="spin" />
                    <Trash2 v-else :size="13" />
                    Remove old products &amp; request Nostr deletion
                  </button>
                </span>
              </p>
              <p v-else-if="selectedStore.isMine && legacyProductCount > 0" class="moderation-note">
                <span>{{ legacyProductCount }} legacy product(s) without version metadata.</span>
                <button type="button" class="btn btn-soft btn-sm" :disabled="pruningProducts" @click="pruneDeprecatedFromNostr">
                  Clean up &amp; request Nostr deletion
                </button>
              </p>
            </div>
            <button
              v-if="selectedStore.isMine"
              type="button"
              class="btn btn-soft btn-sm add-product-btn"
              data-testid="add-product-btn"
              @click="openEditor('new')"
            >
              <Plus :size="14" /> Add product
            </button>
          </div>

          <div v-if="selectedStore.isMine && deprecatedProductCards.length > 0" class="deprecated-products-box panel">
            <strong><Trash2 :size="13" /> Deprecated products (not visible to buyers)</strong>
            <ul>
              <li v-for="product in deprecatedProductCards" :key="product.id">
                {{ product.name }} · v{{ productVersionOf(product) }} — removed from catalogue; use “Remove old products” above to publish deletion requests.
              </li>
            </ul>
          </div>

          <div v-if="!productCards.length" class="empty-card panel">
            <span class="empty-icon"><Package :size="24" /></span>
            <h3>{{ selectedHiddenProductCount > 0 ? 'All products were hidden by community reports' : 'No products in this store yet' }}</h3>
          </div>

          <div v-else class="products-grid">
            <article
              v-for="card in productCards"
              :key="card.product.id"
              class="product-card panel fade-up"
              :data-product-id="card.product.id"
            >
              <div class="product-media" :class="{ empty: !card.images.length }">
                <template v-if="card.images.length">
                  <img
                    v-for="img in card.images"
                    :key="img.ref.id"
                    class="product-image"
                    :src="img.src"
                    :alt="img.ref.alt"
                    loading="lazy"
                  />
                </template>
                <div v-else class="media-placeholder"><Image :size="28" /></div>
              </div>
              <div class="product-body">
                <div class="product-top">
                  <h3 class="product-name">{{ card.product.name }}</h3>
                  <div class="product-badges">
                    <span v-if="card.product.category" class="badge product-cat">{{ card.product.category }}</span>
                    <span v-if="card.categoryLabels.length > 1" class="badge">+{{ card.categoryLabels.length - 1 }} more</span>
                    <span class="product-currency badge">{{ card.product.currency }} {{ CURRENCY_SYMBOLS[card.product.currency] }}</span>
                    <span class="badge">v{{ card.version }}</span>
                    <span v-if="!card.available" class="badge badge-red">Out of stock</span>
                    <span v-if="card.product.availability === 'made_to_order'" class="badge badge-amber">Made to order</span>
                  </div>
                </div>
                <p v-if="card.product.description" class="product-desc">{{ card.product.description }}</p>
                <div class="product-price">
                  <strong class="price-fiat">{{ formatFiat(card.product.price, card.product.currency) }}</strong>
                  <span class="price-btc mono">≈ {{ formatBtc(card.product.price, card.product.currency) }}</span>
                  <span class="price-sats mono">{{ formatSats(card.product.price, card.product.currency) }}</span>
                </div>
                <div class="product-actions">
                  <template v-if="selectedStore.isMine">
                    <span class="badge badge-violet"><UserRound :size="12" /> Your product</span>
                    <button
                      type="button"
                      class="btn btn-outline btn-sm edit-product-btn"
                      :data-edit-product="card.product.id"
                      @click="openEditor(card.product.id)"
                    >
                      <Pencil :size="14" /> Edit product
                    </button>
                  </template>
                  <template v-else-if="card.cartItem">
                    <span class="badge badge-amber">
                      <ShoppingCart :size="12" />
                      In your cart · {{ card.cartItem.quantity }}
                    </span>
                    <a class="btn btn-outline btn-sm" href="#/cart"><Package :size="14" /> View cart</a>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="btn btn-primary btn-sm lock-btn"
                    :disabled="lockingProductId === card.product.id || !card.available"
                    @click="lockProduct(selectedStore, card.product)"
                  >
                    <LoaderCircle v-if="lockingProductId === card.product.id" :size="14" class="spin" />
                    <ShoppingCart v-else :size="14" />
                    {{ lockingProductId === card.product.id ? 'Adding…' : card.available ? 'Add to cart' : 'Unavailable' }}
                  </button>
                  <button
                    v-if="!selectedStore.isMine"
                    type="button"
                    class="btn btn-ghost btn-sm report-product-btn"
                    :data-report-product="card.product.id"
                    @click="openReport(selectedStore, card.product)"
                  >
                    <Flag :size="14" /> Report
                  </button>
                  <button
                    v-if="!selectedStore.isMine"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :data-testid="`platform-report-product-card-${card.product.id}`"
                    @click="openPlatformReport(selectedStore, card.product)"
                  >
                    <Flag :size="14" /> Report to moderators
                  </button>
                </div>
              </div>
            </article>
          </div>
        </template>
      </section>
    </template>

    <!-- Store list -->
    <template v-else>
      <section class="page-hero container">
        <div class="hero-copy">
          <span class="eyebrow"><Store :size="13" /> Nostr Pub marketplace</span>
          <h1 class="page-title">Stores on Nostr.<br /><span class="grad-text">Paid in Bitcoin.</span></h1>
          <p class="page-lead">
            Anyone can publish a store to Nostr relays — public or encrypted with a password, with product images,
            prices in EUR / USD / GBP / CHF, hierarchical categories, product versions and an optional OpenStreetMap GPS
            location. Buyers search every store's products or sort by distance, add products to a persistent cart and
            checkout with non-custodial 2-of-3 Bitcoin escrow.
          </p>
          <div class="hero-actions">
            <button type="button" class="btn btn-primary btn-lg publish-store-btn" @click="openEditor()">
              <Plus :size="18" /> {{ myStore ? 'Edit my store' : 'Publish a store' }}
            </button>
            <a class="btn btn-outline btn-lg" href="#/products">
              <Package :size="16" /> Browse product catalog
            </a>
            <button type="button" class="btn btn-outline btn-lg" @click="refresh">
              <RefreshCw :size="16" /> Refresh
            </button>
          </div>
          <div class="hero-stats">
            <span class="stat-chip" data-testid="stat-stores"><Store :size="13" /> <strong>{{ visibleStores.length }}</strong> store{{ visibleStores.length === 1 ? '' : 's' }}</span>
            <span class="stat-chip"><Package :size="13" /> <strong>{{ publicProductCount }}</strong> visible product{{ publicProductCount === 1 ? '' : 's' }}</span>
            <span class="stat-chip"><span class="mono">#{{ hashtag }}</span></span>
            <span class="stat-chip"><Bitcoin :size="13" /> 1 BTC ≈ {{ formatFiat(fx.rates.USD, 'USD') }}</span>
          </div>
        </div>
        <div class="store-feature panel">
          <div class="feature-head">
            <span class="badge badge-green"><span class="live-dot"></span> live on relays</span>
            <span class="mono feature-kind">kind 30070 · store</span>
          </div>
          <div class="feature-row"><ShieldCheck :size="15" /><span>Password-encrypted stores &amp; images (AES-256-GCM)</span></div>
          <div class="feature-row"><Image :size="15" /><span>Product photos published as kind 30071 events</span></div>
          <div class="feature-row"><ShoppingCart :size="15" /><span>Persistent cart → multi-seller checkout → 2-of-3 Bitcoin escrow</span></div>
          <div class="feature-row"><MessageSquare :size="15" /><span>Encrypted NIP-04 DMs + Private Pub invites</span></div>
        </div>
      </section>

      <section v-if="myRestrictions && (myRestrictions.storeBans.length || myRestrictions.profile.removed || myRestrictions.profile.suspended || myRestrictions.profile.restricted)" class="container">
        <div class="banner banner-warn" data-testid="stores-moderation-restriction">
          <ShieldCheck :size="16" />
          <span>
            <template v-if="myRestrictions.profile.removed || myRestrictions.profile.suspended || myRestrictions.profile.restricted">
              {{ myRestrictions.profile.blockingReason }}. Publishing products is disabled; appeal with active moderators from the Moderation page.
            </template>
            <template v-if="myRestrictions.storeBans.length">
              Store-scoped publishing restriction: {{ myRestrictions.storeBans.map((b) => `${b.storeAddress} — ${b.reason}${b.expiresAt ? ` (expires ${new Date(b.expiresAt).toLocaleString()})` : ' (permanent)'}` ).join('; ') }}. Other stores are unaffected; appeal with active moderators.
            </template>
          </span>
        </div>
      </section>

      <section class="stores-feed container">
        <div class="feed-head">
          <div>
            <h2 class="feed-title">Store directory</h2>
            <p class="feed-sub">
              Live from relays tagged <code class="inline-code">#{{ hashtag }}</code>. Private stores stay encrypted
              until you unlock them with their password.
            </p>
          </div>
          <div class="search-wrap">
            <Search :size="15" class="search-icon" />
            <input v-model="search" class="input search-input" placeholder="Search store, product or seller…" />
          </div>
        </div>
        <div v-if="hiddenStoreCount > 0" class="moderation-note feed-moderation-note" data-testid="hidden-stores-note">
          <Flag :size="13" />
          <span>
            {{ hiddenStoreCount }} reported store{{ hiddenStoreCount === 1 ? '' : 's' }} hidden by community reports.
          </span>
        </div>

        <div v-if="loading && visibleStores.length === 0" class="stores-grid">
          <div v-for="n in 3" :key="n" class="store-card panel skeleton">
            <div class="sk sk-badge"></div>
            <div class="sk sk-title"></div>
            <div class="sk sk-line"></div>
            <div class="sk sk-line short"></div>
            <div class="sk sk-foot"></div>
          </div>
        </div>

        <div v-else-if="visibleStores.length === 0" class="empty-card panel">
          <span class="empty-icon"><Store :size="28" /></span>
          <h3>{{ loading ? 'Listening for stores…' : `No stores on #${hashtag} yet` }}</h3>
          <p>
            Publish the first store to Nostr: add products, set prices in EUR/USD/GBP/CHF, upload images and receive BTC
            directly to your wallet address or LNURL.
          </p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" @click="openEditor()"><Plus :size="16" /> Publish a store</button>
            <button type="button" class="btn btn-outline" @click="refresh"><RefreshCw :size="15" /> Refresh feed</button>
          </div>
        </div>

        <div v-else-if="filteredStores.length === 0" class="empty-card panel">
          <span class="empty-icon"><Search :size="24" /></span>
          <h3>No stores match your search</h3>
          <p>Try a different product, store name or npub.</p>
        </div>

        <div v-else class="stores-grid">
          <article
            v-for="store in filteredStores"
            :key="store.address"
            class="store-card panel fade-up"
            :class="{ 'is-private': store.isPrivate, 'is-mine': store.isMine }"
            :data-store-id="store.storeId"
            @click="openStore(store)"
          >
            <div class="card-top">
              <span v-if="store.isMine" class="badge badge-violet"><UserRound :size="12" /> Your store</span>
              <span v-if="store.isPrivate" class="badge badge-amber"><LockKeyhole :size="12" /> Encrypted</span>
              <span v-else class="badge badge-green"><Globe :size="12" /> Public</span>
              <span v-if="roomForStore(store)" class="badge badge-cyan public-live-badge">
                <span class="live-dot"></span> Public Pub live
              </span>
            </div>

            <h3 class="store-card-title">
              <LockKeyhole v-if="store.isPrivate && !storeService.payloadFor(store)" :size="17" class="title-lock" />
              <span class="truncate">{{ displayStoreName(store) }}</span>
            </h3>
            <p class="store-card-desc">
              {{
                storeService.payloadFor(store)?.description ||
                (store.isPrivate && !storeService.payloadFor(store)
                  ? 'Password-encrypted store — unlock to view products and prices.'
                  : store.description || 'No description provided.')
              }}
            </p>

            <div class="store-seller">
              <span class="host-avatar" :class="{ private: store.isPrivate }">{{ storeInitial(store) }}</span>
              <div class="seller-info">
                <span class="seller-name">{{ displayStoreName(store) }}</span>
                <span class="seller-npub mono">{{ shortNpub(store.npub, 16, 6) }}</span>
              </div>
            </div>

            <div class="card-foot">
              <div class="card-meta">
                <span v-if="store.productCount !== null">
                  <Package :size="12" /> {{ store.productCount }} product{{ store.productCount === 1 ? '' : 's' }}
                </span>
                <span v-else><LockKeyhole :size="12" /> Locked</span>
                <template v-if="storeLocation(store)">
                  <span class="meta-sep">·</span>
                  <span class="store-card-location">
                    <MapPin :size="12" />
                    {{ storeLocation(store)!.label || formatCoords(storeLocation(store)!) }}
                  </span>
                </template>
                <span class="meta-sep">·</span>
                <span>{{ formatWhen(store.updatedAt) }}</span>
              </div>
              <button type="button" class="btn btn-soft btn-sm view-store-btn" @click.stop="openStore(store)">
                View store <ArrowLeft :size="14" class="arrow-flip" />
              </button>
            </div>
          </article>
        </div>
      </section>
    </template>

    <StoreEditorModal
      v-if="showEditor"
      :store="myStore"
      :focus-product-id="editorFocusProductId"
      :add-product="editorAddProduct"
      @close="showEditor = false; editorFocusProductId = ''; editorAddProduct = false"
      @saved="onStoreSaved"
    />

    <ReportModal
      v-if="reportTarget"
      :store="reportTarget.store"
      :product="reportTarget.product"
      @close="closeReport"
      @reported="closeReport"
    />

    <PlatformReportModal
      v-if="platformReportTarget"
      :target-type="platformReportTarget.targetType"
      :target-id="platformReportTarget.targetId"
      :target-pubkey="platformReportTarget.targetPubkey"
      :store-address="platformReportTarget.storeAddress"
      :product-id="platformReportTarget.productId"
      :target-label="platformReportTarget.targetLabel"
      @close="platformReportTarget = null"
      @submitted="platformReportTarget = null"
    />

    <JoinModal v-if="joinTarget" :room="joinTarget" @close="onJoinModalClose" />

    <BaseModal
      v-if="showPublicModal"
      title="Open a Public Pub"
      subtitle="Viewers can enter your Pub directly from this store, listed under your store name."
      size="lg"
      :close-disabled="publishingRoom"
      @close="showPublicModal = false"
    >
      <label class="field">
        <span class="field-label">Pub title</span>
        <input v-model="publicForm.title" class="input" maxlength="80" placeholder="Public Pub" />
      </label>

      <div class="form-grid two">
        <label class="field">
          <span class="field-label">Pub mode</span>
          <select v-model="publicForm.mode" class="input">
            <option value="duplex">{{ MODE_LABELS.duplex }} (duplex)</option>
            <option value="broadcast">{{ MODE_LABELS.broadcast }} (broadcast)</option>
            <option value="relay">{{ MODE_LABELS.relay }} (relay)</option>
          </select>
        </label>
        <div class="field">
          <span class="field-label">Published under</span>
          <div class="host-locked"><Store :size="14" /> {{ detailName }}</div>
        </div>
      </div>

      <div class="field">
        <span class="field-label">Media capabilities</span>
        <div class="chips-row">
          <label class="check-chip"><input v-model="publicForm.video" type="checkbox" /> Video</label>
          <label class="check-chip"><input v-model="publicForm.audio" type="checkbox" /> Audio</label>
          <label class="check-chip"><input v-model="publicForm.data" type="checkbox" /> Data (chat + files)</label>
        </div>
      </div>

      <div class="field">
        <span class="field-label">Open offer slots</span>
        <div class="slots-row public-slots">
          <button
            v-for="n in 6"
            :key="n"
            type="button"
            class="slot-btn"
            :class="{ active: publicForm.poolSize === n }"
            @click="publicForm.poolSize = n"
          >
            {{ n }}
          </button>
        </div>
      </div>

      <div class="banner banner-info">
        <Radio :size="16" />
        <span>
          This publishes <strong>{{ publicForm.poolSize }}</strong> plaintext kind-30069 offer slot{{
            publicForm.poolSize === 1 ? '' : 's'
          }}
          tagged with your store id <code class="inline-code">{{ storeIdForPubkey(nostr.pubkey.value) }}</code>. The Pub
          appears in Pubs Open Now and under your store name.
        </span>
      </div>

      <div v-if="publicRoomError" class="banner banner-error">
        <CircleX :size="16" />
        <span>{{ publicRoomError }}</span>
      </div>

      <template #footer>
        <button type="button" class="btn btn-ghost" :disabled="publishingRoom" @click="showPublicModal = false">
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-primary publish-public-submit"
          :disabled="publishingRoom"
          @click="publishPublicRoom"
        >
          <LoaderCircle v-if="publishingRoom" :size="16" class="spin" />
          <Radio v-else :size="16" />
          <span>{{ publishingRoom ? 'Opening Public Pub…' : 'Open a Public Pub' }}</span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.stores-view {
  padding-bottom: 72px;
}

/* List hero */
.page-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 36px;
  align-items: center;
  padding-top: 42px;
  padding-bottom: 34px;
}
.page-title {
  margin-top: 12px;
  font-size: clamp(32px, 4vw, 48px);
  line-height: 1.06;
  letter-spacing: -0.03em;
  font-weight: 800;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.page-lead {
  margin-top: 16px;
  max-width: 620px;
  color: var(--text-soft);
  font-size: 15px;
  line-height: 1.62;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 22px;
}
.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
}
.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--muted);
  font-size: 12.5px;
}
.stat-chip strong {
  color: var(--text);
  font-weight: 700;
}
.store-feature {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 18px;
  border-radius: 18px;
}
.feature-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.feature-kind {
  font-size: 11.5px;
  color: var(--muted);
}
.feature-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  font-size: 12.5px;
  color: var(--text-soft);
  line-height: 1.45;
}
.feature-row svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}

/* Feed */
.stores-feed {
  padding-top: 8px;
}
.feed-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.feed-title {
  font-size: 22px;
  font-weight: 750;
  letter-spacing: -0.02em;
}
.feed-sub {
  margin-top: 5px;
  color: var(--muted);
  font-size: 13px;
  max-width: 620px;
}
.search-wrap {
  position: relative;
  min-width: 240px;
}
.search-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--faint);
  pointer-events: none;
}
.search-input {
  padding-left: 34px;
}
.stores-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.store-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    transform 0.16s ease,
    background 0.16s ease;
}
.store-card:hover {
  border-color: rgba(212, 164, 95, 0.42);
  transform: translateY(-2px);
}
.store-card.is-private {
  background:
    linear-gradient(160deg, rgba(224, 179, 109, 0.05), transparent 55%),
    var(--panel);
}
.card-top {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  display: inline-block;
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.16);
}
.store-card-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17px;
  font-weight: 720;
  letter-spacing: -0.015em;
}
.title-lock {
  color: var(--amber);
  flex: none;
}
.store-card-desc {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
  min-height: 40px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.store-seller,
.seller-line {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.host-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: linear-gradient(135deg, rgba(212, 164, 95, 0.85), rgba(127, 168, 160, 0.75));
  color: #1a120c;
  font-weight: 800;
  font-size: 14px;
  flex: none;
}
.host-avatar.private {
  background: linear-gradient(135deg, rgba(224, 179, 109, 0.85), rgba(217, 122, 108, 0.7));
}
.seller-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.seller-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.seller-npub {
  font-size: 11px;
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 11px;
  border-top: 1px solid var(--border);
  flex-wrap: wrap;
}
.card-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11.5px;
  flex-wrap: wrap;
}
.card-meta span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.meta-sep {
  color: var(--faint);
}
.arrow-flip {
  transform: rotate(180deg);
}
.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 42px 24px;
  border-radius: 18px;
}
.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 58px;
  height: 58px;
  border-radius: 18px;
  background: rgba(212, 164, 95, 0.14);
  color: #f4e2c2;
}
.empty-card h3 {
  font-size: 18px;
  font-weight: 700;
}
.empty-card p {
  max-width: 520px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
  margin-top: 6px;
}
.skeleton {
  min-height: 190px;
  cursor: default;
}
.sk {
  border-radius: 8px;
  background: linear-gradient(90deg, rgba(235, 213, 186, 0.08), rgba(235, 213, 186, 0.16), rgba(235, 213, 186, 0.08));
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite;
}
.sk-badge {
  width: 84px;
  height: 22px;
}
.sk-title {
  width: 62%;
  height: 22px;
}
.sk-line {
  width: 100%;
  height: 12px;
}
.sk-line.short {
  width: 72%;
}
.sk-foot {
  width: 100%;
  height: 32px;
  margin-top: auto;
}
@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}

/* Detail */
.store-detail {
  padding-top: 26px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.back-btn {
  align-self: flex-start;
}
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  padding: 22px;
}
.detail-main {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  flex: 1;
}
.detail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.detail-title {
  font-size: clamp(24px, 3vw, 34px);
  font-weight: 800;
  letter-spacing: -0.025em;
  line-height: 1.12;
}
.detail-desc {
  color: var(--text-soft);
  font-size: 14px;
  line-height: 1.6;
  max-width: 760px;
  white-space: pre-line;
}
.seller-line {
  margin-top: 4px;
  flex-wrap: wrap;
}
.seller-line .seller-name {
  font-size: 13px;
  color: var(--muted);
}
.seller-line .seller-name strong {
  color: var(--text-soft);
}
.detail-updated {
  margin-left: auto;
  font-size: 11px;
  color: var(--faint);
}
.detail-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.public-room-panel {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 16px 18px;
  border-radius: 16px;
}
.public-room-panel.live {
  border-color: rgba(143, 184, 138, 0.32);
  background:
    linear-gradient(120deg, rgba(143, 184, 138, 0.07), transparent 50%),
    var(--panel);
}
.public-room-info {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.public-room-info h3 {
  font-size: 16px;
  font-weight: 700;
}
.public-room-info p {
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
}
.public-room-info p strong {
  color: var(--text-soft);
}
.public-room-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.unlock-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border-radius: 16px;
}
.unlock-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.unlock-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  background: var(--amber-soft);
  color: var(--amber);
  flex: none;
}
.unlock-head h3 {
  font-size: 16px;
  font-weight: 700;
}
.unlock-head p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
  max-width: 660px;
}
.unlock-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.unlock-row .input {
  flex: 1;
  min-width: 200px;
}

.payment-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 16px;
}
.payment-head {
  display: flex;
  gap: 11px;
  align-items: flex-start;
}
.payment-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: rgba(247, 147, 26, 0.16);
  color: #e0b36d;
  flex: none;
}
.payment-head h3 {
  font-size: 15.5px;
  font-weight: 700;
}
.payment-head p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
  max-width: 760px;
}
.payment-details {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.payment-method {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.payment-value {
  font-size: 13px;
  color: var(--text);
  word-break: break-all;
}
.fx-line {
  display: inline-flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
}
.fx-line svg {
  flex: none;
  margin-top: 2px;
  color: var(--amber);
}
.fx-source {
  color: var(--faint);
}

.store-orders {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border-radius: 16px;
}
.orders-head h3 {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 16px;
  font-weight: 700;
}
.orders-head h3 svg {
  color: var(--accent-2);
}
.orders-head p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 12.5px;
}
.order-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.order-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.order-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.order-thumb {
  width: 38px;
  height: 38px;
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border);
  flex: none;
}
.order-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.order-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 140px;
  flex: 1;
}
.order-main strong {
  font-size: 13px;
  font-weight: 650;
}
.order-main span {
  font-size: 11.5px;
  color: var(--muted);
}
.order-price {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  font-size: 12px;
  color: var(--text-soft);
}
.order-price .mono {
  font-size: 11px;
  color: var(--muted);
}

.store-location-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: 16px;
}
.store-location-head {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
}
.store-location-head > div {
  flex: 1;
  min-width: 180px;
}
.store-location-head h3 {
  font-size: 15px;
  font-weight: 700;
}
.store-location-head p {
  margin-top: 2px;
  color: var(--muted);
  font-size: 12.5px;
}
.products-head {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.products-head > div {
  min-width: 0;
  flex: 1;
}
.add-product-btn {
  flex: none;
}
.products-head h2 {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-size: 20px;
  font-weight: 750;
  letter-spacing: -0.02em;
}
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 7px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 700;
}
.products-head p {
  margin-top: 4px;
  color: var(--muted);
  font-size: 13px;
}
.products-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.product-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 18px;
}
.product-media {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
  background: rgba(255, 255, 255, 0.035);
  min-height: 180px;
  max-height: 320px;
  overflow: hidden;
}
.product-media.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 140px;
}
.media-placeholder {
  color: var(--faint);
}
.product-image {
  width: 100%;
  height: 180px;
  object-fit: cover;
  display: block;
}
.product-media:has(.product-image:only-child) .product-image {
  grid-column: 1 / -1;
  height: 240px;
}
.product-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 15px 16px 16px;
  flex: 1;
}
.product-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.product-badges {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 5px;
  flex: none;
}
.product-cat {
  font-size: 10.5px;
}
.product-name {
  font-size: 16.5px;
  font-weight: 720;
  letter-spacing: -0.01em;
}
.product-currency {
  flex: none;
  font-size: 10.5px;
}
.product-desc {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-line;
}
.product-price {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  margin-top: auto;
}
.price-fiat {
  font-size: 19px;
  font-weight: 780;
  letter-spacing: -0.02em;
}
.price-btc {
  font-size: 12.5px;
  font-weight: 600;
  color: #e6bc7f;
}
.price-sats {
  font-size: 11px;
  color: var(--muted);
}
.product-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.product-actions .badge {
  height: 28px;
}

/* Public room modal */
.form-grid.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.host-locked {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 40px;
  padding: 0 12px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-size: 13px;
}
.host-locked svg {
  color: var(--accent-2);
}
.slots-row {
  display: flex;
  gap: 6px;
}
.slot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 38px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-size: 13px;
  font-weight: 700;
}
.slot-btn.active {
  border-color: rgba(212, 164, 95, 0.65);
  background: rgba(212, 164, 95, 0.2);
  color: #f6ead8;
}

@media (max-width: 1020px) {
  .stores-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 860px) {
  .page-hero {
    grid-template-columns: 1fr;
  }
  .store-feature {
    display: none;
  }
}
@media (max-width: 680px) {
  .stores-grid,
  .products-grid {
    grid-template-columns: 1fr;
  }
  .form-grid.two {
    grid-template-columns: 1fr;
  }
  .detail-updated {
    margin-left: 0;
  }
}
</style>
