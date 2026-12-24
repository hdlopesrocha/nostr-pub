<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  CircleX,
  Clock,
  Flag,
  Image,
  Info,
  LoaderCircle,
  LocateFixed,
  MapPin,
  Navigation,
  Package,
  RefreshCw,
  Search,
  ShoppingCart,
  Store,
  Tag,
  UserRound,
  X,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import ReportModal from './ReportModal.vue'
import PlatformReportModal from './PlatformReportModal.vue'
import { storeService, type StoreSummary } from '../lib/storeService'
import { reportService } from '../lib/reportService'
import { catalogCategories, catalogCategoryFacets, type CatalogProduct } from '../lib/catalog'
import {
  isProductAvailable,
  productCategoryIds,
  productVersionOf,
  type StoreProduct,
} from '../lib/storeProtocol'
import { cartService } from '../lib/cartService'
import { categoryRegistry } from '../lib/categories'
import { formatCoords, formatDistanceKm, loadUserLocation, normalizeGeoPoint, saveUserLocation, type GeoPoint } from '../lib/geo'
import { CURRENCY_SYMBOLS, formatBtc, formatFiat, formatSats, fiatToMinor, minorToFiat } from '../lib/fx'
import { shortNpub } from '../lib/protocol'
import { LS_KEYS, loadStoredName } from '../lib/nostr'
import { describeError, toast } from '../lib/ui'

const stores = computed(() => storeService.stores.value)
const visibleStores = computed(() => stores.value.filter((store) => !reportService.isStoreHidden(store)))
const query = ref('')
const category = ref('All')
const sort = ref<'recent' | 'distance'>('recent')

const storedNear = loadUserLocation()
const near = ref<GeoPoint | null>(storedNear)
const latInput = ref(storedNear ? String(storedNear.lat) : '')
const lngInput = ref(storedNear ? String(storedNear.lng) : '')
const locating = ref(false)
const locationError = ref('')

type CatalogOptions = {
  query?: string
  category?: string
  sort?: 'recent' | 'distance'
  near?: GeoPoint | null
}

function visibleCatalog(options: CatalogOptions = {}): CatalogProduct[] {
  return storeService.catalog(options).filter((entry) => {
    const store = storeService.storeByAddress(entry.storeAddress)
    return !store || !reportService.isProductBlocked(store, entry.product.id)
  })
}

const allProducts = computed(() => visibleCatalog())
const queryProducts = computed(() => visibleCatalog({ query: query.value }))
const categories = computed(() => catalogCategories(queryProducts.value))
const products = computed(() =>
  visibleCatalog({
    query: query.value,
    category: category.value,
    sort: sort.value,
    near: near.value,
  }),
)
const totalCategories = computed(() => new Set(allProducts.value.map((entry) => entry.category)).size)
const categoryFacets = computed(() => catalogCategoryFacets(allProducts.value))
const topCategoryFacets = computed(() =>
  categoryFacets.value.filter((facet) => facet.parentId === null && facet.count > 0),
)
const selectedTreeId = computed(() => {
  const raw = category.value
  if (!raw || raw === 'All') return ''
  return (
    categoryRegistry.resolve(raw)?.id ??
    categoryRegistry.resolveAlias(raw) ??
    ''
  )
})
const subCategoryFacets = computed(() => {
  const id = selectedTreeId.value
  if (!id) return []
  return categoryFacets.value.filter((facet) => facet.parentId === id)
})

function selectTreeCategory(id: string): void {
  category.value = id
}
function selectLegacyCategory(label: string): void {
  category.value = label
}
const hiddenProductsCount = computed(() => storeService.catalog().length - allProducts.value.length)
const locatedStores = computed(
  () => visibleStores.value.filter((store) => !!storeService.payloadFor(store)?.location).length,
)
const lockedStores = computed(
  () => visibleStores.value.filter((store) => store.isPrivate && !storeService.payloadFor(store)).length,
)
const reportTarget = ref<{ store: StoreSummary; product: StoreProduct | null } | null>(null)
const platformReportTarget = ref<{
  targetType: 'product'
  targetId: string
  targetPubkey?: string
  storeAddress?: string
  productId?: string
  targetLabel: string
} | null>(null)

const detailKey = ref('')
const detailEntry = computed<CatalogProduct | null>(() => {
  if (!detailKey.value) return null
  return allProducts.value.find((entry) => entry.key === detailKey.value) ?? null
})
const detailStore = computed(() => {
  const entry = detailEntry.value
  if (!entry) return null
  return storeService.storeByAddress(entry.storeAddress) ?? null
})
const detailProduct = computed<StoreProduct | null>(() => {
  const entry = detailEntry.value
  if (!entry) return null
  const store = detailStore.value
  const payload = store ? storeService.payloadFor(store) : null
  return payload?.products.find((product) => product.id === entry.product.id) ?? entry.product
})
const detailImages = computed(() => {
  const product = detailProduct.value
  const store = detailStore.value
  if (!product) return []
  const out: { id: string; src: string; alt: string }[] = []
  for (const ref of product.images) {
    const src = store ? storeService.imageFor(store.pubkey, ref.id) : undefined
    if (src) out.push({ id: ref.id, src, alt: ref.alt || product.name })
  }
  if (!out.length && detailEntry.value?.image) {
    out.push({ id: 'cover', src: detailEntry.value.image, alt: product.name })
  }
  return out
})
const detailCartItem = computed(() => {
  const entry = detailEntry.value
  if (!entry) return null
  return (
    cartService.items.value.find(
      (item) =>
        item.storePubkey === entry.storePubkey &&
        item.storeId === entry.storeId &&
        item.productId === entry.product.id,
    ) ?? null
  )
})
const detailVariantId = ref('')
const detailQuantity = ref(1)
const detailVariant = computed(() => detailProduct.value?.variants?.find((v) => v.id === detailVariantId.value) ?? null)
const detailBasePriceMinor = computed(() => (detailProduct.value ? fiatToMinor(detailProduct.value.price) : 0))
const detailPriceMinor = computed(
  () => detailBasePriceMinor.value + (detailVariant.value?.priceDeltaMinor ?? 0),
)
const detailPriceFiat = computed(() => minorToFiat(detailPriceMinor.value))
const detailAvailable = computed(() => {
  const product = detailProduct.value
  if (!product) return false
  return isProductAvailable(product, detailVariantId.value || undefined)
})
const addingToCart = ref(false)
const addingCardKey = ref('')
const detailError = ref('')

function openDetails(entry: CatalogProduct): void {
  detailError.value = ''
  detailKey.value = entry.key
  detailVariantId.value = entry.product.variants?.[0]?.id ?? ''
  detailQuantity.value = 1
}

function closeDetails(): void {
  detailError.value = ''
  detailKey.value = ''
}

function cartQuantityForStoreProduct(storePubkey: string, storeId: string, productId: string): number {
  return cartService.items.value
    .filter(
      (item) => item.storePubkey === storePubkey && item.storeId === storeId && item.productId === productId,
    )
    .reduce((sum, item) => sum + item.quantity, 0)
}

function addProductToCart(
  store: StoreSummary,
  product: StoreProduct,
  options: { quantity?: number; variantId?: string } = {},
): void {
  const payload = storeService.payloadFor(store)
  if (!payload) throw new Error('Unlock this private store before adding its products')
  if (isProductAvailable(product, options.variantId) === false) throw new Error('This product is not available')
  const productPayload = payload.products.find((p) => p.id === product.id) ?? product
  cartService.addProduct({
    storeAddress: store.address,
    storeId: store.storeId,
    storePubkey: store.pubkey,
    storeName: payload.name || store.name,
    storeNpub: store.npub,
    product: productPayload,
    quantity: options.quantity ?? 1,
    ...(options.variantId ? { variantId: options.variantId } : {}),
  })
  toast(`Added “${product.name}” to your cart`, 'success')
}

function addCardToCart(entry: CatalogProduct): void {
  if (entry.isMine || addingCardKey.value) return
  const store = storeService.storeByAddress(entry.storeAddress)
  if (!store) return
  if (entry.product.variants?.length) {
    openDetails(entry)
    return
  }
  detailError.value = ''
  addingCardKey.value = entry.key
  try {
    addProductToCart(store, entry.product)
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    addingCardKey.value = ''
  }
}

async function addDetailToCart(): Promise<void> {
  const entry = detailEntry.value
  const store = detailStore.value
  const product = detailProduct.value
  if (!entry || !store || !product || entry.isMine || addingToCart.value) return
  detailError.value = ''
  addingToCart.value = true
  try {
    addProductToCart(store, product, {
      quantity: detailQuantity.value,
      ...(detailVariantId.value ? { variantId: detailVariantId.value } : {}),
    })
  } catch (err) {
    detailError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    addingToCart.value = false
  }
}

function openStoreFromDetails(): void {
  const entry = detailEntry.value
  if (!entry) return
  closeDetails()
  openStore(entry.storeAddress)
}

function openReport(entry: CatalogProduct): void {
  if (entry.isMine) return
  const store = storeService.storeByAddress(entry.storeAddress)
  if (!store) return
  const product = storeService.payloadFor(store)?.products.find((item) => item.id === entry.product.id) ?? entry.product
  reportTarget.value = { store, product }
}

function reportFromDetails(): void {
  const entry = detailEntry.value
  if (!entry) return
  closeDetails()
  openReport(entry)
}

function platformReportFromDetails(): void {
  const entry = detailEntry.value
  if (!entry || entry.isMine) return
  platformReportTarget.value = {
    targetType: 'product',
    targetId: `${entry.storeAddress.toLowerCase()}#${entry.product.id}`,
    targetPubkey: entry.storePubkey,
    storeAddress: entry.storeAddress,
    productId: entry.product.id,
    targetLabel: `${entry.product.name} in ${entry.storeName}`,
  }
  closeDetails()
}

watch(
  () => products.value.map((entry) => entry.storeAddress).join(','),
  () => {
    const seen = new Set<string>()
    for (const entry of products.value) {
      if (seen.has(entry.storeAddress)) continue
      seen.add(entry.storeAddress)
      const store = storeService.storeByAddress(entry.storeAddress)
      if (store) void storeService.ensureStoreImages(store)
    }
  },
  { immediate: true },
)

watch(near, (value) => {
  saveUserLocation(value)
})

function setNear(point: GeoPoint | null): void {
  near.value = point
  latInput.value = point ? String(point.lat) : ''
  lngInput.value = point ? String(point.lng) : ''
}

function applyLocationInputs(): void {
  locationError.value = ''
  if (!latInput.value.trim() && !lngInput.value.trim()) {
    setNear(null)
    return
  }
  const point = normalizeGeoPoint({ lat: Number(latInput.value), lng: Number(lngInput.value) })
  if (!point) {
    locationError.value = 'Enter a valid latitude (-90…90) and longitude (-180…180).'
    return
  }
  setNear(point)
  sort.value = 'distance'
  toast('Location set — products are sorted by distance', 'success')
}

function clearNear(): void {
  setNear(null)
  locationError.value = ''
  if (sort.value === 'distance') sort.value = 'recent'
  toast('Location cleared', 'info')
}

function useMyLocation(): void {
  if (locating.value) return
  locationError.value = ''
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    locationError.value = 'Geolocation is not supported by this browser — enter coordinates instead.'
    return
  }
  locating.value = true
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      locating.value = false
      setNear({ lat: pos.coords.latitude, lng: pos.coords.longitude })
      sort.value = 'distance'
      toast('Using your current location for distance sorting', 'success')
    },
    (err) => {
      locating.value = false
      locationError.value =
        err.code === 1
          ? 'Location permission was denied — allow it or enter coordinates manually.'
          : err.code === 3
            ? 'Getting your location timed out — try again or enter coordinates.'
            : 'Could not determine your current location.'
    },
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
  )
}

function distanceLabel(km: number | null): string {
  return km === null ? '' : formatDistanceKm(km)
}

function openStore(address: string): void {
  location.hash = `#/stores?store=${encodeURIComponent(address)}`
}

function refresh(): void {
  storeService.refresh()
  toast('Refreshing stores and products from relays', 'info')
}

onMounted(() => {
  if (!stores.value.length) storeService.refresh()
})

onBeforeUnmount(() => {
  /* timers none */
})
</script>

<template>
  <div class="products-view">
    <section class="catalog-hero container">
      <div class="hero-copy">
        <span class="eyebrow"><Package :size="13" /> Nostr Pub product catalog</span>
        <h1 class="hero-title">Every product.<br /><span class="grad-text">All Nostr stores.</span></h1>
        <p class="page-lead">
          Search products across every public store (and the private stores you have unlocked), filter by category,
          see what was added most recently, or sort by distance when a seller pinned their store on OpenStreetMap.
        </p>
        <div class="hero-stats">
          <span class="stat-chip"><Package :size="13" /> <strong>{{ allProducts.length }}</strong> product{{ allProducts.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Store :size="13" /> <strong>{{ stores.length }}</strong> store{{ stores.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Tag :size="13" /> <strong>{{ totalCategories }}</strong> categor{{ totalCategories === 1 ? 'y' : 'ies' }}</span>
          <span class="stat-chip"><MapPin :size="13" /> <strong>{{ locatedStores }}</strong> located</span>
        </div>
      </div>
      <div class="hero-side panel">
        <div class="side-row"><Search :size="15" /><span>One search across every store's product names, descriptions and categories</span></div>
        <div class="side-row"><Tag :size="15" /><span>Categories are stored on each product inside kind-30070 store payloads</span></div>
        <div class="side-row"><Navigation :size="15" /><span>Distance sorting uses an optional OpenStreetMap store location and your selected position</span></div>
      </div>
    </section>

    <section class="catalog container">
      <div class="catalog-toolbar panel">
        <div class="search-row">
          <div class="search-wrap">
            <Search :size="16" class="search-icon" />
            <input
              v-model="query"
              class="input search-input"
              placeholder="Search products, descriptions, categories or stores…"
              data-testid="catalog-search-input"
              aria-label="Search products across all stores"
            />
          </div>
          <button type="button" class="btn btn-outline btn-sm" @click="refresh">
            <RefreshCw :size="14" /> Refresh
          </button>
        </div>

        <div class="sort-location-row">
          <div class="sort-group" role="group" aria-label="Sort products">
            <button
              type="button"
              class="sort-btn"
              :class="{ active: sort === 'recent' }"
              data-testid="sort-recent-btn"
              @click="sort = 'recent'"
            >
              <Clock :size="14" /> Most recent
            </button>
            <button
              type="button"
              class="sort-btn"
              :class="{ active: sort === 'distance' }"
              data-testid="sort-distance-btn"
              @click="sort = 'distance'"
            >
              <Navigation :size="14" /> Nearest to me
            </button>
          </div>

          <div class="near-box">
            <button
              type="button"
              class="btn btn-soft btn-sm"
              :disabled="locating"
              data-testid="catalog-use-location-btn"
              @click="useMyLocation"
            >
              <LocateFixed :size="14" /> Use my location
            </button>
            <input
              v-model="latInput"
              class="input coord-input mono"
              type="text"
              inputmode="decimal"
              placeholder="Latitude"
              data-testid="catalog-lat-input"
              aria-label="Reference latitude"
              @keydown.enter.prevent="applyLocationInputs"
            />
            <input
              v-model="lngInput"
              class="input coord-input mono"
              type="text"
              inputmode="decimal"
              placeholder="Longitude"
              data-testid="catalog-lng-input"
              aria-label="Reference longitude"
              @keydown.enter.prevent="applyLocationInputs"
            />
            <button type="button" class="btn btn-outline btn-sm" data-testid="catalog-apply-location-btn" @click="applyLocationInputs">
              Set location
            </button>
            <button
              v-if="near"
              type="button"
              class="btn btn-ghost btn-sm"
              data-testid="catalog-clear-location-btn"
              aria-label="Clear reference location"
              @click="clearNear"
            >
              <X :size="14" /> Clear
            </button>
          </div>
        </div>

        <div v-if="near" class="near-status">
          <MapPin :size="13" />
          <span>
            Sorting from <strong class="mono">{{ formatCoords(near) }}</strong>. Products from located stores show
            their distance; stores without a GPS location are listed after located ones.
          </span>
        </div>
        <div v-else-if="sort === 'distance'" class="near-status near-warn">
          <MapPin :size="13" />
          <span>Add your location (use my location or enter latitude/longitude) to compute distances to stores.</span>
        </div>
        <div v-if="locationError" class="banner banner-error">
          <CircleX :size="15" />
          <span>{{ locationError }}</span>
        </div>

        <div class="categories-row" role="group" aria-label="Filter by category">
          <button
            type="button"
            class="category-chip"
            :class="{ active: category === 'All' }"
            data-testid="category-chip"
            data-category="All"
            @click="category = 'All'"
          >
            All <span class="chip-count">{{ allProducts.length }}</span>
          </button>
          <button
            v-for="entry in categories"
            :key="entry.category"
            type="button"
            class="category-chip"
            :class="{ active: category.toLowerCase() === entry.category.toLowerCase() }"
            data-testid="category-chip"
            :data-category="entry.category"
            @click="selectLegacyCategory(entry.category)"
          >
            {{ entry.category }} <span class="chip-count">{{ entry.count }}</span>
          </button>
        </div>
        <div class="category-tree" role="navigation" aria-label="Browse category hierarchy">
          <span class="category-tree-label">Browse categories:</span>
          <div class="category-tree-row">
            <button
              type="button"
              class="category-tree-btn"
              :class="{ active: !selectedTreeId }"
              data-testid="category-nav-all"
              @click="selectTreeCategory('All')"
            >
              All
            </button>
            <button
              v-for="facet in topCategoryFacets"
              :key="facet.id"
              type="button"
              class="category-tree-btn"
              :class="{ active: selectedTreeId === facet.id || selectedTreeId.startsWith(`${facet.id}.`) }"
              :data-category-id="facet.id"
              data-testid="category-nav-item"
              @click="selectTreeCategory(facet.id)"
            >
              {{ facet.name }} <span class="chip-count">{{ facet.count }}</span>
            </button>
          </div>
          <div v-if="subCategoryFacets.length" class="category-tree-row sub">
            <button
              v-for="facet in subCategoryFacets"
              :key="facet.id"
              type="button"
              class="category-tree-btn sub-btn"
              :class="{ active: selectedTreeId === facet.id }"
              :data-category-id="facet.id"
              data-testid="subcategory-nav-item"
              @click="selectTreeCategory(facet.id)"
            >
              {{ facet.name }} <span class="chip-count">{{ facet.count }}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="results-head">
        <h2>
          {{ category === 'All' ? 'Products' : category }}
          <span class="count-pill">{{ products.length }}</span>
        </h2>
        <div class="results-meta">
          <span class="results-note">
            {{ sort === 'distance' ? 'sorted by distance' : 'newest first' }}
            <template v-if="lockedStores">
              · {{ lockedStores }} encrypted store{{ lockedStores === 1 ? '' : 's' }} hidden until unlocked
            </template>
          </span>
          <span v-if="hiddenProductsCount > 0" class="moderation-note" data-testid="hidden-catalog-note">
            <Flag :size="12" />
            {{ hiddenProductsCount }} reported product{{ hiddenProductsCount === 1 ? '' : 's' }} hidden
          </span>
        </div>
      </div>

      <div v-if="storeService.loading.value && stores.length === 0" class="product-grid">
        <div v-for="n in 3" :key="n" class="product-card panel skeleton">
          <div class="sk sk-media"></div>
          <div class="sk sk-title"></div>
          <div class="sk sk-line"></div>
          <div class="sk sk-line short"></div>
        </div>
      </div>

      <div v-else-if="allProducts.length === 0" class="empty-card panel">
        <span class="empty-icon"><Package :size="28" /></span>
        <h3>No products listed yet</h3>
        <p>
          Publish a store with products in the Stores tab and they will appear here for everyone searching the
          catalog. Private stores appear once unlocked with their password.
        </p>
        <div class="empty-actions">
          <a class="btn btn-primary" href="#/stores"><Store :size="16" /> Go to Stores</a>
        </div>
      </div>

      <div v-else-if="products.length === 0" class="empty-card panel">
        <span class="empty-icon"><Search :size="26" /></span>
        <h3>No products match your filters</h3>
        <p>Try a different search term or choose another category.</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-outline" @click="query = ''; category = 'All'">Clear filters</button>
        </div>
      </div>

      <div v-else class="product-grid">
        <article
          v-for="entry in products"
          :key="entry.key"
          class="product-card panel fade-up"
          data-testid="product-overview-card"
          :data-product-key="entry.key"
          :data-product-id="entry.product.id"
          :data-category="entry.category"
          :data-distance-km="entry.distanceKm === null ? '' : entry.distanceKm.toFixed(4)"
        >
          <div class="product-media" :class="{ empty: !entry.image }">
            <img v-if="entry.image" :src="entry.image" :alt="entry.product.name" loading="lazy" />
            <div v-else class="media-placeholder"><Image :size="30" /></div>
            <span class="category-badge badge"><Tag :size="11" /> {{ entry.category }}</span>
            <span v-if="!isProductAvailable(entry.product)" class="distance-badge badge badge-red">Out of stock</span>
            <span v-else-if="entry.distanceKm !== null" class="distance-badge badge badge-cyan">
              <Navigation :size="11" /> {{ distanceLabel(entry.distanceKm) }}
            </span>
          </div>

          <div class="product-body">
            <div class="product-top">
              <h3 class="product-name">{{ entry.product.name }}</h3>
              <div class="product-top-badges">
                <span class="badge">v{{ productVersionOf(entry.product) }}</span>
                <span v-if="entry.product.availability === 'made_to_order'" class="badge badge-amber">Made to order</span>
                <span v-if="entry.product.availability === 'preorder'" class="badge badge-cyan">Pre-order</span>
              </div>
            </div>
            <p v-if="entry.product.description" class="product-desc">{{ entry.product.description }}</p>

            <div class="seller-lines">
              <button type="button" class="store-link" @click="openStore(entry.storeAddress)">
                <Store :size="13" />
                <span>{{ entry.storeName }}</span>
                <span class="store-npub mono">{{ shortNpub(entry.storeNpub, 14, 5) }}</span>
              </button>
              <span v-if="entry.storeLocation" class="location-line">
                <MapPin :size="13" />
                {{ entry.storeLocation.label || formatCoords(entry.storeLocation) }}
              </span>
              <span v-else class="location-line muted"><MapPin :size="13" /> No store location set</span>
            </div>

            <div class="product-price">
              <strong class="price-fiat">{{ formatFiat(entry.product.price, entry.product.currency) }}</strong>
              <span class="price-btc mono">≈ {{ formatBtc(entry.product.price, entry.product.currency) }}</span>
              <span class="price-sats mono">{{ formatSats(entry.product.price, entry.product.currency) }}</span>
            </div>

            <div class="product-foot">
              <span class="currency-chip badge">{{ entry.product.currency }} {{ CURRENCY_SYMBOLS[entry.product.currency] }}</span>
              <button
                v-if="!entry.isMine"
                type="button"
                class="btn btn-ghost btn-sm report-catalog-btn"
                :data-report-product="entry.product.id"
                :data-report-store="entry.storeAddress"
                @click="openReport(entry)"
              >
                <Flag :size="13" /> Report
              </button>
              <div class="product-foot-actions">
                <button
                  type="button"
                  class="btn btn-outline btn-sm view-store-product-btn"
                  data-testid="product-view-store-btn"
                  @click="openStore(entry.storeAddress)"
                >
                  <Store :size="14" /> {{ entry.isMine ? 'Open your store' : 'View store' }}
                </button>
                <button
                  type="button"
                  class="btn btn-primary btn-sm product-details-btn"
                  data-testid="product-more-details-btn"
                  @click="openDetails(entry)"
                >
                  <Info :size="14" /> More details
                </button>
                <template v-if="!entry.isMine">
                  <span v-if="cartQuantityForStoreProduct(entry.storePubkey, entry.storeId, entry.product.id) > 0" class="badge badge-amber" data-testid="product-in-cart-badge">
                    <ShoppingCart :size="12" /> In your cart · {{ cartQuantityForStoreProduct(entry.storePubkey, entry.storeId, entry.product.id) }}
                  </span>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm catalog-add-to-cart-btn"
                    data-testid="product-card-add-to-cart"
                    :disabled="addingCardKey === entry.key || !isProductAvailable(entry.product)"
                    @click="addCardToCart(entry)"
                  >
                    <LoaderCircle v-if="addingCardKey === entry.key" :size="14" class="spin" />
                    <ShoppingCart v-else :size="14" />
                    {{ entry.product.variants?.length ? 'Choose options' : isProductAvailable(entry.product) ? 'Add to cart' : 'Unavailable' }}
                  </button>
                  <a v-if="cartQuantityForStoreProduct(entry.storePubkey, entry.storeId, entry.product.id) > 0" class="btn btn-outline btn-sm" href="#/cart">View cart</a>
                </template>
              </div>
            </div>
          </div>
        </article>
      </div>
    </section>

    <BaseModal
      v-if="detailEntry && detailProduct"
      :title="detailProduct.name"
      :subtitle="detailEntry.storeName"
      size="lg"
      @close="closeDetails"
    >
      <div class="product-detail" data-testid="product-details-modal">
        <div v-if="detailImages.length" class="detail-gallery" :class="{ single: detailImages.length === 1 }">
          <img
            v-for="img in detailImages"
            :key="img.id"
            class="detail-image"
            :src="img.src"
            :alt="img.alt"
          />
        </div>
        <div v-else class="detail-gallery-empty">
          <Image :size="34" />
          <span>No product images</span>
        </div>

        <div class="detail-badges">
          <span class="badge"><Tag :size="12" /> {{ detailEntry.category }}</span>
          <span v-if="detailEntry.distanceKm !== null" class="badge badge-cyan">
            <Navigation :size="12" /> {{ distanceLabel(detailEntry.distanceKm) }}
          </span>
          <span v-if="detailEntry.isMine" class="badge badge-violet">
            <UserRound :size="12" /> Your product
          </span>
          <span class="badge">v{{ productVersionOf(detailProduct) }}</span>
          <span v-if="!detailAvailable" class="badge badge-red">Unavailable</span>
          <span v-else-if="detailProduct.availability === 'made_to_order'" class="badge badge-amber">Made to order</span>
        </div>

        <div class="detail-category-ids">
          <span class="field-label">Categories</span>
          <span v-for="cid in productCategoryIds(detailProduct)" :key="cid" class="badge">
            {{ categoryRegistry.displayName(cid) }} <code class="mono">{{ cid }}</code>
          </span>
        </div>

        <div v-if="detailProduct.variants?.length" class="detail-variants">
          <label class="field">
            <span class="field-label">Variant</span>
            <select v-model="detailVariantId" class="input" data-testid="product-variant-select">
              <option value="">Base product</option>
              <option v-for="variant in detailProduct.variants" :key="variant.id" :value="variant.id">
                {{ variant.name }}{{ variant.priceDeltaMinor ? ` (${variant.priceDeltaMinor > 0 ? '+' : ''}${(variant.priceDeltaMinor / 100).toFixed(2)} ${detailProduct.currency})` : '' }}
              </option>
            </select>
          </label>
        </div>

        <div class="detail-description-block">
          <h3>Description</h3>
          <p v-if="detailProduct.description" class="detail-description">{{ detailProduct.description }}</p>
          <p v-else class="detail-description muted">No description provided.</p>
        </div>

        <div class="detail-price">
          <div>
            <span class="field-label">Price</span>
            <strong class="price-fiat">{{ formatFiat(detailPriceFiat, detailProduct.currency) }}</strong>
          </div>
          <div class="detail-price-mono">
            <span class="price-btc mono">≈ {{ formatBtc(detailPriceFiat, detailProduct.currency) }}</span>
            <span class="price-sats mono">{{ formatSats(detailPriceFiat, detailProduct.currency) }}</span>
            <span class="currency-chip badge">
              {{ detailProduct.currency }} {{ CURRENCY_SYMBOLS[detailProduct.currency] }}
            </span>
          </div>
        </div>
        <div class="detail-purchase-row">
          <label class="field detail-qty-field">
            <span class="field-label">Quantity</span>
            <input v-model.number="detailQuantity" class="input qty-input" type="number" min="1" :max="detailProduct.stock ?? 999" step="1" data-testid="product-detail-quantity" />
          </label>
          <span v-if="detailProduct.stock !== undefined" class="muted small">Stock: {{ detailProduct.stock }}</span>
          <span v-else class="muted small">Availability: {{ detailProduct.availability ?? 'in_stock' }}</span>
        </div>

        <div class="detail-store">
          <div class="detail-store-info">
            <span class="detail-store-icon"><Store :size="17" /></span>
            <div>
              <strong>{{ detailEntry.storeName }}</strong>
              <span class="mono">{{ shortNpub(detailEntry.storeNpub, 22, 8) }}</span>
              <span v-if="detailEntry.storeLocation" class="detail-store-location">
                <MapPin :size="12" />
                {{ detailEntry.storeLocation.label || formatCoords(detailEntry.storeLocation) }}
              </span>
              <span v-else class="detail-store-location muted">
                <MapPin :size="12" /> No store location set
              </span>
            </div>
          </div>
          <button
            type="button"
            class="btn btn-outline btn-sm detail-view-store-btn"
            @click="openStoreFromDetails"
          >
            <Store :size="14" /> View store
          </button>
        </div>

        <div v-if="detailError" class="banner banner-error">
          <CircleX :size="15" />
          <span>{{ detailError }}</span>
        </div>
      </div>

      <template #footer>
        <button
          v-if="!detailEntry.isMine"
          type="button"
          class="btn btn-ghost detail-report-btn"
          @click="reportFromDetails"
        >
          <Flag :size="14" /> Report
        </button>
        <button
          v-if="!detailEntry.isMine"
          type="button"
          class="btn btn-ghost"
          data-testid="platform-report-product-btn"
          @click="platformReportFromDetails"
        >
          <Flag :size="14" /> Report to moderators
        </button>
        <button type="button" class="btn btn-ghost" @click="closeDetails">Close</button>
        <template v-if="detailEntry.isMine">
          <button type="button" class="btn btn-primary" @click="openStoreFromDetails">
            <Store :size="15" /> Open your store
          </button>
        </template>
        <template v-else>
          <span v-if="detailCartItem" class="badge badge-amber">
            <ShoppingCart :size="12" /> In your cart · {{ detailCartItem.quantity }}
          </span>
          <a v-if="detailCartItem" class="btn btn-outline" href="#/cart" @click="closeDetails">
            <ShoppingCart :size="15" /> View cart
          </a>
          <button
            type="button"
            class="btn btn-primary add-to-cart-btn"
            data-testid="product-detail-add-to-cart"
            :disabled="addingToCart || !detailAvailable || !Number.isInteger(detailQuantity) || detailQuantity < 1"
            @click="addDetailToCart"
          >
            <LoaderCircle v-if="addingToCart" :size="15" class="spin" />
            <ShoppingCart v-else :size="15" />
            {{ addingToCart ? 'Adding…' : detailCartItem ? 'Add more to cart' : 'Add to cart' }}
          </button>
        </template>
      </template>
    </BaseModal>

    <ReportModal
      v-if="reportTarget"
      :store="reportTarget.store"
      :product="reportTarget.product"
      @close="reportTarget = null"
      @reported="reportTarget = null"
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
  </div>
</template>

<style scoped>
.products-view {
  padding-bottom: 72px;
}
.catalog-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 32px;
  align-items: center;
  padding-top: 38px;
  padding-bottom: 26px;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent-2);
}
.hero-title {
  margin-top: 12px;
  font-size: clamp(32px, 4.2vw, 50px);
  line-height: 1.05;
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
  margin-top: 14px;
  max-width: 620px;
  color: var(--text-soft);
  font-size: 15px;
  line-height: 1.62;
}
.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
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
}
.hero-side {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 18px;
  border-radius: 18px;
}
.side-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--text-soft);
  font-size: 12.5px;
  line-height: 1.5;
}
.side-row svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}
.catalog {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.catalog-toolbar {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 16px;
  border-radius: 18px;
}
.search-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.search-wrap {
  position: relative;
  flex: 1;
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
  padding-left: 36px;
}
.sort-location-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.sort-group {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
  background: transparent;
  border: 0;
}
.sort-btn:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
.sort-btn.active {
  background: rgba(212, 164, 95, 0.2);
  color: #f6ead8;
  box-shadow: inset 0 0 0 1px rgba(212, 164, 95, 0.34);
}
.near-box {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.coord-input {
  width: 112px;
  height: 34px;
  font-size: 11.5px;
  padding: 0 9px;
}
.near-status {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 8px 11px;
  border-radius: 10px;
  border: 1px solid rgba(127, 168, 160, 0.22);
  background: rgba(127, 168, 160, 0.06);
  color: var(--text-soft);
  font-size: 12px;
  line-height: 1.45;
}
.near-status svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}
.near-warn {
  border-color: rgba(224, 179, 109, 0.25);
  background: rgba(224, 179, 109, 0.07);
}
.near-warn svg {
  color: var(--amber);
}
.categories-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.category-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}
.category-chip:hover {
  color: var(--text);
  border-color: var(--border-strong);
}
.category-chip.active {
  background: rgba(212, 164, 95, 0.18);
  border-color: rgba(212, 164, 95, 0.42);
  color: #f6ead8;
}
.chip-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.08);
  font-size: 10.5px;
  color: var(--muted);
}
.results-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.results-head h2 {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 21px;
  font-weight: 760;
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
.results-meta {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.results-note {
  color: var(--muted);
  font-size: 12px;
}
.product-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.product-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 18px;
  transition:
    transform 0.16s ease,
    border-color 0.16s ease;
}
.product-card:hover {
  transform: translateY(-2px);
  border-color: rgba(212, 164, 95, 0.4);
}
.product-media {
  position: relative;
  height: 176px;
  background: rgba(255, 255, 255, 0.035);
  border-bottom: 1px solid var(--border);
  overflow: hidden;
}
.product-media.empty {
  display: flex;
  align-items: center;
  justify-content: center;
}
.product-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.media-placeholder {
  color: var(--faint);
}
.category-badge {
  position: absolute;
  top: 10px;
  left: 10px;
  background: rgba(23, 18, 15, 0.78);
  backdrop-filter: blur(8px);
  color: #e6e2ff;
  border-color: rgba(212, 164, 95, 0.35);
}
.distance-badge {
  position: absolute;
  right: 10px;
  bottom: 10px;
  background: rgba(23, 18, 15, 0.8);
}
.product-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 14px;
  flex: 1;
}
.product-name {
  font-size: 16.5px;
  font-weight: 720;
  letter-spacing: -0.01em;
}
.product-desc {
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-line;
}
.seller-lines {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.store-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-soft);
  font-size: 12.5px;
  font-weight: 650;
  text-align: left;
}
.store-link:hover {
  color: #fff;
}
.store-link svg,
.location-line svg {
  flex: none;
  color: var(--accent-2);
}
.store-npub {
  font-size: 10.5px;
  color: var(--faint);
  font-weight: 400;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.location-line {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.4;
}
.location-line.muted {
  color: var(--faint);
}
.location-line.muted svg {
  color: var(--faint);
}
.product-price {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 11px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  margin-top: auto;
}
.price-fiat {
  font-size: 18px;
  font-weight: 780;
  letter-spacing: -0.02em;
}
.price-btc {
  font-size: 12px;
  font-weight: 600;
  color: #e6bc7f;
}
.price-sats {
  font-size: 10.5px;
  color: var(--muted);
}
.product-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.currency-chip {
  font-size: 10.5px;
}
.product-foot-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}
.product-detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.detail-gallery {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.detail-gallery.single {
  grid-template-columns: 1fr;
}
.detail-image {
  width: 100%;
  height: 170px;
  object-fit: cover;
  display: block;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.detail-gallery.single .detail-image {
  height: 240px;
}
.detail-gallery-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 150px;
  border-radius: 12px;
  border: 1px dashed var(--border);
  background: rgba(255, 255, 255, 0.025);
  color: var(--faint);
  font-size: 12px;
}
.detail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.detail-description-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.detail-description-block h3 {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.detail-description {
  color: var(--text-soft);
  font-size: 13.5px;
  line-height: 1.6;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.detail-description.muted {
  color: var(--faint);
}
.detail-price {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.detail-price > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.detail-price-mono {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}
.detail-price-mono .currency-chip {
  margin-top: 2px;
}
.detail-store {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.detail-store-info {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.detail-store-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: rgba(212, 164, 95, 0.16);
  color: #f4e2c2;
  flex: none;
}
.detail-store-info > div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.detail-store-info strong {
  font-size: 13.5px;
  font-weight: 700;
}
.detail-store-info .mono {
  font-size: 11px;
  color: var(--faint);
}
.detail-store-location {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.4;
}
.detail-store-location svg {
  flex: none;
  color: var(--accent-2);
}
.detail-store-location.muted,
.detail-store-location.muted svg {
  color: var(--faint);
}
.detail-report-btn {
  margin-right: auto;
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
.empty-card p {
  max-width: 520px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.empty-actions {
  display: flex;
  gap: 8px;
  justify-content: center;
  flex-wrap: wrap;
}
.skeleton {
  min-height: 330px;
  padding: 14px;
  gap: 10px;
  display: flex;
  flex-direction: column;
}
.sk {
  border-radius: 8px;
  background: linear-gradient(90deg, rgba(235, 213, 186, 0.08), rgba(235, 213, 186, 0.16), rgba(235, 213, 186, 0.08));
  background-size: 200% 100%;
  animation: shimmer 1.4s infinite;
}
.sk-media {
  height: 160px;
}
.sk-title {
  width: 65%;
  height: 20px;
}
.sk-line {
  width: 100%;
  height: 12px;
}
.sk-line.short {
  width: 70%;
}
@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}
@media (max-width: 1020px) {
  .product-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .catalog-hero {
    grid-template-columns: 1fr;
  }
  .hero-side {
    display: none;
  }
}
@media (max-width: 660px) {
  .product-grid {
    grid-template-columns: 1fr;
  }
}
</style>
