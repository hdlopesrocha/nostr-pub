import { describe, expect, it } from 'vitest'
import {
  ANDROID_LATEST_RELEASE_API,
  androidApkDownloadUrl,
  androidApkUrlForVersion,
  isNewerAndroidVersion,
  showAndroidApkDownload,
} from '../../src/lib/androidUpdate'
import { ANDROID_APK_URL } from '../../src/lib/appLinks'

describe('Android APK update availability', () => {
  it('compares semantic versions, ignoring leading v and build suffixes', () => {
    expect(isNewerAndroidVersion('1.1.4', '1.1.3')).toBe(true)
    expect(isNewerAndroidVersion('v1.2.0', '1.1.9')).toBe(true)
    expect(isNewerAndroidVersion('2.0.0-debug', '1.9.9')).toBe(true)
    expect(isNewerAndroidVersion('1.1.3', '1.1.3')).toBe(false)
    expect(isNewerAndroidVersion('1.1.2', '1.1.3')).toBe(false)
    expect(isNewerAndroidVersion('not-a-version', '1.1.3')).toBe(false)
  })

  it('builds the newest release APK URL', () => {
    expect(androidApkUrlForVersion('1.2.3')).toBe(
      'https://github.com/hdlopesrocha/nostr-pub/releases/download/v1.2.3/NostrHall-v1.2.3.apk',
    )
    expect(androidApkUrlForVersion('v1.2.3')).toBe(androidApkUrlForVersion('1.2.3'))
    expect(ANDROID_LATEST_RELEASE_API).toBe(
      'https://api.github.com/repos/hdlopesrocha/nostr-pub/releases/latest',
    )
  })

  it('keeps the APK download visible in a normal browser', () => {
    expect(showAndroidApkDownload.value).toBe(true)
    expect(androidApkDownloadUrl.value).toBe(ANDROID_APK_URL)
  })
})
