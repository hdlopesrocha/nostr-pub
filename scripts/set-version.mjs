#!/usr/bin/env node
/**
 * Version single source of truth updater.
 * Usage: node scripts/set-version.mjs [--show | major | minor | patch | X.Y.Z]
 * Updates package.json and the root entry of package-lock.json. The Vite build,
 * JS API, Android versionName/versionCode and release protocol all derive from it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = path.join(root, 'package.json')
const lockPath = path.join(root, 'package-lock.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const current = String(pkg.version || '0.0.0')
const arg = (process.argv[2] || '--show').trim().toLowerCase()

function parse(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!m) throw new Error(`Invalid semver version: ${version}`)
  return m.slice(1).map((n) => Number(n))
}

function bump(version, kind) {
  const [major, minor, patch] = parse(version)
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  throw new Error(`Unknown bump: ${kind}`)
}

if (arg === '--show' || arg === 'show') {
  console.log(current)
  process.exit(0)
}

let next
if (['major', 'minor', 'patch'].includes(arg)) {
  next = bump(current, arg)
} else {
  const explicit = arg.replace(/^v/, '')
  parse(explicit)
  next = explicit
}
if (next === current) {
  console.error(`Version is already ${current}`)
  process.exit(1)
}

pkg.version = next
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  lock.version = next
  if (lock.packages && lock.packages['']) lock.packages[''].version = next
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)
}

const code = parse(next).reduce((acc, part, i) => acc + part * [10000, 100, 1][i], 0)
console.log(`Updated version ${current} → ${next} (Android versionCode ${code})`)
console.log('Next: npm run typecheck && npm test && npm run build && npm run test:e2e && npm run android:apk')
console.log(`Then commit, run "npm run release:tag", and push main + tag: git push origin main && git push origin v${next}`)
