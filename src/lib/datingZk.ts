/**
 * Privacy-preserving Dating age proofs.
 *
 * Two layers are implemented and must not be conflated:
 *
 * 1. A real zero-knowledge range proof over secp256k1 (Pedersen commitment +
 *    bitwise Chaum-Pedersen OR proofs with Fiat-Shamir, no trusted setup).
 *    Prover witness: birth date (as days since 1900-01-01) and random blindings.
 *    Public statement: subject pubkey, issuedAt, cutoffDays (the date exactly 18
 *    years before issuedAt) and commitment C = (cutoffDays - birthDays) * G + r*H.
 *    The proof shows `0 <= cutoffDays - birthDays < 2^16` without revealing the
 *    birth date. The proof is bound to subject pubkey, issuedAt, cutoffDays and
 *    all bit commitments via the Fiat-Shamir transcript.
 *
 * 2. Optional trusted-issuer age attestation. A ZK range proof alone only proves
 *    the committed date is in range; it cannot prove the date is truthful if a
 *    user chooses it. A configured trusted issuer (external service/authority
 *    that verified the user's document) signs an age credential bound to the
 *    subject pubkey, cutoff and proof commitment. When trusted issuer pubkeys are
 *    configured, profiles are accepted only with a valid issuer credential.
 *
 * This implementation uses audited @noble/curves secp256k1 primitives and
 * standard textbook proofs; it has not been independently audited as a library.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { hexToBytes, bytesToHex } from './crypto'

const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const G = secp256k1.Point.BASE
const EPOCH_MS = Date.UTC(1900, 0, 1)
const DAY_MS = 86_400_000
const BITS = 16
const HEX64_RE = /^[0-9a-f]{64}$/
const COMPRESSED_PUBKEY_RE = /^0[23][0-9a-f]{64}$/
const PROOF_DOMAIN = 'nostr-pub/dating-age-zkp/v1'
const CREDENTIAL_DOMAIN = 'nostr-pub/dating-age-credential/v1'

type Point = InstanceType<typeof secp256k1.Point>

export interface DatingBitProof {
  a0: string
  a1: string
  c0: string
  c1: string
  z0: string
  z1: string
}

export interface DatingAgeProof {
  v: 1
  type: 'dating-age-zkp'
  curve: 'secp256k1'
  circuit: 'birthday-range-v1'
  bits: number
  epoch: '1900-01-01'
  subjectPubkey: string
  issuedAt: number
  cutoffDays: number
  commitment: string
  bitCommitments: string[]
  bitProofs: DatingBitProof[]
}

export interface DatingAgeCredential {
  v: 1
  type: 'dating-age-credential'
  subjectPubkey: string
  issuerPubkey: string
  issuedAt: number
  expiresAt: number
  cutoffDays: number
  proofCommitment: string
  signature: string
}

let cachedH: Point | null = null

function getH(): Point {
  if (cachedH) return cachedH
  for (let counter = 0; counter < 1024; counter++) {
    const digest = sha256(new TextEncoder().encode(`nostr-pub/dating-pedersen-H-v1|${counter}`))
    const compressed = new Uint8Array(33)
    compressed[0] = 2
    compressed.set(digest, 1)
    try {
      const point = secp256k1.Point.fromBytes(compressed)
      if (!point.equals(G) && !point.is0()) {
        cachedH = point
        return point
      }
    } catch {
      /* try next hash */
    }
  }
  throw new Error('Could not derive Pedersen generator')
}

function randomScalar(): bigint {
  for (;;) {
    const bytes = new Uint8Array(48)
    crypto.getRandomValues(bytes)
    let value = 0n
    for (const b of bytes) value = (value << 8n) | BigInt(b)
    const scalar = value % (CURVE_ORDER - 1n)
    if (scalar > 0n) return scalar + 1n
  }
}

function scalarHex(value: bigint): string {
  const mod = ((value % CURVE_ORDER) + CURVE_ORDER) % CURVE_ORDER
  return mod.toString(16).padStart(64, '0')
}

function scalarFromHex(value: string): bigint {
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('Invalid scalar encoding')
  const n = BigInt(`0x${value.toLowerCase()}`)
  if (n >= CURVE_ORDER) throw new Error('Scalar out of range')
  return n
}

function parsePoint(value: string): Point {
  if (typeof value !== 'string' || !/^0[23][0-9a-f]{64}$/i.test(value)) throw new Error('Invalid curve point')
  const point = secp256k1.Point.fromHex(value.toLowerCase())
  point.assertValidity()
  if (point.is0()) throw new Error('Invalid curve point')
  return point
}

function pointHex(point: Point): string {
  return point.toHex(true).toLowerCase()
}

function challengeForBit(base: string, index: number, bitCommitment: string, a0: string, a1: string): bigint {
  const digest = sha256(new TextEncoder().encode(`${base}|${index}|${bitCommitment}|${a0}|${a1}`))
  return BigInt(`0x${bytesToHex(digest)}`) % CURVE_ORDER
}

/** Parse YYYY-MM-DD (UTC) into validated date info; rejects impossible dates. */
export function parseBirthDate(input: string): { iso: string; birthDays: number; timestampMs: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((input || '').trim())
  if (!match) throw new Error('Enter your date of birth as YYYY-MM-DD')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error('Enter a valid date of birth')
  }
  const ms = Date.UTC(year, month - 1, day)
  const d = new Date(ms)
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error('Enter a valid date of birth')
  }
  return { iso: `${match[1]}-${match[2]}-${match[3]}`, birthDays: daysSince1900(ms), timestampMs: ms }
}

export function daysSince1900(timestampMs: number): number {
  return Math.floor((timestampMs - EPOCH_MS) / DAY_MS)
}

/** Date (days since 1900-01-01) corresponding to exactly 18 years before issuedAt (UTC). */
export function cutoffDaysForIssuedAt(issuedAtMs: number): number {
  const date = new Date(issuedAtMs)
  const cutoffMs = Date.UTC(date.getUTCFullYear() - 18, date.getUTCMonth(), date.getUTCDate())
  return daysSince1900(cutoffMs)
}

export function ageYearsAt(birthDateIso: string, nowMs = Date.now()): number {
  const { timestampMs } = parseBirthDate(birthDateIso)
  const birth = new Date(timestampMs)
  const now = new Date(nowMs)
  let years = now.getUTCFullYear() - birth.getUTCFullYear()
  const beforeBirthday =
    now.getUTCMonth() < birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate())
  if (beforeBirthday) years--
  return years
}

export function isAtLeast18(birthDateIso: string, nowMs = Date.now()): boolean {
  try {
    return ageYearsAt(birthDateIso, nowMs) >= 18
  } catch {
    return false
  }
}

function transcriptBase(input: {
  subjectPubkey: string
  issuedAt: number
  cutoffDays: number
  commitment: string
}): string {
  return `${PROOF_DOMAIN}|${input.subjectPubkey.toLowerCase()}|${Math.floor(input.issuedAt)}|${Math.floor(input.cutoffDays)}|${input.commitment.toLowerCase()}`
}

/**
 * Generate a real ZK range proof that the privately supplied birth date is on or
 * before the 18-years-ago cutoff at issuedAt. Underage or invalid dates throw.
 */
export function proveAgeOver18(input: { birthDate: string; subjectPubkey: string; issuedAt?: number }): DatingAgeProof {
  const subject = input.subjectPubkey.toLowerCase()
  if (!HEX64_RE.test(subject)) throw new Error('Invalid subject public key')
  const issuedAt = Math.floor(input.issuedAt ?? Date.now())
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) throw new Error('Invalid proof timestamp')
  const birth = parseBirthDate(input.birthDate)
  const cutoffDays = cutoffDaysForIssuedAt(issuedAt)
  if (birth.birthDays > cutoffDays) throw new Error('You must be at least 18 years old to use Dating')
  const x = cutoffDays - birth.birthDays
  if (x >= 2 ** BITS) throw new Error('Date of birth is out of supported range')
  if (x < 0) throw new Error('You must be at least 18 years old to use Dating')

  const H = getH()
  const bits: number[] = []
  for (let i = 0; i < BITS; i++) bits.push(Number((BigInt(x) >> BigInt(i)) & 1n))
  const blindings: bigint[] = bits.map(() => randomScalar())
  const bitPoints: Point[] = bits.map((bit, i) => {
    const b = bit === 0 ? secp256k1.Point.ZERO : G
    return b.add(H.multiply(blindings[i]))
  })
  const bitCommitments = bitPoints.map(pointHex)
  let commitmentPoint = secp256k1.Point.ZERO
  for (let i = 0; i < BITS; i++) commitmentPoint = commitmentPoint.add(bitPoints[i].multiply(1n << BigInt(i)))
  const commitment = pointHex(commitmentPoint)
  const base = transcriptBase({ subjectPubkey: subject, issuedAt, cutoffDays, commitment })

  const bitProofs: DatingBitProof[] = bits.map((bit, i) => {
    const Ci = bitPoints[i]
    const P0 = Ci
    const P1 = Ci.subtract(G)
    const realP = bit === 0 ? P0 : P1
    const otherP = bit === 0 ? P1 : P0
    const k = randomScalar()
    const cOther = randomScalar()
    const zOther = randomScalar()
    const AReal = H.multiply(k)
    const AOther = H.multiply(zOther).subtract(otherP.multiply(cOther))
    const A0 = bit === 0 ? AReal : AOther
    const A1 = bit === 1 ? AReal : AOther
    const a0 = pointHex(A0)
    const a1 = pointHex(A1)
    const c = challengeForBit(base, i, bitCommitments[i], a0, a1)
    const cReal = (c - cOther + CURVE_ORDER) % CURVE_ORDER
    const zReal = (k + cReal * blindings[i]) % CURVE_ORDER
    return bit === 0
      ? { a0, a1, c0: scalarHex(cReal), c1: scalarHex(cOther), z0: scalarHex(zReal), z1: scalarHex(zOther) }
      : { a0, a1, c0: scalarHex(cOther), c1: scalarHex(cReal), z0: scalarHex(zOther), z1: scalarHex(zReal) }
  })

  return {
    v: 1,
    type: 'dating-age-zkp',
    curve: 'secp256k1',
    circuit: 'birthday-range-v1',
    bits: BITS,
    epoch: '1900-01-01',
    subjectPubkey: subject,
    issuedAt,
    cutoffDays,
    commitment,
    bitCommitments,
    bitProofs,
  }
}

/**
 * Verify the ZK range proof and its public binding (subject/time/cutoff/transcript).
 * This proves the committed private value is within range; see module header for
 * the trusted-issuer limitation.
 */
export function verifyAgeProof(
  proofInput: unknown,
  opts: { expectedPubkey?: string; now?: number; maxClockSkewMs?: number } = {},
): boolean {
  try {
    const proof = proofInput as Partial<DatingAgeProof> | null
    if (!proof || typeof proof !== 'object') return false
    if (proof.v !== 1 || proof.type !== 'dating-age-zkp' || proof.curve !== 'secp256k1') return false
    if (proof.circuit !== 'birthday-range-v1' || proof.bits !== BITS || proof.epoch !== '1900-01-01') return false
    const subject = typeof proof.subjectPubkey === 'string' ? proof.subjectPubkey.toLowerCase() : ''
    if (!HEX64_RE.test(subject)) return false
    if (opts.expectedPubkey && subject !== opts.expectedPubkey.toLowerCase()) return false
    const issuedAt = proof.issuedAt
    const cutoffDays = proof.cutoffDays
    if (typeof issuedAt !== 'number' || !Number.isFinite(issuedAt) || issuedAt < EPOCH_MS) return false
    if (typeof cutoffDays !== 'number' || !Number.isInteger(cutoffDays) || cutoffDays < 0) return false
    if (cutoffDays !== cutoffDaysForIssuedAt(issuedAt)) return false
    const now = opts.now ?? Date.now()
    const skew = opts.maxClockSkewMs ?? 5 * 60 * 1000
    if (issuedAt > now + skew) return false
    if (cutoffDays > cutoffDaysForIssuedAt(now)) return false
    if (typeof proof.commitment !== 'string' || !Array.isArray(proof.bitCommitments) || !Array.isArray(proof.bitProofs)) {
      return false
    }
    if (proof.bitCommitments.length !== BITS || proof.bitProofs.length !== BITS) return false
    const commitmentPoint = parsePoint(proof.commitment)
    const H = getH()
    let sum = secp256k1.Point.ZERO
    const base = transcriptBase({ subjectPubkey: subject, issuedAt, cutoffDays, commitment: proof.commitment })
    for (let i = 0; i < BITS; i++) {
      const Ci = parsePoint(proof.bitCommitments[i])
      const bp = proof.bitProofs[i]
      if (!bp || typeof bp !== 'object') return false
      const A0 = parsePoint(bp.a0)
      const A1 = parsePoint(bp.a1)
      const c0 = scalarFromHex(bp.c0)
      const c1 = scalarFromHex(bp.c1)
      const z0 = scalarFromHex(bp.z0)
      const z1 = scalarFromHex(bp.z1)
      const c = challengeForBit(base, i, proof.bitCommitments[i], bp.a0, bp.a1)
      if ((c0 + c1) % CURVE_ORDER !== c) return false
      const P0 = Ci
      const P1 = Ci.subtract(G)
      if (!H.multiply(z0).equals(A0.add(P0.multiply(c0)))) return false
      if (!H.multiply(z1).equals(A1.add(P1.multiply(c1)))) return false
      sum = sum.add(Ci.multiply(1n << BigInt(i)))
    }
    return sum.equals(commitmentPoint)
  } catch {
    return false
  }
}

function credentialMessageInput(input: {
  subjectPubkey: string
  issuerPubkey: string
  issuedAt: number
  expiresAt: number
  cutoffDays: number
  proofCommitment: string
}): Uint8Array {
  const text = `${CREDENTIAL_DOMAIN}|${input.subjectPubkey.toLowerCase()}|${input.issuerPubkey.toLowerCase()}|${Math.floor(input.issuedAt)}|${Math.floor(input.expiresAt)}|${Math.floor(input.cutoffDays)}|${input.proofCommitment.toLowerCase()}`
  return sha256(new TextEncoder().encode(text))
}

/** Issue a trusted-issuer age credential for a verified user (used by an age issuer service/tool). */
export function createAgeCredential(input: {
  issuerSecretKeyHex: string
  subjectPubkey: string
  proof: DatingAgeProof
  issuedAt?: number
  expiresAt?: number
  now?: number
}): DatingAgeCredential {
  if (!HEX64_RE.test(input.issuerSecretKeyHex)) throw new Error('Invalid issuer secret key')
  const issuerPubkey = bytesToHex(secp256k1.getPublicKey(hexToBytes(input.issuerSecretKeyHex), true))
  const subjectPubkey = input.subjectPubkey.toLowerCase()
  if (!HEX64_RE.test(subjectPubkey)) throw new Error('Invalid subject public key')
  const now = input.now ?? Math.max(Date.now(), input.proof.issuedAt)
  if (!verifyAgeProof(input.proof, { expectedPubkey: subjectPubkey, now })) {
    throw new Error('Cannot attest an invalid age proof')
  }
  const issuedAt = Math.floor(input.issuedAt ?? input.proof.issuedAt)
  const expiresAt = Math.floor(input.expiresAt ?? issuedAt + 365 * DAY_MS)
  if (!Number.isFinite(expiresAt) || expiresAt <= issuedAt) throw new Error('Invalid credential expiry')
  const digest = credentialMessageInput({
    subjectPubkey,
    issuerPubkey,
    issuedAt,
    expiresAt,
    cutoffDays: input.proof.cutoffDays,
    proofCommitment: input.proof.commitment,
  })
  const signature = bytesToHex(secp256k1.sign(digest, hexToBytes(input.issuerSecretKeyHex)))
  return {
    v: 1,
    type: 'dating-age-credential',
    subjectPubkey,
    issuerPubkey,
    issuedAt,
    expiresAt,
    cutoffDays: input.proof.cutoffDays,
    proofCommitment: input.proof.commitment,
    signature,
  }
}

export function verifyAgeCredential(
  credentialInput: unknown,
  proof: DatingAgeProof,
  opts: { trustedIssuers?: string[]; now?: number } = {},
): boolean {
  try {
    const cred = credentialInput as Partial<DatingAgeCredential> | null
    if (!cred || typeof cred !== 'object') return false
    if (cred.v !== 1 || cred.type !== 'dating-age-credential') return false
    const subject = typeof cred.subjectPubkey === 'string' ? cred.subjectPubkey.toLowerCase() : ''
    const issuer = typeof cred.issuerPubkey === 'string' ? cred.issuerPubkey.toLowerCase() : ''
    if (!HEX64_RE.test(subject) || !COMPRESSED_PUBKEY_RE.test(issuer)) return false
    if (subject !== proof.subjectPubkey.toLowerCase()) return false
    if (cred.cutoffDays !== proof.cutoffDays) return false
    if ((cred.proofCommitment || '').toLowerCase() !== proof.commitment.toLowerCase()) return false
    if (typeof cred.issuedAt !== 'number' || typeof cred.expiresAt !== 'number') return false
    if (!Number.isFinite(cred.issuedAt) || !Number.isFinite(cred.expiresAt) || cred.expiresAt <= cred.issuedAt) return false
    const now = opts.now ?? Date.now()
    if (now >= cred.expiresAt || cred.issuedAt > now + 5 * 60 * 1000) return false
    if (opts.trustedIssuers && opts.trustedIssuers.length && !opts.trustedIssuers.map((p) => p.toLowerCase()).includes(issuer)) {
      return false
    }
    if (typeof cred.signature !== 'string' || !/^[0-9a-f]{128}$/i.test(cred.signature)) return false
    const digest = credentialMessageInput({
      subjectPubkey: subject,
      issuerPubkey: issuer,
      issuedAt: cred.issuedAt,
      expiresAt: cred.expiresAt,
      cutoffDays: cred.cutoffDays,
      proofCommitment: cred.proofCommitment || '',
    })
    return secp256k1.verify(hexToBytes(cred.signature.toLowerCase()), digest, hexToBytes(issuer))
  } catch {
    return false
  }
}

export function validateAgeEvidence(
  proof: DatingAgeProof,
  credential: DatingAgeCredential | undefined,
  opts: { subjectPubkey: string; trustedIssuers?: string[]; now?: number },
): { valid: boolean; error: string } {
  if (!verifyAgeProof(proof, { expectedPubkey: opts.subjectPubkey, now: opts.now })) {
    return { valid: false, error: 'Invalid or forged age proof' }
  }
  const issuers = (opts.trustedIssuers ?? []).map((p) => p.toLowerCase()).filter((p) => COMPRESSED_PUBKEY_RE.test(p))
  if (issuers.length) {
    if (!credential) return { valid: false, error: 'A trusted age credential is required in this deployment' }
    if (!verifyAgeCredential(credential, proof, { trustedIssuers: issuers, now: opts.now })) {
      return { valid: false, error: 'Age credential is invalid, expired, or issued by an untrusted issuer' }
    }
    return { valid: true, error: '' }
  }
  if (credential && !verifyAgeCredential(credential, proof, { now: opts.now })) {
    return { valid: false, error: 'Attached age credential is invalid or expired' }
  }
  return { valid: true, error: '' }
}
