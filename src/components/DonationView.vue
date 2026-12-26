<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ArrowRight,
  Beer,
  Bitcoin,
  Check,
  CircleX,
  Code,
  Copy,
  ExternalLink,
  Heart,
  LoaderCircle,
  QrCode,
  Sparkles,
  Zap,
} from '@lucide/vue'
import {
  BITCOIN_ADDRESS,
  DEVELOPER_GITHUB_URL,
  DEVELOPER_NAME,
  DEVELOPER_PORTFOLIO_URL,
  DONATE_DEFAULT_SATS,
  DONATE_PRESETS_SATS,
  LIGHTNING_ADDRESS,
  LnurlRangeError,
  parseDonationQuery,
  requestLightningInvoice,
} from '../lib/donate'

const sats = ref(DONATE_DEFAULT_SATS)
const customSats = ref<number | string>('')
const customActive = ref(false)
const comment = ref('')
const invoice = ref('')
const loading = ref(false)
const statusMessage = ref('Pick an amount — a Lightning invoice appears here.')
const statusKind = ref<'' | 'ok' | 'err'>('')
const addrCopied = ref(false)
const invCopied = ref(false)
const btcCopied = ref(false)
const qrCanvas = ref<HTMLCanvasElement | null>(null)
const qrError = ref('')
const bitcoinQrSrc = `${import.meta.env.BASE_URL}bitcoin-donation-qr.svg`

const displaySats = computed(() => {
  if (customActive.value) {
    const n = Number(customSats.value)
    if (Number.isFinite(n) && n > 0) return Math.floor(n)
  }
  return sats.value
})

const projects = [
  {
    name: 'Nostr Pub',
    tag: 'Nostr · WebRTC',
    description: 'Serverless P2P WebRTC rooms, encrypted messenger, self-custodial marketplace and live audio/video conversations on Nostr.',
    url: 'https://hdlopesrocha.github.io/nostr-pub/',
  },
  {
    name: 'Vulkan Engine',
    tag: 'C++23 · Vulkan',
    description: 'Flagship Vulkan engine with octree SDF terrain, raymarched displacement and water, dynamic weather and real-world scenes.',
    url: 'https://github.com/hdlopesrocha/vulkan-engine',
  },
  {
    name: 'SDF Compression',
    tag: 'GPU · SDF',
    description: 'LOD-aware hierarchical SDF compression framework with 24 GPU codecs, continuous LOD interpolation and an interactive viewer.',
    url: 'https://hdlopesrocha.github.io/sdf-compression/',
  },
  {
    name: 'Infinity Edge Web',
    tag: 'WebGL2 · VR',
    description: 'Browser recreation of the 2013 XNA space combat game in Vue 3 + TypeScript + raw WebGL2 with WASM, VR and Nostr multiplayer.',
    url: 'https://hdlopesrocha.github.io/infinity-edge-web/',
  },
  {
    name: 'OpenSky VR',
    tag: 'Astronomy · VR',
    description: 'Real-time 360° planetarium with NASA sky map, live planets, JPL asteroids, satellites, constellations and Cardboard VR.',
    url: 'https://hdlopesrocha.github.io/open-sky/',
  },
  {
    name: 'Web Gource',
    tag: 'Three.js · WebGL',
    description: 'Browser WebGL reimplementation of Gource with force-directed git histories, VR support and deterministic 60 fps video export.',
    url: 'https://hdlopesrocha.github.io/web-gource/',
  },
  {
    name: 'PDF Reader',
    tag: 'Android · Kotlin',
    description: 'Offline-first native Android PDF reader with PDFium, OCR, incremental TTS, FTS5 search and no INTERNET permission.',
    url: 'https://hdlopesrocha.github.io/readme/',
  },
  {
    name: 'Road Copilot',
    tag: 'Android · OSM',
    description: 'Predictive navigation and voice co-driver with OpenStreetMap routing, OBD-II telemetry, offline map packs and 48 languages.',
    url: 'https://hdlopesrocha.github.io/road-copilot/',
  },
]

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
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
}
async function copyLightning(): Promise<void> {
  await copyText(LIGHTNING_ADDRESS)
  addrCopied.value = true
  window.setTimeout(() => (addrCopied.value = false), 2000)
}
async function copyInvoice(): Promise<void> {
  await copyText(invoice.value)
  invCopied.value = true
  window.setTimeout(() => (invCopied.value = false), 2000)
}
async function copyBitcoin(): Promise<void> {
  await copyText(BITCOIN_ADDRESS)
  btcCopied.value = true
  window.setTimeout(() => (btcCopied.value = false), 2000)
}

function pickPreset(preset: number): void {
  sats.value = preset
  customSats.value = ''
  customActive.value = false
}

async function generate(): Promise<void> {
  statusKind.value = ''
  qrError.value = ''
  const amountSats = displaySats.value
  if (!Number.isFinite(amountSats) || amountSats < 1) {
    statusMessage.value = 'Enter at least 1 sat.'
    statusKind.value = 'err'
    return
  }
  loading.value = true
  invoice.value = ''
  statusMessage.value = 'Fetching LNURL parameters…'
  try {
    const result = await requestLightningInvoice({ amountSats, comment: comment.value })
    invoice.value = result.invoice
    statusMessage.value = `Invoice for ${result.amountSats.toLocaleString('en-US')} sats ready — scan the QR or open it in your Lightning wallet.`
    statusKind.value = 'ok'
    await nextTick()
    try {
      const mod = await import('qrcode')
      const QRCode = mod.default
      const canvas = qrCanvas.value
      if (!canvas) throw new Error('QR canvas unavailable')
      await QRCode.toCanvas(canvas, result.invoice, {
        width: 320,
        margin: 1,
        color: { dark: '#09090b', light: '#ffffff' },
      })
      // qrcode writes inline pixel width/height styles that would override the shared
      // square CSS sizing; clear them so the canvas matches the Bitcoin QR exactly.
      canvas.style.removeProperty('width')
      canvas.style.removeProperty('height')
    } catch {
      qrError.value = 'QR rendering is unavailable — copy the invoice below into your Lightning wallet.'
    }
  } catch (err) {
    if (err instanceof LnurlRangeError) {
      statusMessage.value = `This Lightning wallet allows ${err.minSats.toLocaleString('en-US')}–${err.maxSats.toLocaleString('en-US')} sats.`
    } else {
      statusMessage.value =
        'Lightning wallet unreachable — send to the Lightning address above from any Lightning wallet instead.'
    }
    statusKind.value = 'err'
  } finally {
    loading.value = false
  }
}

function scrollToDonateOptions(): void {
  const hash = window.location.hash
  if (hash !== '#donate-options' && !hash.endsWith('#donate-options')) return
  void nextTick(() => {
    window.requestAnimationFrame(() => {
      document.getElementById('donate-options')?.scrollIntoView({ block: 'start' })
    })
  })
}

onMounted(async () => {
  window.addEventListener('hashchange', scrollToDonateOptions)
  scrollToDonateOptions()
  const parsed = parseDonationQuery(window.location.search)
  if (parsed.comment) comment.value = parsed.comment
  if (parsed.sats !== undefined) {
    if ((DONATE_PRESETS_SATS as readonly number[]).includes(parsed.sats)) {
      sats.value = parsed.sats
      customSats.value = ''
      customActive.value = false
    } else {
      customSats.value = parsed.sats
      customActive.value = true
    }
    await generate()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', scrollToDonateOptions)
})
</script>

<template>
  <div class="donate-page" data-testid="donation-page">
    <div class="container donate-hero">
      <div class="donate-hero-copy">
        <span class="eyebrow"><Beer :size="14" /> Buy me a beer</span>
        <h1>Build cool things? <span class="grad-text">Buy me a beer 🍻</span></h1>
        <p class="page-lead">
          Hi, I'm <strong>{{ DEVELOPER_NAME }}</strong> — a passionate developer. I build
          <strong>Nostr Pub</strong> and many other open-source projects <strong>for free</strong>: no ads, no
          subscriptions, no paywalls and no tracking. I do this because I love building tools that bring people together,
          push what the browser can do and are a joy to use.
        </p>
        <p class="page-lead">
          If something I made saved you time, taught you something, inspired you or simply made your day a little better,
          consider buying me a beer. Every donation is optional, goes directly to me, and helps me keep spending late nights
          building, fixing and shipping open-source software for everyone.
        </p>
        <div class="hero-actions">
          <a class="btn btn-primary btn-lg" href="#/donate#donate-options" data-testid="donation-jump-options">
            <Beer :size="17" /> Buy me a beer
          </a>
          <a
            class="btn btn-outline btn-lg"
            :href="DEVELOPER_PORTFOLIO_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="donation-portfolio-hero-link"
          >
            <ExternalLink :size="16" /> hdlopesrocha.github.io
          </a>
        </div>
        <div class="donate-pills">
          <span class="pill"><Heart :size="12" /> 100% free &amp; open source</span>
          <span class="pill"><Zap :size="12" /> Lightning &amp; Bitcoin</span>
          <span class="pill"><Bitcoin :size="12" /> Direct to the developer</span>
        </div>
      </div>
      <div class="donate-mug" aria-hidden="true">
        <div class="beer-glow"></div>
        <div class="beer-mug">🍻</div>
        <strong>Cheers!</strong>
        <span>Thanks for supporting independent open source.</span>
      </div>
    </div>

    <div class="container donate-content">
      <!-- Why donate -->
      <section class="donate-why panel">
        <div class="section-head">
          <h2><Sparkles :size="19" /> Why your support matters</h2>
          <span class="badge badge-amber">Passionate developer · free forever</span>
        </div>
        <div class="why-grid">
          <div class="why-card">
            <strong><Code :size="15" /> Built for the love of it</strong>
            <p>I write open-source code in my own time — from protocol design and cryptography to rendering and mobile apps. I share it freely so anyone can use, learn from or build on it.</p>
          </div>
          <div class="why-card">
            <strong><Zap :size="15" /> No ads, no paywalls</strong>
            <p>There is no company behind this, no analytics or tracking and no premium tier. A beer is a simple, direct way to say “thanks, keep going”.</p>
          </div>
          <div class="why-card">
            <strong><Heart :size="15" /> More time to build</strong>
            <p>Donations pay for my time, testing devices, domains and the occasional coffee-fuelled late-night debugging session — so I can keep shipping improvements for everyone.</p>
          </div>
        </div>
      </section>

      <!-- Other projects -->
      <section class="panel projects-section">
        <div class="section-head">
          <h2><ExternalLink :size="19" /> Other things I'm building</h2>
          <a
            class="btn btn-outline btn-sm"
            :href="DEVELOPER_PORTFOLIO_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="donation-portfolio-link"
          >
            Explore all projects <ArrowRight :size="13" />
          </a>
        </div>
        <p class="section-lead">
          Nostr Pub is just one of my projects. If you like this one, there is a good chance you'll enjoy the rest — all
          showcased with live demos, screenshots and source links at
          <a :href="DEVELOPER_PORTFOLIO_URL" target="_blank" rel="noopener noreferrer">hdlopesrocha.github.io</a>.
        </p>
        <div class="project-grid">
          <a
            v-for="project in projects"
            :key="project.name"
            class="project-card"
            :href="project.url"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="donation-project-card"
          >
            <span class="project-tag">{{ project.tag }}</span>
            <strong>{{ project.name }} <ExternalLink :size="11" /></strong>
            <span>{{ project.description }}</span>
          </a>
        </div>
        <div class="portfolio-cta">
          <a
            class="btn btn-primary"
            :href="DEVELOPER_PORTFOLIO_URL"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="donation-portfolio-cta"
          >
            <ExternalLink :size="15" /> Visit hdlopesrocha.github.io
          </a>
          <a
            class="btn btn-ghost"
            :href="DEVELOPER_GITHUB_URL"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub · @hdlopesrocha
          </a>
        </div>
      </section>

      <!-- Donation options (same system as portfolio) -->
      <section id="donate-options" class="donation-options" aria-label="Donation options">
        <!-- Lightning -->
        <div class="donate-card panel" data-testid="donation-lightning-card">
          <div class="card-head">
            <span class="eyebrow"><Zap :size="13" /> Lightning</span>
            <h2>Buy me a beer with sats</h2>
            <p class="section-lead">
              Pick an amount and an invoice is generated on the spot via my Lightning Address (LNURL-pay) — pay it from any
              Lightning wallet. No account, no backend, no middleman.
            </p>
          </div>
          <div class="addr-row">
            <code class="addr" data-testid="donation-lightning-address">{{ LIGHTNING_ADDRESS }}</code>
            <button type="button" class="btn btn-outline btn-sm" data-testid="donation-copy-lightning" @click="copyLightning">
              <component :is="addrCopied ? Check : Copy" :size="13" />
              {{ addrCopied ? 'Copied ✓' : 'Copy' }}
            </button>
          </div>
          <div class="amounts" role="group" aria-label="Donation amount in sats">
            <button
              v-for="preset in DONATE_PRESETS_SATS"
              :key="preset"
              type="button"
              class="chip mono"
              :class="{ active: sats === preset && !customActive }"
              :aria-pressed="sats === preset && !customActive ? 'true' : 'false'"
              :data-testid="`donation-preset-${preset}`"
              @click="pickPreset(preset)"
            >
              {{ preset.toLocaleString('en-US') }} sats
            </button>
            <label class="custom mono">
              <input
                v-model.number="customSats"
                type="number"
                min="1"
                max="100000"
                step="1"
                inputmode="numeric"
                placeholder="custom"
                aria-label="Custom amount in sats"
                data-testid="donation-custom-sats"
                @input="customActive = true"
              />
              <span>sats</span>
            </label>
          </div>
          <label class="field">
            <span class="field-label">Comment <span class="muted small">(optional, shown with the payment)</span></span>
            <input
              v-model="comment"
              class="input"
              type="text"
              maxlength="200"
              placeholder="thanks for the pixels"
              data-testid="donation-comment"
            />
          </label>
          <div class="generate-row">
            <button
              type="button"
              class="btn btn-primary"
              :disabled="loading"
              data-testid="donation-generate-btn"
              @click="generate"
            >
              <LoaderCircle v-if="loading" :size="15" class="spin" />
              <Zap v-else :size="15" />
              {{ loading ? 'Talking to wallet…' : `Generate ${displaySats.toLocaleString('en-US')} sat invoice` }}
            </button>
            <span class="muted small">Invoices expire — pay promptly. Payment can't be detected from this page; thank you either way.</span>
          </div>
          <p class="status-line mono" :class="statusKind" role="status" aria-live="polite" data-testid="donation-status">
            {{ statusMessage }}
          </p>
          <div v-if="invoice" class="invoice-panel" data-testid="donation-invoice">
            <div class="invoice-qr-wrap">
              <canvas
                v-show="!qrError"
                ref="qrCanvas"
                width="320"
                height="320"
                class="donation-qr invoice-qr"
                aria-label="Lightning invoice QR code"
                data-testid="donation-invoice-qr"
              ></canvas>
              <p v-if="qrError" class="banner banner-amber">
                <CircleX :size="14" /> {{ qrError }}
              </p>
            </div>
            <div class="invoice-details">
              <code class="bolt11" data-testid="donation-bolt11">{{ invoice }}</code>
              <div class="invoice-actions">
                <button type="button" class="btn btn-outline btn-sm" data-testid="donation-invoice-copy" @click="copyInvoice">
                  <component :is="invCopied ? Check : Copy" :size="13" />
                  {{ invCopied ? 'Copied ✓' : 'Copy invoice' }}
                </button>
                <a class="btn btn-primary btn-sm" :href="`lightning:${invoice}`" data-testid="donation-open-wallet">
                  <Zap :size="13" /> Open in wallet
                </a>
              </div>
            </div>
          </div>
        </div>

        <!-- Bitcoin Silent Payments -->
        <div class="donate-card panel bitcoin-card" data-testid="donation-bitcoin-card">
          <div class="card-head">
            <span class="eyebrow"><Bitcoin :size="13" /> Bitcoin</span>
            <h2>Donate with Bitcoin</h2>
            <p class="section-lead">
              Silent Payments (BIP-352) — scan the styled QR code or copy the reusable Silent Payments address from any
              supporting Bitcoin wallet. It stays private and reuses one static address.
            </p>
          </div>
          <div class="addr-row">
            <code class="addr btc-addr" data-testid="donation-bitcoin-address">{{ BITCOIN_ADDRESS }}</code>
            <button type="button" class="btn btn-outline btn-sm" data-testid="donation-copy-bitcoin" @click="copyBitcoin">
              <component :is="btcCopied ? Check : Copy" :size="13" />
              {{ btcCopied ? 'Copied ✓' : 'Copy' }}
            </button>
          </div>
          <figure class="bitcoin-qr">
            <img
              :src="bitcoinQrSrc"
              width="280"
              height="280"
              class="donation-qr"
              alt="Styled QR code for the Bitcoin Silent Payments donation address"
              loading="lazy"
              data-testid="donation-bitcoin-qr"
            />
            <figcaption>Bitcoin · Silent Payments (BIP-352)</figcaption>
          </figure>
        </div>
      </section>

      <div class="donate-thanks panel">
        <Beer :size="22" />
        <div>
          <strong>Thank you for supporting open source 🍻</strong>
          <p>
            Whether you donate or simply use, share and star the projects, you're part of what makes building them
            worthwhile. Want to see what else I'm making? Visit
            <a :href="DEVELOPER_PORTFOLIO_URL" target="_blank" rel="noopener noreferrer">hdlopesrocha.github.io</a>.
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.donate-page { padding-bottom: 48px; }
.donate-hero { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(240px, 0.65fr); gap: 24px; align-items: center; padding-top: 30px; padding-bottom: 20px; }
.donate-hero-copy { display: flex; flex-direction: column; gap: 11px; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: var(--amber); }
.donate-hero h1 { font-size: clamp(28px, 4.8vw, 46px); line-height: 1.08; font-weight: 800; letter-spacing: -0.025em; }
.grad-text { color: var(--text); }
.page-lead { color: var(--text-soft); font-size: 14.2px; line-height: 1.7; max-width: 760px; }
.hero-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
.donate-pills { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 4px 9px; border-radius: 99px; border: 1px solid var(--border); background: rgba(255,255,255,0.03); color: var(--text-soft); font-size: 11.5px; font-weight: 600; }
.donate-mug { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; border-radius: 22px; border: 1px solid rgba(255,255,255,0.35); background: radial-gradient(circle at 50% 20%, rgba(255,255,255,0.18), transparent 62%), rgba(255,255,255,0.025); text-align: center; position: relative; overflow: hidden; min-height: 230px; }
.beer-glow { position: absolute; width: 220px; height: 220px; border-radius: 50%; background: radial-gradient(circle, rgba(255,255,255,0.24), transparent 68%); filter: blur(4px); pointer-events: none; }
.beer-mug { font-size: 74px; line-height: 1; filter: drop-shadow(0 8px 18px rgba(0,0,0,0.35)); }
.donate-mug strong { font-size: 17px; color: var(--text); }
.donate-mug span { font-size: 12px; color: var(--muted); max-width: 220px; line-height: 1.5; }
.donate-content { display: flex; flex-direction: column; gap: 14px; margin-top: 12px; }
.panel { border-radius: 18px; border: 1px solid var(--border); background: var(--panel); padding: 18px; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
.section-head h2 { display: inline-flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 780; margin: 0; }
.section-head h2 svg { color: var(--amber); }
.section-lead { color: var(--text-soft); font-size: 13.4px; line-height: 1.65; }
.section-lead a, .donate-thanks a { color: var(--amber); text-decoration: underline; text-underline-offset: 2px; }
.why-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
.why-card { display: flex; flex-direction: column; gap: 5px; padding: 12px; border-radius: 13px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); }
.why-card strong { display: inline-flex; align-items: center; gap: 6px; font-size: 13.2px; }
.why-card strong svg { color: var(--amber); }
.why-card p { color: var(--muted); font-size: 12.3px; line-height: 1.6; }
.project-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-top: 10px; }
.project-card { display: flex; flex-direction: column; gap: 4px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); color: var(--text); text-decoration: none; transition: border-color .14s ease, background .14s ease, transform .12s ease; }
.project-card:hover { border-color: rgba(255,255,255,0.48); background: var(--amber-soft); transform: translateY(-1px); }
.project-tag { font-family: var(--font-mono); font-size: 9.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--amber); }
.project-card strong { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; }
.project-card strong svg { color: var(--faint); flex: none; }
.project-card > span:last-child { color: var(--muted); font-size: 11.7px; line-height: 1.5; }
.portfolio-cta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.donation-options { display: grid; grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr); gap: 14px; align-items: start; scroll-margin-top: 90px; }
.donate-card { display: flex; flex-direction: column; gap: 11px; }
.card-head h2 { font-size: 19px; font-weight: 780; margin: 4px 0 5px; }
.addr-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.addr { flex: 1; min-width: 180px; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--border); background: rgba(9,9,11,0.65); color: #e4e4e7; font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; user-select: all; }
.btc-addr { font-size: 10.8px; line-height: 1.5; }
.amounts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.chip { padding: 6px 12px; border-radius: 99px; border: 1px solid var(--border); background: transparent; color: var(--muted); font-size: 12px; font-weight: 650; cursor: pointer; transition: border-color .12s ease, background .12s ease, color .12s ease; }
.chip:hover { color: var(--text); border-color: rgba(255,255,255,0.5); }
.chip.active { background: var(--amber-soft); border-color: rgba(255,255,255,0.6); color: var(--text); }
.custom { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: 11.5px; }
.custom input { width: 96px; height: 34px; padding: 0 10px; border-radius: 99px; border: 1px solid var(--border); background: rgba(9,9,11,0.65); color: var(--text); font-family: inherit; }
.field { display: flex; flex-direction: column; gap: 5px; }
.field-label { font-size: 12px; font-weight: 650; color: var(--text-soft); }
.input { width: 100%; }
.generate-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.status-line { font-size: 11.8px; line-height: 1.5; color: var(--muted); }
.status-line.ok { color: #86efac; }
.status-line.err { color: #fca5a5; }
.invoice-panel { display: grid; grid-template-columns: minmax(0, 280px) minmax(0, 1fr); gap: 12px; align-items: start; padding: 11px; border-radius: 13px; border: 1px solid var(--border); background: var(--panel-soft); }
.invoice-qr-wrap { display: flex; justify-content: center; }
/* Shared square sizing so the Lightning and Bitcoin QR codes always render identically. */
.donation-qr { display: block; width: min(280px, 100%); height: auto; aspect-ratio: 1 / 1; object-fit: contain; border-radius: 16px; }
.invoice-qr { background: #fff; }
.invoice-details { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.bolt11 { display: block; padding: 8px; border-radius: 9px; border: 1px solid var(--border); background: rgba(9,9,11,0.65); color: #e4e4e7; font-family: var(--font-mono); font-size: 10.5px; line-height: 1.5; overflow-wrap: anywhere; max-height: 110px; overflow-y: auto; user-select: all; }
.invoice-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.bitcoin-qr { display: flex; flex-direction: column; align-items: center; gap: 6px; margin: 2px 0 0; }
.bitcoin-qr figcaption { font-size: 11.5px; color: var(--faint); text-align: center; }
.donate-thanks { display: flex; align-items: flex-start; gap: 11px; }
.donate-thanks > svg { color: var(--amber); flex: none; margin-top: 2px; }
.donate-thanks strong { font-size: 14px; }
.donate-thanks p { color: var(--muted); font-size: 12.5px; line-height: 1.6; margin-top: 3px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.muted { color: var(--faint); }
.small { font-size: 11px; }
.banner { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-radius: 10px; font-size: 11.5px; }
.banner-amber { border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.08); color: var(--text-soft); }
@media (max-width: 1050px) {
  .project-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .donation-options { grid-template-columns: 1fr; }
}
@media (max-width: 820px) {
  .donate-hero { grid-template-columns: 1fr; padding-top: 20px; }
  .donate-mug { min-height: 170px; padding: 16px; }
  .beer-mug { font-size: 54px; }
  .why-grid { grid-template-columns: 1fr; }
}
@media (max-width: 560px) {
  .project-grid { grid-template-columns: 1fr; }
  .invoice-panel { grid-template-columns: 1fr; }
  /* Keep both QR codes equal on narrow phones even inside the nested invoice panel. */
  .donation-qr { width: min(280px, 100%, calc(100vw - 100px)); }
  .panel { padding: 14px; border-radius: 15px; }
  .donate-hero h1 { font-size: 29px; }
}
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
  .project-card { transition: none; }
  .project-card:hover { transform: none; }
}
</style>
