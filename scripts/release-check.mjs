#!/usr/bin/env node
/**
 * Verifies the release version contract locally or in GitHub Actions.
 * Usage: node scripts/release-check.mjs [vX.Y.Z]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
const version = String(pkg.version || '')
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Invalid package.json version: ${version}`)
  process.exit(1)
}
if (lock.version !== version || (lock.packages?.['']?.version && lock.packages[''].version !== version)) {
  console.error(`package-lock.json version does not match package.json (${version})`)
  process.exit(1)
}
const tagArg = process.argv[2]
if (tagArg) {
  const tagVersion = tagArg.replace(/^v/, '')
  if (tagVersion !== version) {
    console.error(`Tag ${tagArg} does not match package.json version ${version}`)
    process.exit(1)
  }
}
// APKs are distributed only via GitHub Release assets, never GitHub Pages/public.
const forbiddenPublicApk = path.join(root, 'public', 'NostrHall-android.apk')
if (fs.existsSync(forbiddenPublicApk)) {
  console.error('public/NostrHall-android.apk must not exist: APKs are distributed only from GitHub Release assets.')
  process.exit(1)
}
const [major, minor, patch] = version.split('.').map(Number)
console.log(`Nostr Hall v${version} · tag v${version} · Android versionCode ${major * 10000 + minor * 100 + patch}`)
