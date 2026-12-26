#!/usr/bin/env node
/**
 * Minimal in-memory Nostr relay for local development and automated tests.
 *
 * Implements the subset of NIP-01 used by Nostr WebRTC:
 *   - EVENT / REQ / CLOSE, EOSE, OK
 *   - replaceable (kinds 0, 3, 10000-19999) and addressable (30000-39999) events
 *   - ephemeral events (20000-29999): forwarded, never stored
 *   - NIP-09 deletions (kind 5, author-checked e/a tags)
 *   - NIP-40 expiration (not stored once expired; periodically pruned)
 *   - filters: ids, authors, kinds, since, until, limit, #<tag>
 *
 * Dev-only HTTP endpoints on the same port:
 *   GET  /stats    counts and connection info
 *   GET  /events   stored events (?kind=30069&t=nostr-webrtc&author=<hex>)
 *   POST /reset    wipe all stored events
 *   POST /control  test-only switches (e.g. { rejectPublishes: true }) to exercise rollback paths
 */
import http from 'node:http'
import { WebSocketServer } from 'ws'
import { verifyEvent } from 'nostr-tools'

const PORT = Number(process.env.PORT || 7777)
const HOST = process.env.HOST || '127.0.0.1'

/** @type {Map<string, any>} */
const events = new Map()
/** @type {Map<string, string>} replaceable/addressable key -> event id */
const replaceIndex = new Map()
/** @type {Map<string, number>} deleted event ids -> deletion created_at */
let deletedIds = new Map()
/** @type {Map<string, number>} deleted addresses -> deletion created_at */
let deletedAddresses = new Map()
/** Test-only switch: reject incoming EVENT publishes to exercise client failure/rollback paths. */
let rejectPublishes = false
/** @type {Map<import('ws').WebSocket, Map<string, any[]>>} */
const clients = new Map()

const nowSec = () => Math.floor(Date.now() / 1000)

function firstTag(ev, name) {
  for (const tag of ev.tags || []) if (tag[0] === name) return tag[1]
  return undefined
}

function expirationOf(ev) {
  const raw = firstTag(ev, 'expiration')
  if (raw && /^\d+$/.test(raw)) return Number(raw)
  return null
}

function isExpired(ev) {
  const exp = expirationOf(ev)
  return exp !== null && exp <= nowSec()
}

function isEphemeral(kind) {
  return kind >= 20000 && kind < 30000
}

function replaceKey(ev) {
  if (ev.kind === 0 || ev.kind === 3 || (ev.kind >= 10000 && ev.kind < 20000)) {
    return `${ev.kind}:${ev.pubkey}`
  }
  if (ev.kind >= 30000 && ev.kind < 40000) {
    return `${ev.kind}:${ev.pubkey}:${firstTag(ev, 'd') ?? ''}`
  }
  return null
}

function addressOf(ev) {
  if (ev.kind >= 30000 && ev.kind < 40000) return `${ev.kind}:${ev.pubkey}:${firstTag(ev, 'd') ?? ''}`
  return null
}

function isNewer(a, b) {
  if (a.created_at !== b.created_at) return a.created_at > b.created_at
  return a.id < b.id
}

function matchFilter(filter, ev) {
  if (Array.isArray(filter.ids) && !filter.ids.includes(ev.id)) return false
  if (Array.isArray(filter.authors) && !filter.authors.includes(ev.pubkey)) return false
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(ev.kind)) return false
  if (typeof filter.since === 'number' && ev.created_at < filter.since) return false
  if (typeof filter.until === 'number' && ev.created_at > filter.until) return false
  for (const key of Object.keys(filter)) {
    if (!key.startsWith('#') || key.length < 2) continue
    const tagName = key.slice(1)
    const wanted = filter[key]
    if (!Array.isArray(wanted) || wanted.length === 0) continue
    const has = (ev.tags || []).some((tag) => tag[0] === tagName && wanted.includes(tag[1]))
    if (!has) return false
  }
  return true
}

function matchFilters(filters, ev) {
  return filters.some((f) => matchFilter(f, ev))
}

function queryEvents(filters) {
  const out = new Map()
  for (const filter of filters) {
    let list = [...events.values()].filter((ev) => matchFilter(filter, ev))
    list.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    if (typeof filter.limit === 'number' && filter.limit >= 0) list = list.slice(0, filter.limit)
    for (const ev of list) out.set(ev.id, ev)
  }
  return [...out.values()].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
}

function removeStored(id) {
  const ev = events.get(id)
  if (!ev) return
  events.delete(id)
  const key = replaceKey(ev)
  if (key && replaceIndex.get(key) === id) replaceIndex.delete(key)
}

function broadcast(ev) {
  for (const [ws, subs] of clients) {
    if (ws.readyState !== 1) continue
    for (const [subId, filters] of subs) {
      if (matchFilters(filters, ev)) {
        ws.send(JSON.stringify(['EVENT', subId, ev]))
      }
    }
  }
}

function send(ws, message) {
  if (ws.readyState === 1) ws.send(JSON.stringify(message))
}

/** Store/broadcast an event. Returns { ok, message }. */
function ingest(ev) {
  if (!ev || typeof ev !== 'object') return { ok: false, message: 'invalid: not an object' }
  if (typeof ev.id !== 'string' || typeof ev.pubkey !== 'string' || typeof ev.kind !== 'number') {
    return { ok: false, message: 'invalid: malformed event' }
  }
  let valid = false
  try {
    valid = verifyEvent(ev)
  } catch {
    valid = false
  }
  if (!valid) return { ok: false, message: 'invalid: bad signature or id' }
  if (rejectPublishes) return { ok: false, message: 'error: test relay rejecting publishes' }
  if (isExpired(ev)) return { ok: true, message: 'duplicate: expired event ignored' }
  if (deletedIds.has(ev.id) && (deletedIds.get(ev.id) ?? 0) >= ev.created_at) {
    return { ok: true, message: 'duplicate: deleted event ignored' }
  }

  // Ephemeral: forward to live subscribers only.
  if (isEphemeral(ev.kind)) {
    broadcast(ev)
    return { ok: true, message: '' }
  }

  if (events.has(ev.id)) return { ok: true, message: 'duplicate: already have this event' }

  const addr = addressOf(ev)
  if (addr) {
    const deletedAt = deletedAddresses.get(addr)
    if (deletedAt !== undefined && ev.created_at <= deletedAt) {
      return { ok: false, message: 'blocked: address was deleted by its author' }
    }
  }

  // Replaceable / addressable handling.
  const key = replaceKey(ev)
  if (key) {
    const prevId = replaceIndex.get(key)
    const prev = prevId ? events.get(prevId) : undefined
    if (prev && !isNewer(ev, prev)) {
      return { ok: true, message: 'duplicate: have a newer replaceable event' }
    }
    if (prev) removeStored(prev.id)
  }

  events.set(ev.id, ev)
  if (key) replaceIndex.set(key, ev.id)

  // NIP-09 deletion request.
  if (ev.kind === 5) {
    for (const tag of ev.tags || []) {
      if (tag[0] === 'e' && tag[1]) {
        const prevDeleted = deletedIds.get(tag[1])
        if (prevDeleted === undefined || ev.created_at > prevDeleted) deletedIds.set(tag[1], ev.created_at)
        const target = events.get(tag[1])
        if (target && target.pubkey === ev.pubkey && target.id !== ev.id) removeStored(target.id)
      } else if (tag[0] === 'a' && tag[1]) {
        const parts = tag[1].split(':')
        const targetKind = Number(parts[0])
        const targetPubkey = parts[1]
        if (targetPubkey !== ev.pubkey) continue
        const prevDeleted = deletedAddresses.get(tag[1])
        if (prevDeleted === undefined || ev.created_at > prevDeleted) deletedAddresses.set(tag[1], ev.created_at)
        if (targetKind >= 30000 && targetKind < 40000) {
          const prevId = replaceIndex.get(tag[1])
          const target = prevId ? events.get(prevId) : undefined
          if (target && target.pubkey === ev.pubkey && target.created_at <= ev.created_at) removeStored(target.id)
        }
      }
    }
  }

  broadcast(ev)
  return { ok: true, message: '' }
}

function handleClientMessage(ws, raw) {
  let data
  try {
    data = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'))
  } catch {
    send(ws, ['NOTICE', 'error: invalid JSON'])
    return
  }
  if (!Array.isArray(data) || data.length === 0) return
  const [type, ...rest] = data
  if (type === 'EVENT') {
    const ev = rest[0]
    const result = ingest(ev)
    if (ev && typeof ev.id === 'string') send(ws, ['OK', ev.id, result.ok, result.message])
  } else if (type === 'REQ') {
    const [subId, ...filters] = rest
    if (typeof subId !== 'string' || !filters.length) {
      send(ws, ['CLOSE', String(subId)])
      return
    }
    const validFilters = filters.filter((f) => f && typeof f === 'object')
    let subs = clients.get(ws)
    if (!subs) {
      subs = new Map()
      clients.set(ws, subs)
    }
    subs.set(subId, validFilters)
    for (const ev of queryEvents(validFilters)) send(ws, ['EVENT', subId, ev])
    send(ws, ['EOSE', subId])
  } else if (type === 'CLOSE') {
    const subs = clients.get(ws)
    if (subs) subs.delete(String(rest[0]))
  } else if (type === 'PING') {
    send(ws, ['PONG'])
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 1_000_000) req.destroy()
    })
    req.on('end', () => resolve(body))
    req.on('error', () => resolve(''))
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const json = (status, value) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
    res.end(JSON.stringify(value, null, 2))
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    })
    res.end()
    return
  }
  if (url.pathname === '/stats') {
    const byKind = {}
    for (const ev of events.values()) byKind[ev.kind] = (byKind[ev.kind] || 0) + 1
    return json(200, {
      events: events.size,
      byKind,
      connections: clients.size,
      subscriptions: [...clients.values()].reduce((n, subs) => n + subs.size, 0),
    })
  }
  if (url.pathname === '/events') {
    const kindParam = url.searchParams.get('kind')
    const tParam = url.searchParams.get('t')
    const author = url.searchParams.get('author')
    let list = [...events.values()]
    if (kindParam) list = list.filter((ev) => ev.kind === Number(kindParam))
    if (author) list = list.filter((ev) => ev.pubkey === author)
    if (tParam) list = list.filter((ev) => (ev.tags || []).some((tag) => tag[0] === 't' && tag[1] === tParam))
    list.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    return json(200, list)
  }
  if (url.pathname === '/reset' && req.method === 'POST') {
    await readBody(req)
    events.clear()
    replaceIndex.clear()
    deletedIds = new Map()
    deletedAddresses = new Map()
    rejectPublishes = false
    return json(200, { ok: true })
  }
  if (url.pathname === '/control' && req.method === 'POST') {
    const body = await readBody(req)
    try {
      const parsed = JSON.parse(body || '{}')
      if (typeof parsed.rejectPublishes === 'boolean') rejectPublishes = parsed.rejectPublishes
    } catch {
      return json(400, { ok: false, error: 'invalid JSON' })
    }
    return json(200, { ok: true, rejectPublishes })
  }
  if (url.pathname === '/') {
    return json(200, { name: 'nostr-webrtc-dev-relay', events: events.size, connections: clients.size })
  }
  json(404, { error: 'not found' })
})

const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 })

wss.on('connection', (ws) => {
  clients.set(ws, new Map())
  ws.on('message', (raw) => {
    try {
      handleClientMessage(ws, raw)
    } catch (err) {
      console.error('[relay] message error', err)
      send(ws, ['NOTICE', `error: ${err?.message || err}`])
    }
  })
  ws.on('close', () => clients.delete(ws))
  ws.on('error', () => clients.delete(ws))
})

setInterval(() => {
  for (const ev of [...events.values()]) {
    if (isExpired(ev)) removeStored(ev.id)
  }
}, 2000).unref?.()

server.listen(PORT, HOST, () => {
  console.log(`[dev-relay] listening on ws://${HOST}:${PORT} (HTTP stats at http://${HOST}:${PORT}/stats)`)
})

function shutdown() {
  try {
    wss.close()
    server.close()
  } finally {
    process.exit(0)
  }
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
