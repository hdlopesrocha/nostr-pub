import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'
import {
  ANDROID_APK_FILE_NAME,
  ANDROID_APK_RELEASE_TAG,
  ANDROID_APK_URL,
  ANDROID_APP_VERSION,
  DEFAULT_ANDROID_APK_URL,
  GITHUB_RELEASES_URL,
  androidApkFileNameForVersion,
} from '../../src/lib/appLinks'

describe('Android APK release links', () => {
  it('points APK downloads at the version-pinned GitHub Release asset', () => {
    expect(ANDROID_APP_VERSION).toBe(pkg.version)
    expect(ANDROID_APK_RELEASE_TAG).toBe(`v${pkg.version}`)
    expect(ANDROID_APK_FILE_NAME).toBe(`NostrHall-v${pkg.version}.apk`)
    expect(androidApkFileNameForVersion('v2.3.4')).toBe('NostrHall-v2.3.4.apk')
    expect(DEFAULT_ANDROID_APK_URL).toBe(
      `https://github.com/hdlopesrocha/nostr-pub/releases/download/v${pkg.version}/NostrHall-v${pkg.version}.apk`,
    )
    expect(ANDROID_APK_URL).toBe(DEFAULT_ANDROID_APK_URL)
    expect(ANDROID_APK_URL.startsWith(`${GITHUB_RELEASES_URL}/download/`)).toBe(true)
    expect(ANDROID_APK_URL).not.toContain('hdlopesrocha.github.io')
  })
})
