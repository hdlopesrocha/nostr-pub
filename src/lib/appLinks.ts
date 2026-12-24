/**
 * Public links for the companion Android app.
 *
 * APKs are distributed ONLY as assets of GitHub Releases in the repository,
 * never from GitHub Pages. The default URL is pinned to the app version so
 * the download button always matches the version shown in the UI and each
 * release keeps its immutable APK asset. Override at build time with
 * VITE_ANDROID_APK_URL only if intentionally distributing the APK elsewhere.
 */
import { APP_VERSION } from './version'

export function androidApkFileNameForVersion(version: string): string {
  const clean = version.trim().replace(/^v/i, '')
  return `NostrHall-v${clean}.apk`
}

export const ANDROID_APK_FILE_NAME = androidApkFileNameForVersion(APP_VERSION)
export const ANDROID_APK_RELEASE_TAG = `v${APP_VERSION}`
export const GITHUB_REPO_URL = 'https://github.com/hdlopesrocha/nostr-pub'
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`
export const ANDROID_APK_RELEASE_URL = `${GITHUB_RELEASES_URL}/tag/${ANDROID_APK_RELEASE_TAG}`
export const DEFAULT_ANDROID_APK_URL =
  `${GITHUB_REPO_URL}/releases/download/${ANDROID_APK_RELEASE_TAG}/${ANDROID_APK_FILE_NAME}`

export const ANDROID_APK_URL: string =
  (import.meta.env.VITE_ANDROID_APK_URL as string | undefined)?.trim() || DEFAULT_ANDROID_APK_URL

export const ANDROID_APP_VERSION = APP_VERSION
export const ANDROID_APK_SIZE = '~0.5 MB'
export const ANDROID_MIN_SDK = 'Android 8.0+'
