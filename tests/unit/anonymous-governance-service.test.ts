import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent, type EventTemplate, type Filter } from 'nostr-tools'
import { AnonymousGovernanceService } from '../../src/lib/anonymousGovernanceService'
import { platformModerationService } from '../../src/lib/platformModerationService'
import type { NostrService, SubscribeHandlers } from '../../src/lib/nostr'
import { bytesToHex, hexToBytes } from '../../src/lib/crypto'
import { GOV_ENVELOPE_KIND, lookupIdForPubkey } from '../../src/lib/anonymousGovernanceProtocol'
import { clearGovernanceRevocations, isGovernanceRevokedAt } from '../../src/lib/governanceGate'

afterAll(async () => {
  clearGovernanceRevocations()
  try {
    const curve = (globalThis as unknown as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128
    if (curve?.terminate) await curve.terminate()
  } catch {
    /* ignore snarkjs worker cleanup */
  }
})

function matches(filters: Filter[], event: NostrEvent): boolean {
  for (const f of filters) {
    if (f.kinds && !f.kinds.includes(event.kind)) continue
    let ok = true
    const tagFilters = Object.entries(f).filter(([key]) => key.startsWith('#'))
    for (const [key, values] of tagFilters) {
      const name = key.slice(1)
      const wanted = Array.isArray(values) ? (values as string[]) : []
      if (!event.tags.some((t) => t[0] === name && wanted.includes(t[1]))) {
        ok = false
        break
      }
    }
    if (ok) return true
  }
  return false
}

class MockRelayHub {
  events: NostrEvent[] = []
  subscribers = new Set<{ filters: Filter[]; handlers: SubscribeHandlers }>()

  async publish(event: NostrEvent): Promise<void> {
    if (this.events.some((e) => e.id === event.id)) return
    this.events.push(event)
    for (const sub of [...this.subscribers]) {
      if (matches(sub.filters, event)) sub.handlers.onevent(event)
    }
  }

  subscribe(filters: Filter[], handlers: SubscribeHandlers): () => void {
    const sub = { filters, handlers }
    this.subscribers.add(sub)
    queueMicrotask(() => {
      if (!this.subscribers.has(sub)) return
      for (const event of this.events) {
        if (matches(filters, event)) handlers.onevent(event)
      }
      handlers.oneose?.()
    })
    return () => {
      this.subscribers.delete(sub)
    }
  }
}

interface MockClient {
  nostr: NostrService
  service: AnonymousGovernanceService
  sk: Uint8Array
  pk: string
}

function makeClient(hub: MockRelayHub, sk: Uint8Array = generateSecretKey()): MockClient {
  const pk = getPublicKey(sk)
  const nostr = {
    pubkey: ref(pk),
    hashtag: ref('gov-test'),
    relays: ref(['wss://mock-relay']),
    getSecretKeyHex: () => bytesToHex(sk),
    sign: (template: EventTemplate) => finalizeEvent(template, sk) as NostrEvent,
    publishSigned: async (event: NostrEvent) => {
      await hub.publish(event)
      return { ok: 1, total: 1 }
    },
    subscribe: (filters: Filter[], handlers: SubscribeHandlers) => hub.subscribe(filters, handlers),
    log: () => {},
  } as unknown as NostrService
  const service = new AnonymousGovernanceService(nostr)
  service.start()
  return { nostr, service, sk, pk }
}

async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('Timed out waiting for condition')
}

describe('anonymous governance service over real signed Nostr envelopes', () => {
  beforeEach(() => {
    platformModerationService.configureGovernanceRoots([])
  })

  it('runs private open bootstrap, majority admission, rejection, automatic removal and immediate revocation', async () => {
    const hub = new MockRelayHub()
    const a = makeClient(hub)
    const b = makeClient(hub)
    const c = makeClient(hub)
    const d = makeClient(hub)
    try {
      await waitFor(() => a.service.ready.value && b.service.ready.value && c.service.ready.value && d.service.ready.value)
      // Open rootless bootstrap is explicit and self-only.
      await a.service.bootstrapFirstModerator()
      expect(a.service.isModerator.value).toBe(true)
      expect(b.service.isModerator.value).toBe(false)
      await expect(b.service.bootstrapFirstModerator()).rejects.toThrow(/Bootstrap is closed|requires/)

      // N=1: the sole moderator admits B (threshold 1). B's activation token proves nsec control.
      const bToken = b.service.createActivationToken()
      await a.service.proposeAdmission(b.pk, bToken)
      await waitFor(() => a.service.state.value?.epoch === 2 && a.service.state.value?.members.length === 2)
      await waitFor(() => b.service.isModerator.value)
      expect(b.service.state.value?.epoch).toBe(2)
      expect(b.service.outcomes()).toEqual([])
      expect(a.service.outcomes().some((o) => o.action === 'admit' && o.outcome === 'approved')).toBe(true)

      // N=2: admitting C requires both active moderators.
      const cToken = c.service.createActivationToken()
      const cDecision = await a.service.proposeAdmission(c.pk, cToken)
      await waitFor(() => a.service.pendingDecisionSummaries().length === 1)
      expect(a.service.pendingDecision(cDecision.decisionId)?.requiredApprovals).toBe(2)
      expect(a.service.pendingDecision(cDecision.decisionId)?.approvalCount).toBe(1)
      await b.service.approveDecision(cDecision.decisionId)
      await waitFor(() => a.service.state.value?.epoch === 3 && a.service.state.value?.members.length === 3)
      await waitFor(() => c.service.isModerator.value)
      expect(c.service.outcomes()).toEqual([])
      expect(c.service.pendingDecisionSummaries()).toEqual([])

      // N=3 admission rejected by 2 reject votes; candidate never admitted.
      const dToken = d.service.createActivationToken()
      const dDecision = await a.service.proposeAdmission(d.pk, dToken)
      await waitFor(() => a.service.pendingDecisionSummaries().some((x) => x.decisionId === dDecision.decisionId))
      await b.service.rejectDecision(dDecision.decisionId)
      await waitFor(() => c.service.pendingDecision(dDecision.decisionId)?.rejectionCount === 1)
      await c.service.rejectDecision(dDecision.decisionId)
      await waitFor(() => !!a.service.state.value?.pending && Object.keys(a.service.state.value.pending).length === 0)
      expect(a.service.state.value?.members.length).toBe(3)
      expect(d.service.isModerator.value).toBe(false)
      await waitFor(() => a.service.outcomes().some((o) => o.decisionId === dDecision.decisionId && o.outcome === 'rejected'))

      // N=3 removal of C: eligible N=2 (C excluded), requires 2 approvals.
      const removal = await a.service.proposeRemoval(c.pk)
      await waitFor(() => b.service.pendingDecision(removal.decisionId)?.requiredApprovals === 2)
      await b.service.approveDecision(removal.decisionId)
      await waitFor(() => a.service.state.value?.epoch === 4 && a.service.state.value?.members.length === 2)
      await waitFor(() => !c.service.isModerator.value)
      await waitFor(() => !!c.service.state.value?.revokedLookupIds.includes(lookupIdForPubkey(c.pk)))
      expect(isGovernanceRevokedAt(c.pk)).toBe(true)
      expect(isGovernanceRevokedAt(a.pk)).toBe(false)
      expect(isGovernanceRevokedAt(b.pk)).toBe(false)
      // Revoked moderator immediately loses ability to propose/vote or decrypt future epochs.
      await expect(c.service.proposeRemoval(a.pk)).rejects.toThrow(/Only active anonymous moderators|revoked/)
      expect(c.service.pendingDecisionSummaries()).toEqual([])
      expect(c.service.outcomes()).toEqual([])
      // C cannot approve an open decision either.
      const extraToken = makeClient(hub)
      try {
        const extraAct = extraToken.service.createActivationToken()
        const open = await a.service.proposeAdmission(extraToken.pk, extraAct)
        await waitFor(() => a.service.pendingDecision(open.decisionId) !== null)
        await expect(c.service.approveDecision(open.decisionId)).rejects.toThrow(/Only active anonymous moderators|revoked/)
      } finally {
        extraToken.service.stop()
      }

      // Public relay events never expose npubs, targets, choices, proofs or raw grants.
      const govEvents = hub.events.filter((e) => e.kind === GOV_ENVELOPE_KIND)
      expect(govEvents.length).toBeGreaterThanOrEqual(4)
      const allUserPks = [a.pk, b.pk, c.pk, d.pk]
      for (const event of govEvents.slice(1)) {
        // Skip the public open-bootstrap activation marker; all later events are opaque.
        const content = event.content
        for (const pk of allUserPks) expect(content).not.toContain(pk)
        expect(content).not.toContain('"approve"')
        expect(content).not.toContain('"reject"')
        expect(content).not.toContain('"admit"')
        expect(content).not.toContain('"remove"')
        expect(content).not.toContain('"nullifier"')
        expect(content).not.toContain('"points"')
        // Ephemeral signer is not a governance participant identity.
        expect(allUserPks).not.toContain(event.pubkey)
        expect(event.tags.some((t) => t[0] === 'p' || t[0] === 'e' || t[0] === 'd')).toBe(false)
      }
      const signers = new Set(govEvents.slice(1).map((e) => e.pubkey))
      expect(signers.size).toBeGreaterThanOrEqual(2)
      // Roster introspection is refused even for active moderators.
      expect(() => a.service.roster()).toThrow(/private|not exposed/i)
      // Non-moderator public status leaks no roster/pending decisions.
      await waitFor(() => d.service.ready.value)
      const publicStatus = d.service.status()
      expect(publicStatus.isModerator).toBe(false)
      expect(publicStatus.pendingDecisions).toBeUndefined()
      expect(publicStatus.activeModeratorCount).toBeUndefined()
      expect(publicStatus.recentOutcomes).toBeUndefined()
    } finally {
      for (const client of [a, b, c, d]) client.service.stop()
    }
  }, 120_000)

  it('root-mediated bootstrap keeps the initial moderator hidden from public envelopes', async () => {
    const hub = new MockRelayHub()
    const rootSk = generateSecretKey()
    const rootPk = getPublicKey(rootSk)
    platformModerationService.configureGovernanceRoots([rootPk])
    const root = makeClient(hub, rootSk)
    const mod = makeClient(hub)
    const outsider = makeClient(hub)
    try {
      await waitFor(() => root.service.ready.value && mod.service.ready.value && outsider.service.ready.value)
      const token = mod.service.createActivationToken()
      // Non-root cannot bootstrap.
      await expect(mod.service.bootstrapFirstModerator()).rejects.toThrow(/governance root|activation/)
      await root.service.bootstrapFirstModerator(mod.pk, token)
      await waitFor(() => mod.service.isModerator.value)
      expect(root.service.isModerator.value).toBe(false)
      expect(outsider.service.isModerator.value).toBe(false)
      const genesisEvent = hub.events.find((e) => e.kind === GOV_ENVELOPE_KIND)!
      expect(genesisEvent.pubkey).toBe(rootPk)
      expect(genesisEvent.content).not.toContain(mod.pk)
      expect(genesisEvent.content).not.toContain(token.commitment)
      expect(genesisEvent.content).not.toContain(token.encPubKey)
      expect(genesisEvent.content).not.toContain('genesisActivation')
      // Second root bootstrap is closed.
      await expect(root.service.bootstrapFirstModerator(mod.pk, token)).rejects.toThrow(/Bootstrap is closed/)
    } finally {
      for (const client of [root, mod, outsider]) client.service.stop()
    }
  }, 120_000)
})
