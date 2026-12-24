<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import L from 'leaflet'

interface OsmMapPoint {
  id?: string
  lat: number
  lng: number
  label?: string
  title?: string
  kind?: 'primary' | 'user' | 'store'
}

const props = withDefaults(
  defineProps<{
    points?: OsmMapPoint[]
    center?: { lat: number; lng: number } | null
    editable?: boolean
    fit?: boolean
    zoom?: number
    height?: string
    ariaLabel?: string
  }>(),
  {
    points: () => [],
    center: null,
    editable: false,
    fit: false,
    zoom: 13,
    height: '260px',
    ariaLabel: 'OpenStreetMap',
  },
)

const emit = defineEmits<{ (e: 'pick', point: { lat: number; lng: number }): void }>()

const host = ref<HTMLElement | null>(null)
let map: L.Map | null = null
let markerLayer: L.LayerGroup | null = null
let resizeTimer: number | null = null

function rounded(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

function makeIcon(point: OsmMapPoint): L.DivIcon {
  const kind = point.kind ?? (props.editable ? 'primary' : 'store')
  return L.divIcon({
    className: `hall-map-marker hall-map-marker--${kind}`,
    html: '<span class="hall-map-pin"><span></span></span>',
    iconSize: [30, 38],
    iconAnchor: [15, 36],
  })
}

function drawMarkers(): void {
  if (!map || !markerLayer) return
  markerLayer.clearLayers()
  for (const point of props.points) {
    const marker = L.marker([point.lat, point.lng], {
      icon: makeIcon(point),
      draggable: props.editable && point.kind !== 'user',
      keyboard: false,
      title: point.title ?? point.label ?? '',
    })
    if (props.editable) {
      marker.on('dragend', () => {
        const pos = marker.getLatLng()
        emit('pick', { lat: rounded(pos.lat), lng: rounded(pos.lng) })
      })
    }
    if (point.label || point.title) marker.bindTooltip(point.label ?? point.title ?? '', { direction: 'top', offset: [0, -30] })
    marker.addTo(markerLayer)
  }
  if (props.fit && props.points.length) {
    const bounds = L.latLngBounds(props.points.map((p) => [p.lat, p.lng] as [number, number]))
    if (props.points.length === 1) map.setView(bounds.getCenter(), Math.max(props.zoom, 14))
    else map.fitBounds(bounds.pad(0.25), { maxZoom: 15 })
  }
}

function initialCenter(): [number, number] {
  if (props.center) return [props.center.lat, props.center.lng]
  const first = props.points[0]
  if (first) return [first.lat, first.lng]
  return [25, 10]
}

function panTo(lat: number, lng: number, zoom?: number): void {
  if (!map) return
  map.setView([lat, lng], zoom ?? Math.max(map.getZoom(), props.zoom))
}

defineExpose({ panTo, redraw: drawMarkers })

onMounted(() => {
  if (!host.value) return
  const start = initialCenter()
  map = L.map(host.value, {
    center: start,
    zoom: props.zoom,
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
    scrollWheelZoom: props.editable,
    dragging: true,
    zoomControl: true,
    attributionControl: true,
  })
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(map)
  markerLayer = L.layerGroup().addTo(map)
  if (props.editable) {
    map.on('click', (event: L.LeafletMouseEvent) => {
      emit('pick', { lat: rounded(event.latlng.lat), lng: rounded(event.latlng.lng) })
    })
  }
  drawMarkers()
  resizeTimer = window.setTimeout(() => map?.invalidateSize(), 80)
})

watch(
  () => props.points,
  () => {
    drawMarkers()
  },
  { deep: true },
)

watch(
  () => props.center,
  (center) => {
    if (!center || props.editable) return
    map?.setView([center.lat, center.lng], props.fit ? Math.max(props.zoom, 14) : props.zoom)
  },
)

onBeforeUnmount(() => {
  if (resizeTimer !== null) window.clearTimeout(resizeTimer)
  try {
    map?.stop()
    map?.remove()
  } catch {
    /* map may already be torn down */
  }
  map = null
  markerLayer = null
})
</script>

<template>
  <div
    class="osm-map-wrap"
    data-testid="osm-map"
    :style="{ height }"
    role="application"
    :aria-label="ariaLabel"
  >
    <div ref="host" class="osm-map-host"></div>
  </div>
</template>

<style scoped>
.osm-map-wrap {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 14px;
  border: 1px solid var(--border-strong);
  background: #101827;
  z-index: 0;
}
.osm-map-host {
  width: 100%;
  height: 100%;
  min-height: 140px;
}
.osm-map-wrap :deep(.leaflet-container) {
  width: 100%;
  height: 100%;
  background: #0d1626;
  font-family: var(--font-sans);
  font-size: 11px;
}
.osm-map-wrap :deep(.leaflet-control-attribution) {
  background: rgba(23, 18, 15, 0.78);
  color: var(--muted);
  font-size: 10px;
  border-radius: 6px 0 0 0;
}
.osm-map-wrap :deep(.leaflet-control-attribution a) {
  color: var(--accent-2);
}
.osm-map-wrap :deep(.leaflet-bar a) {
  background: rgba(10, 17, 32, 0.92);
  color: var(--text);
  border-bottom-color: var(--border);
}
.osm-map-wrap :deep(.leaflet-bar a:hover) {
  background: rgba(30, 41, 59, 0.96);
}
.osm-map-wrap :deep(.hall-map-marker) {
  background: transparent;
  border: none;
}
.osm-map-wrap :deep(.hall-map-pin) {
  position: absolute;
  left: 3px;
  top: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50% 50% 50% 5px;
  transform: rotate(-45deg);
  background: linear-gradient(135deg, #e0b36d, #7fa8a0);
  border: 2px solid #1a120c;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.55);
}
.osm-map-wrap :deep(.hall-map-pin span) {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #1a120c;
  transform: rotate(45deg);
}
.osm-map-wrap :deep(.hall-map-marker--user .hall-map-pin) {
  background: linear-gradient(135deg, #8fb88a, #7fa8a0);
}
.osm-map-wrap :deep(.hall-map-marker--primary .hall-map-pin) {
  background: linear-gradient(135deg, #e0b36d, #d97a6c);
}
.osm-map-wrap :deep(.leaflet-tooltip) {
  background: rgba(8, 14, 27, 0.94);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  box-shadow: var(--shadow-lg);
  font-size: 11px;
}
</style>
