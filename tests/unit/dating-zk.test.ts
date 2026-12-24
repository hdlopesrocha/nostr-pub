import { describe, expect, it } from 'vitest'
import { bytesToHex } from '@noble/hashes/utils.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  ageYearsAt,
  createAgeCredential,
  cutoffDaysForIssuedAt,
  isAtLeast18,
  parseBirthDate,
  proveAgeOver18,
  validateAgeEvidence,
  verifyAgeCredential,
  verifyAgeProof,
} from '../../src/lib/datingZk'

function mkPubkey(): string {
  return getPublicKey(generateSecretKey())
}

describe('Dating age ZK range proof and age credential', () => {
  it('proves 18+ without revealing birth date and rejects underage/invalid dates', () => {
    const subject = mkPubkey()
    const now = Date.UTC(2026, 11, 24, 12, 0, 0)
    expect(parseBirthDate('2000-05-14')).toMatchObject({ iso: '2000-05-14' })
    expect(() => parseBirthDate('2001-02-30')).toThrow('valid date')
    expect(isAtLeast18('2008-12-24', now)).toBe(true)
    expect(isAtLeast18('2008-12-25', now)).toBe(false)
    expect(ageYearsAt('2008-12-24', now)).toBe(18)
    expect(cutoffDaysForIssuedAt(now)).toBe(parseBirthDate('2008-12-24').birthDays)

    expect(() => proveAgeOver18({ birthDate: '2008-12-25', subjectPubkey: subject, issuedAt: now })).toThrow('at least 18')
    const proof = proveAgeOver18({ birthDate: '1990-04-02', subjectPubkey: subject, issuedAt: now })
    expect(proof.commitment).toMatch(/^0[23][0-9a-f]{64}$/)
    expect(proof.bitCommitments).toHaveLength(16)
    expect(JSON.stringify(proof)).not.toContain('1990-04-02')
    expect(verifyAgeProof(proof, { expectedPubkey: subject, now })).toBe(true)
    expect(verifyAgeProof(proof, { expectedPubkey: mkPubkey(), now })).toBe(false)
    // Tampering a bit commitment / proof / cutoff invalidates verification.
    const tampered = { ...proof, bitCommitments: [...proof.bitCommitments] }
    tampered.bitCommitments[0] = proof.bitCommitments[1]
    expect(verifyAgeProof(tampered, { expectedPubkey: subject, now })).toBe(false)
    expect(verifyAgeProof({ ...proof, cutoffDays: proof.cutoffDays + 1 }, { expectedPubkey: subject, now })).toBe(false)
    expect(verifyAgeProof(proof, { expectedPubkey: subject, now: now - 40 * 365 * 86_400_000 })).toBe(false)
    expect(verifyAgeProof({ ...proof, issuedAt: now + 10 * 86_400_000 }, { expectedPubkey: subject, now })).toBe(false)
  })

  it('binds trusted issuer age credentials and rejects forged/expired/wrong-subject credentials', () => {
    const subject = mkPubkey()
    const issuer = generateSecretKey()
    const issuerHex = bytesToHex(issuer)
    const issuerPub = bytesToHex(secp256k1.getPublicKey(issuer, true))
    const now = Date.UTC(2026, 11, 24, 12, 0, 0)
    const proof = proveAgeOver18({ birthDate: '1991-06-15', subjectPubkey: subject, issuedAt: now })
    const credential = createAgeCredential({
      issuerSecretKeyHex: issuerHex,
      subjectPubkey: subject,
      proof,
      issuedAt: now,
      expiresAt: now + 86_400_000,
      now,
    })
    expect(credential.issuerPubkey).toBe(issuerPub)
    expect(verifyAgeCredential(credential, proof, { trustedIssuers: [issuerPub], now })).toBe(true)
    expect(validateAgeEvidence(proof, credential, { subjectPubkey: subject, trustedIssuers: [issuerPub], now })).toEqual({
      valid: true,
      error: '',
    })
    // Trusted issuer required when configured.
    expect(validateAgeEvidence(proof, undefined, { subjectPubkey: subject, trustedIssuers: [issuerPub], now }).valid).toBe(false)
    // Untrusted issuer rejected.
    const otherIssuer = generateSecretKey()
    const forged = createAgeCredential({
      issuerSecretKeyHex: bytesToHex(otherIssuer),
      subjectPubkey: subject,
      proof,
      issuedAt: now,
      expiresAt: now + 86_400_000,
      now,
    })
    expect(verifyAgeCredential(forged, proof, { trustedIssuers: [issuerPub], now })).toBe(false)
    expect(verifyAgeCredential({ ...credential, subjectPubkey: mkPubkey() }, proof, { trustedIssuers: [issuerPub], now })).toBe(false)
    expect(verifyAgeCredential(credential, proof, { trustedIssuers: [issuerPub], now: now + 2 * 86_400_000 })).toBe(false)
    expect(verifyAgeCredential({ ...credential, cutoffDays: credential.cutoffDays + 1 }, proof, { trustedIssuers: [issuerPub], now })).toBe(false)
    expect(verifyAgeCredential({ ...credential, signature: '00'.repeat(64) }, proof, { trustedIssuers: [issuerPub], now })).toBe(false)
    expect(validateAgeEvidence(proof, undefined, { subjectPubkey: subject, now })).toEqual({ valid: true, error: '' })
  })
})
