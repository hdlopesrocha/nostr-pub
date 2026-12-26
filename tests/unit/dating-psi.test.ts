import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey, nip44 } from 'nostr-tools'
import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import { getEventHash } from 'nostr-tools'
import {
  DATING_PSI_BUCKET_SIZE,
  DATING_PSI_PROTOCOL,
  DATING_PSI_TTL_MS,
  blindEvaluateLoveToken,
  blindLovePairTag,
  buildLoveTokenBucket,
  constantTimeEqualBytes,
  deriveLoveOprfKeys,
  deriveLovePairTag,
  evaluateLoveToken,
  finalizeLoveToken,
  loveTokenInBucket,
  normalizeDatingPsiMatchAck,
  normalizeDatingPsiMatchConfirm,
  normalizeDatingPsiRequest,
  normalizeDatingPsiResponse,
  psiRequestExpired,
  psiRequestHash,
  validateWrappedPsiRumor,
} from '../../src/lib/datingPsi'
import { bytesToB64, bytesToHex, hexToBytes } from '../../src/lib/crypto'

const aliceSkBytes = generateSecretKey()
const aliceSk = bytesToHex(aliceSkBytes)
const alicePk = getPublicKey(aliceSkBytes)
const bobSkBytes = generateSecretKey()
const bobSk = bytesToHex(bobSkBytes)
const bobPk = getPublicKey(bobSkBytes)
const carolSkBytes = generateSecretKey()
const carolSk = bytesToHex(carolSkBytes)
const carolPk = getPublicKey(carolSkBytes)

function pairTagFor(skA: Uint8Array, pkB: string, a = getPublicKey(skA), b = pkB): Uint8Array {
  const conversationKey = nip44.getConversationKey(skA, pkB)
  return deriveLovePairTag(conversationKey, a, b)
}

describe('Dating Love private set membership (pairwise tags + RFC 9497 OPRF)', () => {
  it('derives a symmetric, domain-separated pair tag computable only by the two pair participants', () => {
    const aliceBob = pairTagFor(aliceSkBytes, bobPk, alicePk, bobPk)
    const bobAlice = pairTagFor(bobSkBytes, alicePk, bobPk, alicePk)
    expect(aliceBob).toHaveLength(32)
    expect(bytesToHex(aliceBob)).toBe(bytesToHex(bobAlice))

    const bobCarol = pairTagFor(bobSkBytes, carolPk, bobPk, carolPk)
    const aliceCarol = pairTagFor(aliceSkBytes, carolPk, alicePk, carolPk)
    expect(bytesToHex(aliceBob)).not.toBe(bytesToHex(bobCarol))
    expect(bytesToHex(aliceCarol)).not.toBe(bytesToHex(bobCarol))
    // Carol can compute A-C with her own key, but Bob cannot derive A-C from his pair tags.
    const carolAlice = pairTagFor(carolSkBytes, alicePk, carolPk, alicePk)
    expect(bytesToHex(carolAlice)).toBe(bytesToHex(aliceCarol))
    const bobWithCarolKey = deriveLovePairTag(nip44.getConversationKey(bobSkBytes, carolPk), alicePk, carolPk)
    expect(bytesToHex(bobWithCarolKey)).not.toBe(bytesToHex(aliceCarol))
    expect(() => deriveLovePairTag(new Uint8Array(31), alicePk, bobPk)).toThrow('conversation key')
    expect(() => deriveLovePairTag(new Uint8Array(32), 'bad', bobPk)).toThrow('public key')
  })

  it('derives deterministic per-identity OPRF keys and matches only mutual active Loves', () => {
    const keys1 = deriveLoveOprfKeys(bobSk)
    const keys2 = deriveLoveOprfKeys(bobSk)
    expect(bytesToHex(keys1.secretKey)).toBe(bytesToHex(keys2.secretKey))
    expect(bytesToHex(keys1.publicKey)).toBe(bytesToHex(keys2.publicKey))

    const aliceBobTag = pairTagFor(aliceSkBytes, bobPk, alicePk, bobPk)
    const bobAliceTag = pairTagFor(bobSkBytes, alicePk, bobPk, alicePk)
    const bobCarolTag = pairTagFor(bobSkBytes, carolPk, bobPk, carolPk)
    const aliceCarolTag = pairTagFor(aliceSkBytes, carolPk, alicePk, carolPk)

    // Alice blinds her query for pair(A,B).
    const { blind, blinded } = blindLovePairTag(aliceBobTag)
    const evaluated = blindEvaluateLoveToken(keys1.secretKey, blinded)
    const aliceToken = finalizeLoveToken(aliceBobTag, blind, evaluated)
    expect(bytesToHex(aliceToken)).toBe(bytesToHex(evaluateLoveToken(keys1.secretKey, bobAliceTag)))

    // Scenario A: Bob does not Love Alice -> Bob's fixed padded bucket has no token for Alice.
    const bobOnlyCarol = buildLoveTokenBucket(keys1.secretKey, [bobCarolTag])
    expect(bobOnlyCarol).toHaveLength(DATING_PSI_BUCKET_SIZE)
    expect(loveTokenInBucket(aliceToken, bobOnlyCarol)).toBe(false)

    // Scenario B: Bob Loves Alice -> Alice's own token appears in Bob's bucket, enabling mutual match.
    const bobLovesAliceAndCarol = buildLoveTokenBucket(keys1.secretKey, [bobAliceTag, bobCarolTag])
    expect(bobLovesAliceAndCarol).toHaveLength(DATING_PSI_BUCKET_SIZE)
    expect(loveTokenInBucket(aliceToken, bobLovesAliceAndCarol)).toBe(true)
    // Non-matching entries remain opaque and Alice cannot test a third-party pair (Alice-Carol).
    expect(loveTokenInBucket(evaluateLoveToken(keys1.secretKey, aliceCarolTag), bobLovesAliceAndCarol)).toBe(false)

    // Duplicate tags are deduplicated; bucket size stays fixed and random ordering hides Love count.
    const duplicateBucket = buildLoveTokenBucket(keys1.secretKey, [bobAliceTag, bobAliceTag])
    expect(duplicateBucket).toHaveLength(DATING_PSI_BUCKET_SIZE)
    expect(new Set(duplicateBucket).size).toBe(DATING_PSI_BUCKET_SIZE)
    expect(loveTokenInBucket(aliceToken, duplicateBucket)).toBe(true)
    expect(() => buildLoveTokenBucket(keys1.secretKey, Array.from({ length: DATING_PSI_BUCKET_SIZE + 1 }, (_, i) => new Uint8Array(32).fill(i % 250 + 1)))).toThrow('Too many')
    expect(constantTimeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true)
    expect(constantTimeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false)
  })

  it('strictly validates private matching payloads and rejects malformed, mismatched or oversized inputs', () => {
    const blind = bytesToB64(new Uint8Array(32).fill(1))
    const createdAt = Date.now()
    const request = normalizeDatingPsiRequest({
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-psi-request',
      sessionId: 'dpsi_test1',
      blinded: blind,
      replyPubkey: alicePk,
      createdAt,
    })
    expect(request.sessionId).toBe('dpsi_test1')
    expect(psiRequestHash(request)).toMatch(/^[0-9a-f]{64}$/)
    expect(psiRequestExpired(createdAt)).toBe(false)
    expect(psiRequestExpired(createdAt - DATING_PSI_TTL_MS - 10)).toBe(true)
    expect(() => normalizeDatingPsiRequest({ ...request, protocol: 'other' })).toThrow('Unsupported')
    expect(() => normalizeDatingPsiRequest({ ...request, blinded: bytesToB64(new Uint8Array(31)) })).toThrow('blinded')
    expect(() => normalizeDatingPsiRequest({ ...request, replyPubkey: 'bad' })).toThrow('reply public key')
    expect(() => normalizeDatingPsiRequest({ ...request, createdAt: -1 })).toThrow('timestamp')

    const token = bytesToB64(new Uint8Array(64).fill(3))
    const response = normalizeDatingPsiResponse({
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-psi-response',
      sessionId: 'dpsi_test1',
      requestHash: psiRequestHash(request),
      evaluated: blind,
      tokens: Array.from({ length: DATING_PSI_BUCKET_SIZE }, (_, i) => bytesToB64(new Uint8Array(64).fill(i % 250))),
      createdAt,
    })
    expect(response.tokens).toHaveLength(DATING_PSI_BUCKET_SIZE)
    expect(() => normalizeDatingPsiResponse({ ...response, tokens: response.tokens.slice(0, -1) })).toThrow('bucket size')
    expect(() => normalizeDatingPsiResponse({ ...response, tokens: [...response.tokens.slice(0, -1), 'bad'] })).toThrow('token')
    expect(() => normalizeDatingPsiResponse({ ...response, requestHash: 'bad' })).toThrow('request hash')

    const confirm = normalizeDatingPsiMatchConfirm({
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-match-confirm',
      matchId: 'match_abc',
      sessionId: 'dpsi_test1',
      token,
      fromPubkey: alicePk,
      toPubkey: bobPk,
      createdAt,
    })
    expect(confirm.token).toBe(token)
    expect(() => normalizeDatingPsiMatchConfirm({ ...confirm, token: bytesToB64(new Uint8Array(63)) })).toThrow('token')
    expect(() => normalizeDatingPsiMatchConfirm({ ...confirm, fromPubkey: 'x' })).toThrow('match sender')
    expect(() => normalizeDatingPsiMatchConfirm({ ...confirm, type: 'dating-match-ack' })).toThrow('Unsupported')

    const ack = normalizeDatingPsiMatchAck({
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-match-ack',
      matchId: 'match_abc',
      sessionId: 'dpsi_test1',
      fromPubkey: bobPk,
      toPubkey: alicePk,
      createdAt,
    })
    expect(ack.matchId).toBe('match_abc')
    expect(() => normalizeDatingPsiMatchAck({ ...ack, matchId: 'bad id!' })).toThrow('match id')
  })

  it('wraps anonymous OPRF requests in NIP-59 gift wraps that hide the static sender identity', () => {
    const createdAt = Date.now()
    const request = normalizeDatingPsiRequest({
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-psi-request',
      sessionId: 'dpsi_anon1',
      blinded: bytesToB64(new Uint8Array(32).fill(7)),
      replyPubkey: getPublicKey(aliceSkBytes),
      createdAt,
    })
    const rumor = createRumor(
      { kind: 4, created_at: Math.floor(createdAt / 1000), tags: [], content: JSON.stringify(request) },
      aliceSkBytes,
    ) as unknown as Record<string, unknown>
    const seal = createSeal(rumor as never, aliceSkBytes, bobPk)
    const wrap = createWrap(seal, bobPk)
    expect(wrap.kind).toBe(1059)
    expect(wrap.pubkey).not.toBe(alicePk)
    expect(wrap.tags).toContainEqual(['p', bobPk])
    expect(wrap.content).not.toContain('dating-psi-request')
    expect(wrap.content).not.toContain(alicePk)

    const unwrapped = unwrapEvent(wrap, bobSkBytes) as unknown as Record<string, unknown>
    expect(unwrapped.pubkey).toBe(getPublicKey(aliceSkBytes))
    expect(unwrapped.content).toBe(JSON.stringify(request))
    const validated = validateWrappedPsiRumor(wrap, unwrapped, (input) =>
      getEventHash({ ...input, id: '', sig: '' } as never),
    )
    expect(validated?.payload.type).toBe('dating-psi-request')
    // Tampering with the unsigned rumor id is rejected.
    expect(
      validateWrappedPsiRumor(wrap, { ...unwrapped, content: '{"tampered":true}' }, (input) =>
        getEventHash({ ...input, id: '', sig: '' } as never),
      ),
    ).toBeNull()
    // Identity binding for matching confirmation uses the same symmetric pair tag.
    const pairTag = pairTagFor(aliceSkBytes, bobPk)
    expect(bytesToHex(pairTag)).toHaveLength(64)
    expect(hexToBytes(bytesToHex(pairTag)).length).toBe(32)
  })
})
