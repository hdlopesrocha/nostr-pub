/**
 * Public links for the companion Android app.
 *
 * The signed release APK is published alongside the GitHub Pages site (copied
 * from public/ during the Vite build), so the same relative path works from
 * the hosted site, local dev and any self-hosted deployment under the Vite
 * base path. Override with VITE_ANDROID_APK_URL when hosting the APK elsewhere.
 */
import { APP_VERSION } from './version'

const basePath = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '/')

export const ANDROID_APK_URL: string =
  (import.meta.env.VITE_ANDROID_APK_URL as string | undefined)?.trim() || `${basePath}NostrHall-android.apk`

export const ANDROID_APP_VERSION = APP_VERSION
export const ANDROID_APK_SIZE = '~0.5 MB'
export const ANDROID_MIN_SDK = 'Android 8.0+'
