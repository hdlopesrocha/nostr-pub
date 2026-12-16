<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  CircleX,
  Eye,
  EyeOff,
  ImagePlus,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { storeService, loadStoreDraft, type StoreSummary } from '../lib/storeService'
import {
  storeAddress,
  storeIdForPubkey,
  type PaymentMethod,
  type StorePayload,
  type StoreProduct,
} from '../lib/storeProtocol'
import { CURRENCY_SYMBOLS, FIAT_CURRENCIES, formatBtc, type FiatCurrency } from '../lib/fx'
import {
  MAX_IMAGES_PER_PRODUCT,
  MAX_IMAGES_PER_STORE,
  compressImageFile,
} from '../lib/images'
import { nostr } from '../lib/nostr'
import { randomId } from '../lib/protocol'
import { generateStrongPassword } from '../lib/messengerProtocol'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ store?: StoreSummary | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', address: string): void }>()

interface EditableImageRef {
  id: string
  alt: string
}

interface EditableProduct {
  id: string
  name: string
  description: string
  price: string
  currency: FiatCurrency
  images: EditableImageRef[]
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

const images = reactive<Record<string, { mime: string; dataUrl: string }>>({})
if (draftMatches && ownDraft) {
  for (const [id, img] of Object.entries(ownDraft.images)) images[id] = { ...img }
}
if (props.store && basePayload) {
  for (const product of basePayload.products) {
    for (const ref of product.images) {
      if (images[ref.id]) continue
      const cached = storeService.imageFor(me, ref.id)
      if (cached) images[ref.id] = { mime: 'image/*', dataUrl: cached }
    }
  }
}

function blankProduct(currency: FiatCurrency): EditableProduct {
  return {
    id: `prd-${randomId(5)}`,
    name: '',
    description: '',
    price: '',
    currency,
    images: [],
  }
}

const products = reactive<EditableProduct[]>(
  basePayload?.products.length
    ? basePayload.products.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        price: String(p.price),
        currency: p.currency,
        images: p.images.map((img) => ({ id: img.id, alt: img.alt })),
      }))
    : [blankProduct(form.defaultCurrency)],
)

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

function previewBtc(price: string, currency: FiatCurrency): string {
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

function generatePassword(): void {
  form.password = generateStrongPassword(24)
  showPassword.value = true
}

async function submit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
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
    mapped.push({
      id: product.id,
      name: productName,
      description: product.description.trim(),
      price,
      currency: product.currency,
      images: product.images.map((img) => ({ id: img.id, alt: img.alt })),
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
  try {
    await storeService.saveStore({
      payload,
      images: imagesOut,
      isPrivate: form.isPrivate,
      password: form.isPrivate ? form.password.trim() : '',
      publishedImageIds,
      ...(lastCreatedAt ? { lastCreatedAt } : {}),
    })
    toast('Store published to Nostr relays', 'success')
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
    :title="store ? 'Edit your store' : 'Publish a store'"
    subtitle="Your store, products, images and prices are published to Nostr relays. Buyers always pay in BTC — prices are shown in EUR/USD/GBP/CHF and converted at live rates."
    size="xl"
    :close-disabled="submitting"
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
        Buyers lock a product in their cart first and settle payment directly with you in BTC. The app never holds
        funds or private keys.
      </p>
    </div>

    <div class="section-head">
      <div>
        <div class="section-title"><Plus :size="15" /> Products</div>
        <p class="field-hint">
          Add products with a name, description, fiat price and up to {{ MAX_IMAGES_PER_PRODUCT }} compressed images
          each ({{ referencedImageCount }}/{{ MAX_IMAGES_PER_STORE }} images referenced).
        </p>
      </div>
      <button type="button" class="btn btn-soft btn-sm" @click="addProduct">
        <Plus :size="14" /> Add product
      </button>
    </div>

    <div class="products-list">
      <article v-for="(product, index) in products" :key="product.id" class="product-editor">
        <div class="product-editor-head">
          <span class="product-index mono">Product {{ index + 1 }}</span>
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
              <img :src="images[ref.id]?.dataUrl" :alt="ref.alt" />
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
      <button type="button" class="btn btn-primary" :disabled="submitting" @click="submit">
        <LoaderCircle v-if="submitting" :size="16" class="spin" />
        <Save v-else :size="16" />
        <span>{{ submitting ? 'Publishing…' : 'Publish store' }}</span>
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
  grid-template-columns: 1.4fr 0.6fr 0.65fr;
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
  background: rgba(3, 6, 13, 0.72);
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
  background: rgba(139, 124, 255, 0.08);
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
  border-color: rgba(251, 191, 36, 0.3);
  background: rgba(251, 191, 36, 0.05);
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
  .product-main {
    grid-template-columns: 1fr;
  }
}
</style>
