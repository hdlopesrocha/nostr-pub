<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import {
  CircleX,
  Eye,
  EyeOff,
  ImagePlus,
  LoaderCircle,
  LocateFixed,
  LockKeyhole,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import OsmMap from './OsmMap.vue'
import { storeService, loadStoreDraft, type StoreSummary } from '../lib/storeService'
import {
  storeAddress,
  storeIdForPubkey,
  type PaymentMethod,
  type StorePayload,
  type StoreProduct,
} from '../lib/storeProtocol'
import { CATEGORY_SUGGESTIONS, normalizeCategory } from '../lib/catalog'
import { categoryRegistry, resolveProductCategoryIds } from '../lib/categories'
import {
  PRODUCT_SCHEMA_VERSION,
  productCategoryIds,
  productVersionOf,
  type ProductAvailability,
  type ProductStatus,
} from '../lib/storeProtocol'
import { formatCoords, normalizeGeoPoint } from '../lib/geo'
import { CURRENCY_SYMBOLS, FIAT_CURRENCIES, fiatToMinor, formatBtc, type FiatCurrency } from '../lib/fx'
import {
  MAX_IMAGES_PER_PRODUCT,
  MAX_IMAGES_PER_STORE,
  compressImageFile,
} from '../lib/images'
import { nostr } from '../lib/nostr'
import { randomId } from '../lib/protocol'
import { generateStrongPassword } from '../lib/messengerProtocol'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ store?: StoreSummary | null; focusProductId?: string; addProduct?: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', address: string): void }>()

interface EditableImageRef {
  id: string
  alt: string
}

interface EditableProduct {
  id: string
  name: string
  description: string
  category: string
  categoryId: string
  additionalCategoryIds: string[]
  price: string | number
  currency: FiatCurrency
  images: EditableImageRef[]
  availability: ProductAvailability
  stock: string | number
  shipping: string | number
  schemaVersion: number
  productVersion: number
  status: ProductStatus
  deprecatedAt?: number
  updatedAt?: number
  createdAt: number
}

const categoryOptions = computed(() =>
  categoryRegistry.flat().map((node) => ({
    id: node.id,
    label: `${'— '.repeat(node.depth)}${node.name}`,
    name: node.name,
  })),
)

function resolvePrimaryCategory(product: EditableProduct): string {
  const raw = product.category.trim()
  if (raw) {
    const resolved = categoryRegistry.resolve(raw)?.id ?? categoryRegistry.resolveAlias(raw)
    if (resolved) return resolved
    return categoryRegistry.stableIdForUnknown(raw)
  }
  return product.categoryId || 'other'
}

const me = nostr.pubkey.value
const ownDraft = loadStoreDraft(me)
const existingPayload = props.store ? storeService.payloadFor(props.store) : null
const draftMatches = !!ownDraft && ownDraft.payload.storeId === storeIdForPubkey(me)
const basePayload = existingPayload ?? (draftMatches ? ownDraft?.payload ?? null : null)

const form = reactive({
  name: basePayload?.name ?? '',
  description: basePayload?.description ?? '',
  paymentMethod: (basePayload?.payment.method ?? 'lnurl') as PaymentMethod,
  paymentValue: basePayload?.payment.value ?? '',
  defaultCurrency: (basePayload?.defaultCurrency ?? 'EUR') as FiatCurrency,
  isPrivate: props.store ? props.store.isPrivate : draftMatches ? !!ownDraft?.isPrivate : false,
  password:
    (props.store ? storeService.passwordFor(props.store.address) ?? '' : '') ||
    (draftMatches ? ownDraft?.password ?? '' : ''),
})

const geoForm = reactive({
  lat: basePayload?.location ? String(basePayload.location.lat) : '',
  lng: basePayload?.location ? String(basePayload.location.lng) : '',
  label: basePayload?.location?.label ?? '',
})
const placeQuery = ref('')
const placeSearching = ref(false)
const placeError = ref('')
const locating = ref(false)
const osmRef = ref<InstanceType<typeof OsmMap> | null>(null)

const locationPoint = computed(() => {
  if (!geoForm.lat.trim() || !geoForm.lng.trim()) return null
  const lat = Number(geoForm.lat)
  const lng = Number(geoForm.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return normalizeGeoPoint({ lat, lng, label: geoForm.label.trim() })
})
const locationPoints = computed(() =>
  locationPoint.value
    ? [{ lat: locationPoint.value.lat, lng: locationPoint.value.lng, label: locationPoint.value.label, kind: 'primary' as const }]
    : [],
)

const images = reactive<Record<string, { mime: string; dataUrl: string }>>({})
const loadingImages = ref(false)

function mimeFromDataUrl(dataUrl: string): string {
  const match = /^data:([^;,]+);/.exec(dataUrl)
  return match?.[1] || 'image/jpeg'
}

function cacheImage(id: string): boolean {
  if (images[id]?.dataUrl) return true
  const cached = storeService.imageFor(me, id)
  if (!cached) return false
  images[id] = { mime: mimeFromDataUrl(cached), dataUrl: cached }
  return true
}

if (draftMatches && ownDraft) {
  for (const [id, img] of Object.entries(ownDraft.images)) images[id] = { ...img }
}
if (props.store && basePayload) {
  for (const product of basePayload.products) {
    for (const ref of product.images) cacheImage(ref.id)
  }
}

async function hydrateStoreImages(): Promise<void> {
  if (!props.store || !basePayload) return
  const refs = basePayload.products.flatMap((product) => product.images)
  if (!refs.some((ref) => !images[ref.id]?.dataUrl)) return
  loadingImages.value = true
  try {
    await storeService.ensureStoreImages(props.store)
  } catch {
    /* missing images are reported on save */
  }
  for (const ref of refs) cacheImage(ref.id)
  loadingImages.value = false
}

function blankProduct(currency: FiatCurrency): EditableProduct {
  return {
    id: `prd-${randomId(5)}`,
    name: '',
    description: '',
    category: 'Other',
    categoryId: 'other',
    additionalCategoryIds: [],
    price: '',
    currency,
    images: [],
    availability: 'in_stock',
    stock: '',
    shipping: '',
    schemaVersion: PRODUCT_SCHEMA_VERSION,
    productVersion: 1,
    status: 'active',
    updatedAt: Date.now(),
    createdAt: Date.now(),
  }
}

const products = reactive<EditableProduct[]>(
  basePayload?.products.length
    ? basePayload.products.map((p) => {
        const ids = productCategoryIds(p)
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          category: p.category || categoryRegistry.displayName(ids[0] ?? 'other'),
          categoryId: ids[0] ?? 'other',
          additionalCategoryIds: ids.slice(1),
          price: String(p.price),
          currency: p.currency,
          images: p.images.map((img) => ({ id: img.id, alt: img.alt })),
          availability: p.availability ?? 'in_stock',
          stock: typeof p.stock === 'number' ? String(p.stock) : '',
          shipping: typeof p.shippingMinor === 'number' && p.shippingMinor > 0 ? (p.shippingMinor / 100).toFixed(2) : '',
          schemaVersion: p.schemaVersion ?? 1,
          productVersion: productVersionOf(p),
          status: p.status ?? 'active',
          ...(p.deprecatedAt ? { deprecatedAt: p.deprecatedAt } : {}),
          ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
          createdAt: p.createdAt || Date.now(),
        }
      })
    : [blankProduct(form.defaultCurrency)],
)
function toggleProductDeprecated(product: EditableProduct): void {
  product.status = product.status === 'deprecated' ? 'active' : 'deprecated'
}
if (props.addProduct && basePayload?.products.length) {
  products.push(blankProduct(form.defaultCurrency))
}

const canEditStore = computed(() => !props.store || props.store.pubkey === me)

onMounted(async () => {
  void hydrateStoreImages()
  await nextTick()
  if (props.focusProductId) {
    const selector = `.product-editor[data-editor-product-id="${props.focusProductId}"]`
    const el = document.querySelector<HTMLElement>(selector)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
})

const initialPublished = new Set<string>(draftMatches ? ownDraft?.publishedImageIds ?? [] : [])
if (basePayload) {
  for (const product of basePayload.products) for (const img of product.images) initialPublished.add(img.id)
}
const publishedImageIds = [...initialPublished]
const lastCreatedAt = Math.max(
  draftMatches ? ownDraft?.lastCreatedAt ?? 0 : 0,
  props.store?.event.created_at ?? 0,
)

const submitting = ref(false)
const uploadingFor = ref<string | null>(null)
const showPassword = ref(false)
const error = ref('')

const referencedImageCount = computed(() => products.reduce((sum, product) => sum + product.images.length, 0))
const paymentPlaceholder = computed(() =>
  form.paymentMethod === 'lnurl' ? 'lnurl1… or name@wallet.example' : 'bc1q… / bc1p… / 1… / 3…',
)

function previewBtc(price: string | number, currency: FiatCurrency): string {
  const value = Number(price)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `≈ ${formatBtc(value, currency)}`
}

function addProduct(): void {
  products.push(blankProduct(form.defaultCurrency))
}

function removeProduct(index: number): void {
  if (products.length <= 1) return
  const [removed] = products.splice(index, 1)
  if (removed) {
    for (const ref of removed.images) delete images[ref.id]
  }
}

function removeImage(product: EditableProduct, imageId: string): void {
  product.images = product.images.filter((img) => img.id !== imageId)
  delete images[imageId]
}

async function onPickImages(product: EditableProduct, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  error.value = ''
  uploadingFor.value = product.id
  try {
    for (const file of files) {
      if (product.images.length >= MAX_IMAGES_PER_PRODUCT) {
        throw new Error(`A product can have at most ${MAX_IMAGES_PER_PRODUCT} images`)
      }
      if (referencedImageCount.value >= MAX_IMAGES_PER_STORE) {
        throw new Error(`A store can reference at most ${MAX_IMAGES_PER_STORE} images`)
      }
      const compressed = await compressImageFile(file)
      const id = `img-${randomId(5)}`
      images[id] = { mime: compressed.mime, dataUrl: compressed.dataUrl }
      product.images.push({
        id,
        alt: file.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) || 'Product image',
      })
    }
  } catch (err) {
    error.value = describeError(err)
  } finally {
    uploadingFor.value = null
  }
}

function applyGeoPoint(lat: number, lng: number, opts: { label?: string; pan?: boolean } = {}): void {
  const normalized = normalizeGeoPoint({ lat, lng, ...(opts.label !== undefined ? { label: opts.label } : {}) })
  if (!normalized) {
    placeError.value = 'Enter a valid latitude (-90…90) and longitude (-180…180).'
    return
  }
  placeError.value = ''
  geoForm.lat = String(normalized.lat)
  geoForm.lng = String(normalized.lng)
  if (opts.label !== undefined) geoForm.label = normalized.label ?? ''
  if (opts.pan !== false) osmRef.value?.panTo(normalized.lat, normalized.lng, 14)
}

function onMapPick(point: { lat: number; lng: number }): void {
  applyGeoPoint(point.lat, point.lng, { pan: false })
}

function centerMapOnCoords(): void {
  if (!locationPoint.value) return
  osmRef.value?.panTo(locationPoint.value.lat, locationPoint.value.lng, 14)
}

function clearLocation(): void {
  geoForm.lat = ''
  geoForm.lng = ''
  geoForm.label = ''
  placeQuery.value = ''
  placeError.value = ''
}

function useMyLocation(): void {
  if (locating.value) return
  placeError.value = ''
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    placeError.value = 'Geolocation is not supported by this browser.'
    return
  }
  locating.value = true
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      locating.value = false
      applyGeoPoint(pos.coords.latitude, pos.coords.longitude)
    },
    (err) => {
      locating.value = false
      placeError.value =
        err.code === 1 ? 'Location permission was denied.' : err.code === 3 ? 'Location request timed out.' : 'Could not determine your current location.'
    },
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
  )
}

async function searchPlace(): Promise<void> {
  const q = placeQuery.value.trim()
  if (!q || placeSearching.value) {
    if (!q) placeError.value = 'Enter a place, address or landmark to search on OpenStreetMap.'
    return
  }
  placeSearching.value = true
  placeError.value = ''
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=0&q=${encodeURIComponent(q)}`,
      { headers: { Accept: 'application/json' } },
    )
    if (!res.ok) throw new Error('OpenStreetMap search failed — pick the location on the map instead.')
    const results = (await res.json()) as { lat?: string; lon?: string; display_name?: string }[]
    const first = Array.isArray(results) ? results[0] : null
    const lat = Number(first?.lat)
    const lng = Number(first?.lon)
    if (!first || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error('No matching place found — try a more specific search or click the map.')
    }
    applyGeoPoint(lat, lng, { label: (first.display_name || q).slice(0, 100), pan: true })
  } catch (err) {
    placeError.value = describeError(err)
  } finally {
    placeSearching.value = false
  }
}

function generatePassword(): void {
  form.password = generateStrongPassword(24)
  showPassword.value = true
}

async function submit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  try {
    if (!canEditStore.value) {
      error.value = 'Only the identity that created this store can edit it.'
      return
    }
    if (loadingImages.value) {
      error.value = 'Still loading the existing product images — try saving again in a moment.'
      return
    }
    const name = form.name.trim()
    if (!name) {
      error.value = 'Give your store a name before publishing.'
      return
    }
    const paymentValue = form.paymentValue.trim()
    if (!paymentValue) {
      error.value =
        form.paymentMethod === 'lnurl'
          ? 'Add a Lightning LNURL or Lightning address to receive BTC.'
          : 'Add your Bitcoin wallet address to receive BTC.'
      return
    }
    if (form.isPrivate && form.password.trim().length < 4) {
      error.value = 'Private stores need a password of at least 4 characters.'
      return
    }
    if (!products.length) {
      error.value = 'Add at least one product before publishing.'
      return
    }

    let storeLocation = null as ReturnType<typeof normalizeGeoPoint>
    if (geoForm.lat.trim() || geoForm.lng.trim() || geoForm.label.trim()) {
      const lat = Number(geoForm.lat)
      const lng = Number(geoForm.lng)
      if (!geoForm.lat.trim() || !geoForm.lng.trim() || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        error.value = 'Store location needs both a latitude and longitude (or clear the location fields).'
        return
      }
      storeLocation = normalizeGeoPoint({ lat, lng, label: geoForm.label.trim() })
      if (!storeLocation) {
        error.value = 'Store location coordinates are invalid (latitude -90…90, longitude -180…180).'
        return
      }
    }

    const mapped: StoreProduct[] = []
    for (let i = 0; i < products.length; i++) {
      const product = products[i]
      const productName = product.name.trim()
      if (!productName) {
        error.value = `Product ${i + 1} needs a name.`
        return
      }
      const price = Number(product.price)
      if (!Number.isFinite(price) || price <= 0) {
        error.value = `Product “${productName}” needs a positive price.`
        return
      }
      for (const ref of product.images) {
        if (!images[ref.id]) {
          error.value = 'Some product images are missing their data — re-upload them.'
          return
        }
      }
      const primaryId = resolvePrimaryCategory(product)
      product.categoryId = primaryId
      const categoryIds = [primaryId, ...product.additionalCategoryIds]
        .filter((id, index, arr) => !!id && id !== primaryId ? arr.indexOf(id) === index : index === 0)
      const categoryLabel = categoryRegistry.displayName(primaryId)
      const stockText = String(product.stock ?? '').trim()
      const stockNum = stockText ? Number(stockText) : undefined
      if (stockNum !== undefined && (!Number.isInteger(stockNum) || stockNum < 0)) {
        error.value = `Product “${productName}” stock must be a non-negative whole number.`
        return
      }
      const shippingText = String(product.shipping ?? '').trim()
      const shippingNum = shippingText ? Number(shippingText) : 0
      if (!Number.isFinite(shippingNum) || shippingNum < 0) {
        error.value = `Product “${productName}” shipping cost is invalid.`
        return
      }
      const now = Date.now()
      mapped.push({
        id: product.id,
        name: productName,
        description: product.description.trim(),
        category: categoryLabel,
        categoryIds: categoryIds.length ? categoryIds : ['other'],
        price,
        currency: product.currency,
        images: product.images.map((img) => ({ id: img.id, alt: img.alt })),
        availability: product.availability,
        ...(stockNum !== undefined ? { stock: stockNum } : {}),
        ...(shippingNum > 0 ? { shippingMinor: fiatToMinor(shippingNum) } : {}),
        schemaVersion: PRODUCT_SCHEMA_VERSION,
        productVersion: product.productVersion,
        status: product.status,
        ...(product.status === 'deprecated' ? { deprecatedAt: product.deprecatedAt ?? now } : {}),
        updatedAt: now,
        createdAt: product.createdAt || now,
      })
    }

    const payload: StorePayload = {
      v: 1,
      type: 'store',
      storeId: storeIdForPubkey(me),
      name: name.slice(0, 60),
      description: form.description.trim().slice(0, 800),
      payment: { method: form.paymentMethod, value: paymentValue.slice(0, 300) },
      defaultCurrency: form.defaultCurrency,
      ...(storeLocation ? { location: storeLocation } : {}),
      products: mapped,
      createdAt: props.store?.createdAt ?? basePayload?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    }

    const imagesOut: Record<string, { mime: string; dataUrl: string }> = {}
    for (const product of mapped) {
      for (const ref of product.images) {
        const image = images[ref.id]
        if (image) imagesOut[ref.id] = { ...image }
      }
    }

    submitting.value = true
    await storeService.saveStore({
      payload,
      images: imagesOut,
      isPrivate: form.isPrivate,
      password: form.isPrivate ? form.password.trim() : '',
      publishedImageIds,
      ...(lastCreatedAt ? { lastCreatedAt } : {}),
    })
    toast(props.store ? 'Store and products updated on Nostr relays' : 'Store published to Nostr relays', 'success')
    emit('saved', storeAddress(me, payload.storeId))
    emit('close')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    :title="store ? 'Edit your store & products' : 'Publish a store'"
    subtitle="Your store, products, images and prices are published to Nostr relays. Only the creator identity can edit or replace them. Buyers always pay in BTC — prices are shown in EUR/USD/GBP/CHF and converted at live rates."
    size="xl"
    :close-disabled="submitting"
    :close-on-backdrop="false"
    @close="emit('close')"
  >
    <div class="form-grid two">
      <label class="field">
        <span class="field-label">Store name</span>
        <input v-model="form.name" class="input" maxlength="60" placeholder="Alice's electronics" autofocus />
      </label>
      <label class="field">
        <span class="field-label">Default currency for new products</span>
        <select v-model="form.defaultCurrency" class="input">
          <option v-for="currency in FIAT_CURRENCIES" :key="currency" :value="currency">
            {{ currency }} · {{ CURRENCY_SYMBOLS[currency] }}
          </option>
        </select>
      </label>
    </div>

    <label class="field">
      <span class="field-label">Store description</span>
      <textarea
        v-model="form.description"
        class="textarea"
        rows="2"
        maxlength="800"
        placeholder="What does your store sell? Shipping, delivery and payment notes…"
      ></textarea>
    </label>

    <div class="payment-box">
      <div class="section-title"><ShieldCheck :size="15" /> Receive BTC directly</div>
      <div class="form-grid payment-grid">
        <label class="field">
          <span class="field-label">Payment method</span>
          <select v-model="form.paymentMethod" class="input">
            <option value="lnurl">Lightning (LNURL / Lightning address)</option>
            <option value="btc">Bitcoin wallet address</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">
            {{ form.paymentMethod === 'lnurl' ? 'LNURL or Lightning address' : 'BTC wallet address' }}
          </span>
          <input
            v-model="form.paymentValue"
            class="input mono"
            maxlength="300"
            :placeholder="paymentPlaceholder"
          />
        </label>
      </div>
      <p class="field-hint">
        Buyers add products to their cart first and settle payment directly with you in BTC. The app never holds funds
        or private keys.
      </p>
    </div>

    <div class="section-head">
      <div>
        <div class="section-title"><Plus :size="15" /> Products <span class="count-pill">{{ products.length }}</span></div>
        <p class="field-hint">
          A store can have multiple products. Edit names, categories, descriptions, prices and images below or add
          another product. Up to {{ MAX_IMAGES_PER_PRODUCT }} images per product
          ({{ referencedImageCount }}/{{ MAX_IMAGES_PER_STORE }} store images referenced).
          <span v-if="loadingImages" class="images-loading">Loading existing images…</span>
        </p>
      </div>
      <button type="button" class="btn btn-soft btn-sm" @click="addProduct">
        <Plus :size="14" /> Add product
      </button>
    </div>

    <div class="products-list">
      <article
        v-for="(product, index) in products"
        :key="product.id"
        class="product-editor"
        :class="{ focused: focusProductId === product.id }"
        :data-editor-product-id="product.id"
      >
        <div class="product-editor-head">
          <span class="product-index mono">
            Product {{ index + 1 }} · v{{ product.productVersion }}
            <span v-if="product.status === 'deprecated'" class="badge badge-red" data-testid="product-deprecated-badge">Deprecated</span>
          </span>
          <button
            type="button"
            class="btn btn-ghost btn-sm deprecate-product-btn"
            :data-deprecate-product="product.id"
            @click="toggleProductDeprecated(product)"
          >
            {{ product.status === 'deprecated' ? 'Restore product' : 'Deprecate product' }}
          </button>
          <button
            type="button"
            class="icon-btn"
            :disabled="products.length <= 1"
            aria-label="Remove product"
            title="Remove product"
            @click="removeProduct(index)"
          >
            <Trash2 :size="15" />
          </button>
        </div>

        <div class="form-grid product-main">
          <label class="field">
            <span class="field-label">Product name</span>
            <input v-model="product.name" class="input" maxlength="100" placeholder="Product name" />
          </label>
          <label class="field">
            <span class="field-label">Primary category</span>
            <input
              v-model="product.category"
              class="input product-category"
              list="hall-category-suggestions"
              maxlength="80"
              placeholder="e.g. Electronics"
              data-testid="product-category-input"
            />
            <span class="field-hint">
              Type a category ID/name or pick a hierarchical category ·
              stable ID: <code class="mono">{{ resolvePrimaryCategory(product) }}</code>
            </span>
          </label>
          <label class="field">
            <span class="field-label">Price</span>
            <input
              v-model="product.price"
              class="input product-price"
              type="number"
              min="0"
              step="any"
              inputmode="decimal"
              placeholder="0.00"
            />
          </label>
          <label class="field">
            <span class="field-label">Currency</span>
            <select v-model="product.currency" class="input product-currency">
              <option v-for="currency in FIAT_CURRENCIES" :key="currency" :value="currency">
                {{ currency }} · {{ CURRENCY_SYMBOLS[currency] }}
              </option>
            </select>
          </label>
        </div>

        <div class="form-grid product-main">
          <label class="field">
            <span class="field-label">Additional categories</span>
            <select
              v-model="product.additionalCategoryIds"
              class="input product-additional-categories"
              multiple
              size="3"
              data-testid="product-additional-categories"
            >
              <option
                v-for="cat in categoryOptions"
                :key="`extra-${cat.id}`"
                :value="cat.id"
                :disabled="cat.id === resolvePrimaryCategory(product)"
              >
                {{ cat.label }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Availability</span>
            <select v-model="product.availability" class="input product-availability">
              <option value="in_stock">In stock</option>
              <option value="made_to_order">Made to order</option>
              <option value="preorder">Pre-order</option>
              <option value="out_of_stock">Out of stock</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Stock (optional)</span>
            <input v-model="product.stock" class="input product-stock" type="number" min="0" step="1" placeholder="Unlimited" />
          </label>
          <label class="field">
            <span class="field-label">Shipping ({{ product.currency }}, optional)</span>
            <input v-model="product.shipping" class="input product-shipping" type="number" min="0" step="any" placeholder="0.00" />
          </label>
        </div>

        <label class="field">
          <span class="field-label">Description</span>
          <textarea
            v-model="product.description"
            class="textarea"
            rows="2"
            maxlength="600"
            placeholder="Describe the product…"
          ></textarea>
        </label>

        <div class="product-images">
          <div class="images-head">
            <span class="field-label">Images</span>
            <span class="btc-preview mono">{{ previewBtc(product.price, product.currency) }}</span>
          </div>
          <div class="image-strip">
            <div v-for="ref in product.images" :key="ref.id" class="image-thumb">
              <img v-if="images[ref.id]?.dataUrl" :src="images[ref.id]!.dataUrl" :alt="ref.alt" />
              <span v-else class="image-loading"><LoaderCircle :size="16" class="spin" /></span>
              <button
                type="button"
                class="thumb-remove"
                :aria-label="`Remove image ${ref.alt}`"
                @click="removeImage(product, ref.id)"
              >
                <X :size="13" />
              </button>
            </div>
            <label
              class="image-add"
              :class="{ disabled: uploadingFor === product.id || product.images.length >= MAX_IMAGES_PER_PRODUCT }"
            >
              <input
                type="file"
                class="image-file-input"
                accept="image/*"
                multiple
                data-testid="product-image-input"
                :disabled="uploadingFor === product.id || product.images.length >= MAX_IMAGES_PER_PRODUCT"
                @change="onPickImages(product, $event)"
              />
              <LoaderCircle v-if="uploadingFor === product.id" :size="18" class="spin" />
              <ImagePlus v-else :size="18" />
              <span>{{ uploadingFor === product.id ? 'Compressing…' : 'Add images' }}</span>
            </label>
          </div>
        </div>
      </article>
    </div>

    <datalist id="hall-category-suggestions">
      <option v-for="cat in categoryOptions" :key="cat.id" :value="cat.id">{{ cat.label }}</option>
      <option v-for="cat in categoryOptions" :key="`name-${cat.id}`" :value="cat.name">{{ cat.label }}</option>
      <option v-for="category in CATEGORY_SUGGESTIONS" :key="category" :value="category">{{ category }}</option>
    </datalist>
    <p class="field-hint deprecated-hint">
      Deprecated products are hidden from buyers and search results. After saving, use your store page to remove
      them from Nostr and request relay deletion of superseded product event versions (NIP-09).
    </p>

    <div class="location-box">
      <div class="location-head">
        <div>
          <div class="section-title"><MapPin :size="15" /> Store location on OpenStreetMap (optional)</div>
          <p class="field-hint">
            Set any GPS location by clicking the map, dragging the marker, searching an OSM place or entering
            coordinates. The catalog can then sort your products by distance from the buyer.
          </p>
        </div>
        <button v-if="locationPoint" type="button" class="btn btn-ghost btn-sm clear-location-btn" @click="clearLocation">
          <X :size="14" /> Clear
        </button>
      </div>

      <OsmMap
        ref="osmRef"
        :points="locationPoints"
        :editable="true"
        :height="'230px'"
        aria-label="OpenStreetMap store location picker"
        @pick="onMapPick"
      />

      <div class="location-search-row">
        <input
          v-model="placeQuery"
          class="input"
          placeholder="Search a place or address on OpenStreetMap…"
          data-testid="store-location-search"
          @keydown.enter.prevent="searchPlace"
        />
        <button type="button" class="btn btn-outline btn-sm" :disabled="placeSearching" @click="searchPlace">
          <LoaderCircle v-if="placeSearching" :size="14" class="spin" />
          <Search v-else :size="14" />
          Search
        </button>
        <button type="button" class="btn btn-soft btn-sm" :disabled="locating" data-testid="use-my-location-btn" @click="useMyLocation">
          <LoaderCircle v-if="locating" :size="14" class="spin" />
          <LocateFixed v-else :size="14" />
          Use my location
        </button>
      </div>

      <div class="location-coords">
        <label class="field">
          <span class="field-label">Latitude</span>
          <input
            v-model="geoForm.lat"
            class="input mono"
            type="text"
            inputmode="decimal"
            placeholder="52.5200"
            data-testid="store-location-lat"
            @change="centerMapOnCoords"
          />
        </label>
        <label class="field">
          <span class="field-label">Longitude</span>
          <input
            v-model="geoForm.lng"
            class="input mono"
            type="text"
            inputmode="decimal"
            placeholder="13.4050"
            data-testid="store-location-lng"
            @change="centerMapOnCoords"
          />
        </label>
        <label class="field location-label-field">
          <span class="field-label">Place label</span>
          <input
            v-model="geoForm.label"
            class="input"
            maxlength="100"
            placeholder="e.g. Berlin, Germany · pickup point"
            data-testid="store-location-label"
          />
        </label>
      </div>
      <div v-if="locationPoint" class="location-picked mono">
        <MapPin :size="12" /> {{ formatCoords(locationPoint) }}{{ locationPoint.label ? ` · ${locationPoint.label}` : '' }}
      </div>
      <p v-if="placeError" class="field-error" role="alert">{{ placeError }}</p>
    </div>

    <div class="private-box" :class="{ on: form.isPrivate }">
      <label class="switch">
        <input v-model="form.isPrivate" type="checkbox" />
        <span class="switch-track"></span>
        <span class="switch-label"><LockKeyhole :size="15" /> Encrypt this store with a password</span>
      </label>
      <div v-if="form.isPrivate" class="password-row">
        <div class="input-wrap">
          <input
            v-model="form.password"
            class="input"
            :type="showPassword ? 'text' : 'password'"
            placeholder="Store password"
            autocomplete="new-password"
          />
          <button
            type="button"
            class="input-addon"
            :aria-label="showPassword ? 'Hide password' : 'Show password'"
            @click="showPassword = !showPassword"
          >
            <component :is="showPassword ? EyeOff : Eye" :size="16" />
          </button>
        </div>
        <button type="button" class="btn btn-outline btn-sm" @click="generatePassword">
          <RefreshCw :size="13" /> Generate
        </button>
      </div>
      <p class="field-hint">
        Private stores encrypt the store payload and every product image with AES-256-GCM (PBKDF2-SHA-256). Viewers
        need the password to unlock products and prices.
      </p>
    </div>

    <div v-if="error" class="banner banner-error">
      <CircleX :size="16" />
      <span>{{ error }}</span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button
        type="button"
        class="btn btn-primary"
        data-testid="store-editor-save"
        :disabled="submitting || loadingImages || !canEditStore"
        @click="submit"
      >
        <LoaderCircle v-if="submitting || loadingImages" :size="16" class="spin" />
        <Save v-else :size="16" />
        <span>{{
          loadingImages
            ? 'Loading images…'
            : submitting
              ? store
                ? 'Saving…'
                : 'Publishing…'
              : store
                ? 'Save changes'
                : 'Publish store'
        }}</span>
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.form-grid {
  display: grid;
  gap: 12px;
}
.form-grid.two {
  grid-template-columns: 1fr 1fr;
}
.payment-grid {
  grid-template-columns: 0.85fr 1.15fr;
}
.payment-box,
.product-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.section-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}
.section-title svg {
  color: var(--accent-2);
}
.section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.section-head .field-hint {
  margin-top: 4px;
}
.products-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 420px;
  overflow-y: auto;
  padding-right: 4px;
}
.product-editor.focused {
  border-color: rgba(255,255,255, 0.6);
  box-shadow: 0 0 0 2px rgba(255,255,255, 0.16);
}
.image-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--muted);
}
.images-loading {
  color: var(--accent-2);
  font-weight: 600;
}
.product-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.product-index {
  font-size: 11px;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.product-main {
  grid-template-columns: 1.25fr 0.95fr 0.55fr 0.6fr;
}
.location-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(103,232,249, 0.03);
}
.location-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.location-head .field-hint {
  margin-top: 4px;
}
.location-search-row {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
}
.location-search-row .input {
  flex: 1;
  min-width: 180px;
}
.location-coords {
  display: grid;
  grid-template-columns: 0.8fr 0.8fr 1.4fr;
  gap: 10px;
}
.location-picked {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--accent-2);
}
.field-error {
  font-size: 12px;
  color: var(--red);
}
.product-images {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.images-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.btc-preview {
  font-size: 11.5px;
  color: var(--accent-2);
}
.image-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.image-thumb {
  position: relative;
  width: 74px;
  height: 74px;
  border-radius: 11px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.04);
}
.image-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.thumb-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(9,9,11, 0.72);
  color: #fff;
}
.image-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 104px;
  height: 74px;
  border-radius: 11px;
  border: 1px dashed var(--border-strong);
  background: rgba(255, 255, 255, 0.025);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
  padding: 4px;
  transition:
    border-color 0.15s ease,
    color 0.15s ease,
    background 0.15s ease;
}
.image-add:hover {
  border-color: var(--accent);
  color: var(--text);
  background: rgba(255,255,255, 0.08);
}
.image-add.disabled {
  opacity: 0.5;
  pointer-events: none;
}
.image-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}
.private-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.private-box.on {
  border-color: rgba(255,255,255, 0.3);
  background: rgba(255,255,255, 0.05);
}
.password-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.password-row .input-wrap {
  flex: 1;
}
@media (max-width: 640px) {
  .form-grid.two,
  .payment-grid,
  .product-main,
  .location-coords {
    grid-template-columns: 1fr;
  }
}
</style>
