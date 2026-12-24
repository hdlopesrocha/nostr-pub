#!/usr/bin/env node
/**
 * Creates the annotated release tag v<package.json version> locally (or pushes it
 * with --push). The GitHub Release workflow triggers on pushed vX.Y.Z tags.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = String(pkg.version || '')
const tag = `v${version}`
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`package.json version "${version}" is not MAJOR.MINOR.PATCH`)
  process.exit(1)
}
const git = (args, opts = {}) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: opts.stdio || 'pipe' }).trim()

if (git(['status', '--porcelain'])) {
  console.error('Working tree is not clean. Commit the release changes before tagging.')
  process.exit(1)
}
const existing = execFileSync('git', ['tag', '--list', tag], { cwd: root, encoding: 'utf8' }).trim()
if (existing) {
  console.error(`Tag ${tag} already exists. Releases are immutable — bump the version instead.`)
  process.exit(1)
}
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
if (lock.version !== version || (lock.packages?.['']?.version && lock.packages[''].version !== version)) {
  console.error('package-lock.json version is out of sync. Re-run scripts/set-version.mjs.')
  process.exit(1)
}
const apkPath = path.join(root, 'release', 'NostrHall-android.apk')
if (!fs.existsSync(apkPath)) {
  console.error('release/NostrHall-android.apk is missing. Run npm run android:apk first.')
  process.exit(1)
}
const head = git(['rev-parse', 'HEAD'])
git(['tag', '-a', tag, '-m', `Nostr Pub ${tag}`])
console.log(`Created annotated tag ${tag} at ${head.slice(0, 12)}`)
if (process.argv.includes('--push')) {
  execFileSync('git', ['push', 'origin', tag], { cwd: root, stdio: 'inherit' })
  console.log(`Pushed ${tag} — GitHub Actions will publish the GitHub Release assets and deploy the web app to gh-pages.`)
} else {
  console.log(`Push it with: git push origin ${tag}`)
}
