/**
 * Android APK update availability.
 *
 * The web app shows the Android APK download buttons normally. Inside the
 * Android WebView shell (where the latest web app is already bundled), those
 * buttons stay hidden unless the newest GitHub Release is newer than the
 * installed Android app version. The download then points at that newer
 * release asset instead of the version-pinned URL baked into the old APK.
 */
import { computed, reactive } from 'vue'
import { APP_VERSION } from './version'
import {
  ANDROID_APK_URL,
  ANDROID_APP_VERSION,
  GITHUB_REPO_URL,
  androidApkFileNameForVersion,
} from './appLinks'

export const ANDROID_LATEST_RELEASE_API =
  'https://api.github.com/repos/hdlopesrocha/nostr-pub/releases/latest'

function parseAppVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(value.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function isNewerAndroidVersion(latest: string, current: string): boolean {
  const a = parseAppVersion(latest)
  const b = parseAppVersion(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}

export function androidApkUrlForVersion(version: string): string {
  const clean = version.trim().replace(/^v/i, '')
  return `${GITHUB_REPO_URL}/releases/download/v${clean}/${androidApkFileNameForVersion(clean)}`
}

function detectAndroidApp(): boolean {
  if (typeof window === 'undefined') return false
  if (window.NostrHallAndroid) return true
  return typeof navigator !== 'undefined' && /NostrHallAndroid/i.test(navigator.userAgent)
}

function installedAndroidVersion(): string {
  if (typeof window === 'undefined') return APP_VERSION
  try {
    const raw = window.NostrHallAndroid?.getDeviceInfo?.()
    if (typeof raw === 'string' && raw.trim()) {
      const info = JSON.parse(raw) as { appVersion?: unknown }
      if (typeof info.appVersion === 'string' && info.appVersion.trim()) return info.appVersion.trim()
    }
  } catch {
    /* fall back to the bundled web app version */
  }
  return APP_VERSION
}

interface AndroidApkState {
  isAndroidApp: boolean
  currentVersion: string
  latestVersion: string
  hasNewerVersion: boolean
  checked: boolean
}

const state = reactive<AndroidApkState>({
  isAndroidApp: detectAndroidApp(),
  currentVersion: installedAndroidVersion(),
  latestVersion: '',
  hasNewerVersion: false,
  checked: false,
})

let checkPromise: Promise<void> | null = null

/** True in a normal browser, or in the Android app only when a newer release exists. */
export const showAndroidApkDownload = computed(() => !state.isAndroidApp || state.hasNewerVersion)

/** APK link to show: the current release URL in a browser, newest release asset in Android. */
export const androidApkDownloadUrl = computed(() => {
  if (!state.isAndroidApp) return ANDROID_APK_URL
  if (!state.hasNewerVersion || !state.latestVersion) return ''
  return androidApkUrlForVersion(state.latestVersion)
})

/** Version label matching the download button URL. */
export const androidApkDownloadVersion = computed(() => {
  if (!state.isAndroidApp) return ANDROID_APP_VERSION
  return state.latestVersion || state.currentVersion
})

export function checkAndroidApkAvailability(): Promise<void> {
  if (!state.isAndroidApp) {
    state.checked = true
    return Promise.resolve()
  }
  if (checkPromise) return checkPromise
  checkPromise = (async () => {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      try {
        const response = await fetch(ANDROID_LATEST_RELEASE_API, {
          headers: { Accept: 'application/vnd.github+json' },
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) return
        const data = (await response.json()) as { tag_name?: unknown }
        const tag = typeof data?.tag_name === 'string' ? data.tag_name.trim() : ''
        const latest = tag.replace(/^v/i, '')
        if (!parseAppVersion(latest)) return
        state.latestVersion = latest
        state.hasNewerVersion = isNewerAndroidVersion(latest, state.currentVersion)
      } finally {
        clearTimeout(timer)
      }
    } catch {
      state.hasNewerVersion = false
    } finally {
      state.checked = true
    }
  })()
  return checkPromise
}

export function initAndroidApkUpdate(): void {
  void checkAndroidApkAvailability()
}
