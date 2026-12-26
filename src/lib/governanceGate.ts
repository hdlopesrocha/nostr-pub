/**
 * Local revocation propagation hook for other moderation services.
 *
 * The anonymous governance state lists revoked npub lookup hashes and their
 * removal timestamps without revealing any npub. Active moderators decrypt that
 * state and publish the hashes into this module so every privileged service
 * running in the same client rejects operations signed at/after revocation.
 */
import { lookupIdForPubkey } from './anonymousGovernanceProtocol'

const revokedAtByLookupId = new Map<string, number>()
let initialized = false

export function updateGovernanceRevocations(
  revokedLookupIds: string[],
  revokedAt: Record<string, number> = {},
): void {
  initialized = true
  revokedAtByLookupId.clear()
  for (const lookupId of revokedLookupIds) {
    revokedAtByLookupId.set(lookupId, Number.isFinite(revokedAt[lookupId]) ? revokedAt[lookupId] : 0)
  }
}

export function clearGovernanceRevocations(): void {
  initialized = false
  revokedAtByLookupId.clear()
}

export function isGovernanceInitialized(): boolean {
  return initialized
}

export function isGovernanceRevokedAt(pubkey: string, at = Date.now()): boolean {
  if (!initialized) return false
  const lookupId = lookupIdForPubkey(pubkey.toLowerCase())
  if (!revokedAtByLookupId.has(lookupId)) return false
  const revokedAt = revokedAtByLookupId.get(lookupId) ?? 0
  return at >= revokedAt
}

export function revokedLookupIdsSnapshot(): string[] {
  return [...revokedAtByLookupId.keys()]
}
