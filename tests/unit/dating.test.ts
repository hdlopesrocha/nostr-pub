import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools'
import { bytesToB64, hexToBytes } from '../../src/lib/crypto'
import {
  DATING_MARKERS,
  buildDiscoverableCard,
  buildDatingBlobChunkTemplate,
  buildDatingGovernanceTemplate,
  buildDatingModerationActionTemplate,
  buildDatingPrivateTemplate,
  buildDatingProfileTemplate,
  buildDatingSealedTemplate,
  candidateMatchesPreferences,
  compatibilitySummary,
  computeDatingCompatibility,
  defaultDatingPreferences,
  normalizeAppealPayload,
  normalizeDatingCard,
  normalizeDatingLetter,
  legacyOutgoingLikeId,
  normalizeDatingMessagePayload,
  normalizeEvidenceFile,
  normalizeGovernancePayload,
  normalizeModerationActionPayload,
  normalizePreferences,
  normalizePrivateProfile,
  normalizePrivateState,
  normalizeReportPayload,
  parseDatingBlobChunkEvent,
  parseDatingGovernanceEvent,
  parseDatingModerationActionEvent,
  parseDatingPrivateEvent,
  parseDatingProfileEvent,
  parseDatingSealedEvent,
  type DatingDiscoverableCard,
} from '../../src/lib/datingProtocol'
import {
  decryptDatingBlob,
  decryptDatingJson,
  decryptDirectoryJson,
  decryptMatchBox,
  decryptSelfJson,
  deriveMatchId,
  deriveMatchKeyB64,
  encryptDatingBlob,
  encryptDatingJson,
  encryptDirectoryJson,
  encryptMatchBox,
  encryptSelfJson,
} from '../../src/lib/datingCrypto'
import { detectImageMimeFromBytes, coarsenGeo, validateDatingImageFile } from '../../src/lib/datingMedia'
import { proveAgeOver18, validateAgeEvidence } from '../../src/lib/datingZk'
import {
  addModeratorToGovernance,
  applyModerationAction,
  createDatingModerationState,
  enforcementForPubkey,
  isDatingInteractionBlocked,
  isModeratorAt,
  moderationRecipients,
  moderatorsAt,
  normalizeGovernanceRoots,
  pickLatestGovernance,
  registerAppeal,
  registerReport,
  removeModeratorFromGovernance,
  validateGovernanceRecord,
  type DatingGovernanceEventRecord,
} from '../../src/lib/datingGovernance'
import type { NostrService } from '../../src/lib/nostr'
import { ProtocolError } from '../../src/lib/protocol'

const aliceSk = generateSecretKey()
const alicePk = getPublicKey(aliceSk)
const bobSk = generateSecretKey()
const bobPk = getPublicKey(bobSk)
const carolSk = generateSecretKey()
const carolPk = getPublicKey(carolSk)

const KEY1 = bytesToB64(new Uint8Array(32).fill(1))
const KEY2 = bytesToB64(new Uint8Array(32).fill(2))
const IV12 = bytesToB64(new Uint8Array(12).fill(3))

const NOW = Date.UTC(2026, 11, 24, 12, 0, 0)
const AGE_PROOF = proveAgeOver18({ birthDate: '1990-04-02', subjectPubkey: alicePk, issuedAt: NOW })

function blobRef(owner = alicePk, blobId = 'dph_test1') {
  return {
    v: 1 as const,
    blobId,
    ownerPubkey: owner,
    chunkIds: ['a'.repeat(64)],
    chunkCount: 1,
    mime: 'image/webp',
    ciphertextSize: 120,
    sha256: 'b'.repeat(64),
    iv: IV12,
  }
}

function photoEntry(id: string, visibility: 'public' | 'matches' | 'private', order = 0) {
  return {
    v: 1 as const,
    id,
    main: order === 0,
    order,
    visibility,
    keyB64: KEY1,
    width: 800,
    height: 600,
    mime: 'image/webp',
    size: 1200,
    sha256: 'b'.repeat(64),
    blobRef: blobRef(alicePk, `dph_${id}`),
    createdAt: NOW,
  }
}

function baseProfile() {
  return normalizePrivateProfile({
    v: 1,
    type: 'dating-private-profile',
    profileId: 'dp_test_1',
    displayName: 'Alice',
    dateOfBirth: '1990-04-02',
    age: 36,
    ageProof: AGE_PROOF,
    bio: 'Likes music and hiking',
    locationLabel: 'Berlin, Germany',
    approxLocation: { lat: 52.5, lng: 13.4, precision: 'coarse' },
    languages: ['English', 'German'],
    interests: ['music', 'hiking'],
    hobbies: ['chess'],
    lifestyle: ['active'],
    occupation: 'Engineer',
    personalInfo: 'Private note',
    visibility: 'discoverable',
    fieldVisibility: {
      age: true,
      location: false,
      bio: true,
      interests: true,
      hobbies: true,
      lifestyle: true,
      occupation: false,
      personalInfo: true,
    },
    photos: [photoEntry('dph_pub1', 'public', 0), photoEntry('dph_mat1', 'matches', 1), photoEntry('dph_priv', 'private', 2)],
    createdAt: NOW,
    updatedAt: NOW,
  })
}

function makeCard(overrides: Partial<DatingDiscoverableCard> = {}, index = 1): DatingDiscoverableCard {
  return normalizeDatingCard({
    v: 1,
    type: 'dating-card',
    profileId: `dp_card_${index}`,
    pubkey: `f${index.toString(16).padStart(63, '0')}`,
    displayName: `Card ${index}`,
    age: 30,
    ageProof: AGE_PROOF,
    visibility: 'discoverable',
    updatedAt: NOW,
    ...overrides,
  })
}

describe('Dating protocol templates, validators and cards', () => {
  it('builds and parses profile, private, blob, governance and sealed templates with markers', () => {
    const profileTemplate = buildDatingProfileTemplate('ciphertext', {
      hashtag: '#Nostr-WebRTC',
      pubkey: alicePk,
      createdAt: 1766000000,
    })
    expect(profileTemplate.kind).toBe(30090)
    expect(profileTemplate.tags).toContainEqual(['d', alicePk])
    expect(profileTemplate.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(profileTemplate.tags).toContainEqual(['t', DATING_MARKERS.PROFILE])
    const profileEvent = finalizeEvent(profileTemplate, aliceSk)
    expect(parseDatingProfileEvent(profileEvent)).toMatchObject({
      id: profileEvent.id,
      pubkey: alicePk,
      createdAt: 1766000000_000,
      content: 'ciphertext',
    })
    expect(() =>
      parseDatingProfileEvent({
        ...profileEvent,
        tags: profileEvent.tags.map((t) => (t[0] === 'd' ? ['d', bobPk] : t)),
      }),
    ).toThrow('d tag must equal author')

    const privateTemplate = buildDatingPrivateTemplate('self-box', { hashtag: 'nostr-webrtc', createdAt: 100 })
    expect(privateTemplate.kind).toBe(30091)
    expect(privateTemplate.tags).toContainEqual(['d', 'private'])
    expect(parseDatingPrivateEvent(finalizeEvent(privateTemplate, aliceSk))).toMatchObject({ pubkey: alicePk, createdAtSec: 100 })

    const chunkTemplate = buildDatingBlobChunkTemplate(
      { v: 1, type: 'dating-blob-chunk', blobId: 'dph_test1', index: 0, total: 1, part: 'AAAA' },
      { hashtag: 'nostr-webrtc', kind: 'photo', createdAt: 200, expiresAt: NOW },
    )
    expect(chunkTemplate.kind).toBe(30092)
    expect(chunkTemplate.tags).toContainEqual(['d', 'dph_test1-p0'])
    expect(chunkTemplate.tags).toContainEqual(['expiration', String(Math.floor(NOW / 1000))])
    const parsedChunk = parseDatingBlobChunkEvent(finalizeEvent(chunkTemplate, aliceSk), 'photo')
    expect(parsedChunk).toEqual({ blobId: 'dph_test1', index: 0, total: 1, part: 'AAAA' })
    expect(() => parseDatingBlobChunkEvent(finalizeEvent(chunkTemplate, aliceSk), 'evidence')).toThrow('Unexpected blob chunk')

    const governancePayload = {
      v: 1 as const,
      type: 'dating-governance' as const,
      moderators: [{ pubkey: bobPk, addedAt: 1000, removedAt: null }],
      updatedAt: 1000,
      sequence: 1,
    }
    const govTemplate = buildDatingGovernanceTemplate(governancePayload, { hashtag: 'nostr-webrtc', createdAt: 10 })
    expect(govTemplate.kind).toBe(30095)
    const govEvent = finalizeEvent(govTemplate, aliceSk)
    expect(parseDatingGovernanceEvent(govEvent).payload.moderators).toEqual(governancePayload.moderators)

    const envelope = {
      v: 1 as const,
      type: 'dating-sealed' as const,
      entity: 'report' as const,
      id: 'drep_test1',
      authorPubkey: alicePk,
      createdAt: NOW,
      recipients: [{ pubkey: bobPk, sealedKey: 'wrapped-key' }],
      iv: 'iv',
      ct: 'ct',
    }
    const sealedTemplate = buildDatingSealedTemplate({ kind: 'report', envelope }, { hashtag: 'nostr-webrtc', createdAt: 20 })
    expect(sealedTemplate.kind).toBe(30094)
    const sealedEvent = finalizeEvent(sealedTemplate, aliceSk)
    expect(parseDatingSealedEvent(sealedEvent)).toMatchObject({
      entity: 'report',
      authorPubkey: alicePk,
      envelope: { id: 'drep_test1', recipients: [{ pubkey: bobPk, sealedKey: 'wrapped-key' }] },
    })
    expect(() => parseDatingSealedEvent(finalizeEvent(sealedTemplate, bobSk))).toThrow('author mismatch')
    expect(() =>
      buildDatingSealedTemplate(
        { kind: 'appeal', envelope: { ...envelope, entity: 'report' } },
        { hashtag: 'nostr-webrtc' },
      ),
    ).toThrow('Unexpected sealed entity')
    expect(() =>
      buildDatingSealedTemplate(
        { kind: 'report', envelope: { ...envelope, recipients: [] } },
        { hashtag: 'nostr-webrtc' },
      ),
    ).toThrow('no moderation recipients')
  })

  it('validates moderation action payloads and rejects unsigned/malformed actions', () => {
    expect(() => normalizeModerationActionPayload({ v: 1, type: 'dating-moderation-action', action: 'warning', actorPubkey: alicePk, reason: '' })).toThrow(ProtocolError)
    expect(() =>
      normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        action: 'warning',
        actorPubkey: alicePk,
        targetPubkey: bobPk,
        reportId: 'drep_x',
        reason: '',
      }),
    ).toThrow('written reason')
    expect(() =>
      normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        action: 'suspend',
        actorPubkey: alicePk,
        targetPubkey: bobPk,
        reportId: 'drep_x',
        reason: 'abuse',
      }),
    ).toThrow('duration or expiry')
    expect(() =>
      normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        action: 'suspend',
        actorPubkey: alicePk,
        targetPubkey: bobPk,
        reportId: 'drep_x',
        reason: 'abuse',
        expiresAt: 100,
        createdAt: 200,
      }),
    ).toThrow('future')
    expect(() =>
      normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        action: 'appeal-decision',
        actorPubkey: alicePk,
        appealId: 'dapp_1',
        reason: 'ok',
      }),
    ).toThrow('Appeal decision requires')
    const normalized = normalizeModerationActionPayload({
      v: 1,
      type: 'dating-moderation-action',
      action: 'suspend',
      actorPubkey: alicePk,
      targetPubkey: bobPk,
      reportId: 'drep_x',
      reason: '  abuse   reported ',
      durationHours: 24,
      createdAt: 1000,
    })
    expect(normalized).toMatchObject({ reason: 'abuse   reported', expiresAt: 1000 + 24 * 3_600_000, policy: 'dating-community-policy-v1' })

    const template = buildDatingModerationActionTemplate(
      {
        action: 'warning',
        actorPubkey: alicePk,
        createdAt: 5000,
        reportId: 'drep_x',
        targetPubkey: bobPk,
        reason: 'first warning',
        policy: 'policy-v1',
      },
      { hashtag: 'nostr-webrtc', createdAt: 5 },
    )
    expect(template.kind).toBe(1076)
    const event = finalizeEvent(template, aliceSk)
    const parsed = parseDatingModerationActionEvent(event)
    expect(parsed).toMatchObject({ eventId: event.id, signerPubkey: alicePk, payload: { action: 'warning', targetPubkey: bobPk } })
    expect(() => parseDatingModerationActionEvent(finalizeEvent(template, bobSk))).toThrow('actor does not match signer')
    expect(() => parseDatingModerationActionEvent({ ...event, kind: 1 })).toThrow('Not a moderation action')
  })

  it('normalizes report and appeal payloads, selecting only valid evidence and messages', () => {
    const report = normalizeReportPayload({
      v: 1,
      type: 'dating-report',
      reportId: 'drep_abc1',
      reporterPubkey: alicePk,
      targetPubkey: bobPk,
      category: 'harassment',
      description: '  Bad   behaviour  ',
      context: 'In chat',
      matchId: 'match_abc',
      selectedMessages: [
        { id: 'msg1', matchId: 'match_abc', fromPubkey: bobPk, text: 'threat', createdAt: 123 },
        { id: 'msg2', fromPubkey: bobPk, text: '   ', createdAt: 124 },
        { id: 'bad id!', fromPubkey: bobPk, text: 'skip' },
      ],
      files: [
        {
          id: 'devf_1',
          name: ' screenshot.png ',
          mime: 'image/png',
          size: 10,
          sha256: 'c'.repeat(64),
          keyB64: KEY1,
          blobRef: blobRef(bobPk, 'dev_test1'),
        },
        { id: 'bad file' },
      ],
      createdAt: 1000,
    })
    expect(report.description).toBe('Bad   behaviour')
    expect(report.selectedMessages).toHaveLength(1)
    expect(report.selectedMessages[0].text).toBe('threat')
    expect(report.files).toHaveLength(1)
    expect(report.files[0].name).toBe('screenshot.png')
    expect(report.evidenceRetentionUntil).toBe(1000 + 180 * 86_400_000)
    expect(() => normalizeReportPayload({ ...report, targetPubkey: alicePk })).toThrow('report yourself')
    expect(() => normalizeReportPayload({ ...report, category: 'bogus' })).toThrow('Invalid report category')
    expect(() => normalizeReportPayload({ ...report, description: '' })).toThrow('Describe the problem')

    const evidence = normalizeEvidenceFile({
      id: 'devf_2',
      name: '',
      mime: '',
      keyB64: KEY2,
      blobRef: blobRef(alicePk, 'dev_test2'),
    })
    expect(evidence.name).toBe('evidence-devf_2')
    expect(evidence.mime).toBe('application/octet-stream')
    expect(() => normalizeEvidenceFile({ id: 'devf_3', keyB64: 'short', blobRef: blobRef() })).toThrow('Invalid evidence key')

    const appeal = normalizeAppealPayload({
      v: 1,
      type: 'dating-appeal',
      appealId: 'dapp_abc1',
      appellantPubkey: bobPk,
      targetDecisionEventId: 'd'.repeat(64),
      explanation: '  Please review  ',
      files: [],
      createdAt: 2000,
    })
    expect(appeal.explanation).toBe('Please review')
    expect(() => normalizeAppealPayload({ ...appeal, explanation: ' ' })).toThrow('Write an explanation')
    expect(() => normalizeAppealPayload({ ...appeal, targetDecisionEventId: 'bad' })).toThrow('Invalid appealed decision')
  })

  it('normalizes Dating letters and messages, rejecting invalid, legacy unilateral or mismatched envelopes', () => {
    expect(() =>
      normalizeDatingLetter({
        v: 1,
        type: 'dating-envelope',
        kind: 'like',
        likeId: 'dlike_1',
        fromPubkey: alicePk,
        toPubkey: bobPk,
        profileUpdatedAt: 1234,
      }),
    ).toThrow('Unsupported Dating envelope kind')
    expect(() =>
      normalizeDatingLetter({
        v: 1,
        type: 'dating-envelope',
        kind: 'unlike',
        unlikeId: 'dunlike_1',
        likeId: 'dlike_1',
        fromPubkey: alicePk,
        toPubkey: bobPk,
        createdAt: 1000,
      }),
    ).toThrow('Unsupported Dating envelope kind')
    expect(() => normalizeDatingLetter({ v: 1, type: 'other', kind: 'match-profile', fromPubkey: alicePk, toPubkey: bobPk, createdAt: 1 })).toThrow('Not a v1 Dating envelope')
    const rotate = normalizeDatingLetter({
      v: 1,
      type: 'dating-envelope',
      kind: 'key-rotate',
      matchId: 'match_abc',
      fromPubkey: alicePk,
      toPubkey: bobPk,
      keyEpoch: 2,
      createdAt: 1000,
    })
    expect(rotate).toMatchObject({ kind: 'key-rotate', keyEpoch: 2 })
    expect(() =>
      normalizeDatingLetter({
        v: 1,
        type: 'dating-envelope',
        kind: 'key-rotate',
        matchId: 'match_abc',
        fromPubkey: alicePk,
        toPubkey: bobPk,
        keyEpoch: 0,
      }),
    ).toThrow('Invalid key rotation epoch')

    const msg = normalizeDatingMessagePayload({
      v: 1,
      type: 'dating-message',
      matchId: 'match_abc',
      messageId: 'dmsg_1',
      fromPubkey: alicePk,
      toPubkey: bobPk,
      text: ' hello ',
      attachment: {
        name: 'pic.webp',
        mime: 'image/webp',
        dataUrl: 'data:image/webp;base64,AAAA',
        width: 10,
        height: 20,
      },
      createdAt: 500,
    })
    expect(msg.text).toBe('hello')
    expect(msg.attachment?.dataUrl).toBe('data:image/webp;base64,AAAA')
    expect(() => normalizeDatingMessagePayload({ ...msg, text: '', attachment: undefined })).toThrow('needs text or an attachment')
    expect(() =>
      normalizeDatingMessagePayload({ ...msg, text: '', attachment: { name: 'x', mime: 'image/svg+xml', dataUrl: 'data:image/svg+xml;base64,AAA' } }),
    ).toThrow('needs text or an attachment')
  })

  it('builds audience-specific cards stripping hidden fields and non-permitted photos', () => {
    const profile = baseProfile()
    const discoverCard = buildDiscoverableCard(profile, alicePk, 'discoverable')
    expect(discoverCard.displayName).toBe('Alice')
    expect(discoverCard.age).toBe(36)
    expect(discoverCard.bio).toBe('Likes music and hiking')
    expect(discoverCard.locationLabel).toBeUndefined()
    expect(discoverCard.location).toBeUndefined()
    expect(discoverCard.occupation).toBeUndefined()
    expect(discoverCard.personalInfo).toBe('Private note')
    expect(discoverCard.photos.map((p) => p.id)).toEqual(['dph_pub1'])
    expect(JSON.stringify(discoverCard)).not.toContain('1990-04-02')
    expect(validateAgeEvidence(discoverCard.ageProof, discoverCard.ageCredential, { subjectPubkey: alicePk, now: NOW }).valid).toBe(true)

    const matchesCard = buildDiscoverableCard(profile, alicePk, 'matches')
    expect(matchesCard.visibility).toBe('matches')
    expect(matchesCard.photos.map((p) => p.id)).toEqual(['dph_pub1', 'dph_mat1'])

    const normalizedMatches = normalizeDatingCard({ ...discoverCard, visibility: 'matches', photos: profile.photos })
    expect(normalizedMatches.photos.map((p) => p.id)).toEqual(['dph_pub1', 'dph_mat1'])
    // A discoverable card can never smuggle non-public photos through normalization.
    const normalizedDiscover = normalizeDatingCard({ ...discoverCard, photos: profile.photos })
    expect(normalizedDiscover.photos.map((p) => p.id)).toEqual(['dph_pub1'])
  })
})

describe('Dating state schema normalization / future migrations', () => {
  it('fills safe defaults, drops unknown fields and skips malformed matches/reports/appeals/photos', () => {
    const partial = normalizePrivateState({
      v: 1,
      schemaVersion: 1,
      unknownLegacyField: { shouldBeDropped: true },
      profileId: 'dp_migrate1',
      profile: {
        v: 1,
        type: 'dating-private-profile',
        profileId: 'dp_migrate1',
        displayName: '  Migrated   Name ',
        dateOfBirth: '1990-04-02',
        age: 36,
        ageProof: AGE_PROOF,
        visibility: 'bogus-visibility',
        photos: [photoEntry('dph_ok', 'public'), { id: 'bad!', blobRef: {} }],
        createdAt: NOW,
        updatedAt: NOW,
      },
      preferences: { ageMin: 12, ageMax: 5, interestMode: 'weird', unknown: true },
      settings: { showIncomingLikes: 'unknown', notifyMessages: false },
      liked: [alicePk, alicePk, 'not-a-key'],
      passed: ['bad', bobPk],
      blocked: ['bad', carolPk],
      matches: [
        { matchId: 'match_ok', peerPubkey: bobPk, matchedAt: 1000, status: 'active', keyEpoch: 9999 },
        { matchId: 'bad id!', peerPubkey: bobPk },
        { matchId: 'match_ok', peerPubkey: carolPk },
      ],
      reports: [
        { reportId: 'drep_ok', targetPubkey: bobPk, category: 'spam', createdAt: 10 },
        { reportId: 'drep_bad', targetPubkey: bobPk, category: 'nonsense', createdAt: 10 },
      ],
      appeals: [
        { appealId: 'dapp_ok', targetDecisionEventId: 'a'.repeat(64), createdAt: 20 },
        { appealId: 'dapp_bad', targetDecisionEventId: 'short', createdAt: 20 },
      ],
    })
    expect(partial.schemaVersion).toBe(1)
    expect(partial.profile?.displayName).toBe('Migrated Name')
    expect(partial.profile?.visibility).toBe('discoverable')
    expect(partial.profile?.photos.map((p) => p.id)).toEqual(['dph_ok'])
    expect(partial.profile?.fieldVisibility.personalInfo).toBe(false)
    expect(partial.preferences.ageMin).toBe(18)
    expect(partial.preferences.ageMax).toBe(18)
    expect(partial.preferences.interestMode).toBe('any')
    expect('showIncomingLikes' in partial.settings).toBe(false)
    expect(partial.settings.notifyMessages).toBe(false)
    expect(partial.liked).toEqual([alicePk])
    expect(partial.passed).toEqual([bobPk])
    expect(partial.blocked).toEqual([carolPk])
    expect(partial.matches).toHaveLength(1)
    expect(partial.matches[0]).toMatchObject({ matchId: 'match_ok', peerPubkey: bobPk, keyEpoch: 1000, status: 'active' })
    expect(partial.reports.map((r) => r.reportId)).toEqual(['drep_ok'])
    expect(partial.appeals.map((a) => a.appealId)).toEqual(['dapp_ok'])
    expect(JSON.stringify(partial)).not.toContain('shouldBeDropped')
    // Empty / corrupt state yields a usable v1 default state.
    const empty = normalizePrivateState({ profile: { bad: true }, preferences: null })
    expect(empty.profile).toBeNull()
    expect(empty.preferences.ageMin).toBe(18)
    expect('showIncomingLikes' in empty.settings).toBe(false)
  })
})

describe('Dating Love withdrawal protocol and legacy state migration', () => {
  it('rejects legacy unilateral like/unlike and unknown future letters', () => {
    expect(() =>
      normalizeDatingLetter({
        v: 1,
        type: 'dating-envelope',
        kind: 'unlike',
        unlikeId: 'dunlike_abc123',
        likeId: 'dlike_abc123',
        fromPubkey: alicePk,
        toPubkey: bobPk,
        createdAt: NOW,
      }),
    ).toThrow(ProtocolError)
    expect(() =>
      normalizeDatingLetter({
        v: 1,
        type: 'dating-envelope',
        kind: 'some-future-letter',
        fromPubkey: alicePk,
        toPubkey: bobPk,
        createdAt: NOW,
      }),
    ).toThrow(ProtocolError)
  })

  it('migrates legacy liked pubkeys into stable outgoing Love records', () => {
    const migrated = normalizePrivateState({ liked: [bobPk, carolPk, bobPk], updatedAt: 1234 })
    expect(migrated.liked).toEqual([bobPk, carolPk])
    expect(migrated.outgoingLikes).toHaveLength(2)
    expect(migrated.outgoingLikes.find((r) => r.peerPubkey === bobPk)).toMatchObject({
      likeId: legacyOutgoingLikeId(bobPk),
      status: 'active',
      peerPubkey: bobPk,
    })
    expect(migrated.outgoingLikes.every((r) => r.status === 'active')).toBe(true)
  })

  it('keeps withdrawn legacy Loves withdrawn even when an old liked list is still present', () => {
    const legacyId = legacyOutgoingLikeId(bobPk)
    const state = normalizePrivateState({
      liked: [bobPk],
      outgoingLikes: [
        { likeId: legacyId, peerPubkey: bobPk, sentAt: 100, status: 'withdrawn', withdrawnAt: 200, unlikeId: 'dunlike_old1' },
      ],
    })
    expect(state.liked).toEqual([])
    expect(state.outgoingLikes).toHaveLength(1)
    expect(state.outgoingLikes[0]).toMatchObject({ likeId: legacyId, status: 'withdrawn', unlikeId: 'dunlike_old1' })
  })

  it('deduplicates active outgoing Loves per peer keeping the newest record', () => {
    const state = normalizePrivateState({
      outgoingLikes: [
        { likeId: 'dlike_old111', peerPubkey: bobPk, sentAt: 100, status: 'active' },
        { likeId: 'dlike_new222', peerPubkey: bobPk, sentAt: 200, status: 'active' },
        { likeId: 'dlike_bad id', peerPubkey: carolPk, sentAt: 300, status: 'active' },
      ],
    })
    expect(state.liked).toEqual([bobPk])
    expect(state.outgoingLikes.find((r) => r.likeId === 'dlike_old111')?.status).toBe('withdrawn')
    expect(state.outgoingLikes.find((r) => r.likeId === 'dlike_new222')?.status).toBe('active')
  })

  it('drops legacy incoming Love state and validates private matching session state', () => {
    const blind = bytesToB64(new Uint8Array(32).fill(1))
    const token = bytesToB64(new Uint8Array(64).fill(2))
    const now = Date.now()
    const state = normalizePrivateState({
      incomingLikeTombstones: [
        { likeId: 'dlike_x1', peerPubkey: bobPk, withdrawnAt: 50, unlikeId: 'dunlike_x1' },
      ],
      pendingPsiSessions: [
        {
          sessionId: 'dpsi_valid1',
          peerPubkey: bobPk,
          likeId: 'dlike_secret1',
          sessionPrivateKey: '11'.repeat(32),
          sessionPubkey: alicePk,
          replyPubkey: alicePk,
          blindB64: blind,
          requestHash: '22'.repeat(32),
          createdAt: now,
          expiresAt: now + 60_000,
        },
        {
          sessionId: 'dpsi_expired',
          peerPubkey: bobPk,
          likeId: 'dlike_secret2',
          sessionPrivateKey: '11'.repeat(32),
          sessionPubkey: alicePk,
          replyPubkey: alicePk,
          blindB64: blind,
          requestHash: '22'.repeat(32),
          createdAt: now - 120_000,
          expiresAt: now - 60_000,
        },
        { sessionId: 'bad id!', peerPubkey: bobPk },
      ],
      pendingMatchConfirmations: [
        {
          peerPubkey: bobPk,
          matchId: 'match_confirm1',
          sessionId: 'dpsi_valid1',
          tokenB64: token,
          createdAt: now,
          expiresAt: now + 60_000,
        },
        { peerPubkey: bobPk, matchId: 'bad', tokenB64: 'not-a-token' },
      ],
    })
    expect('incomingLikeTombstones' in state).toBe(false)
    expect(state.pendingPsiSessions).toHaveLength(1)
    expect(state.pendingPsiSessions[0].sessionId).toBe('dpsi_valid1')
    expect(state.pendingMatchConfirmations).toHaveLength(1)
    expect(state.pendingMatchConfirmations[0].matchId).toBe('match_confirm1')
  })
})

describe('Dating discovery preferences and compatibility', () => {
  const viewerProfile = baseProfile()
  const viewer = { profile: viewerProfile, preferences: defaultDatingPreferences() }

  it('applies search, age, location, language, hobby, lifestyle and interest modes', () => {
    const card = makeCard({
      displayName: 'Bob Builder',
      age: 34,
      locationLabel: 'Lisbon, Portugal',
      interests: ['music', 'hiking', 'cooking'],
      hobbies: ['chess', 'cycling'],
      lifestyle: ['active'],
      languages: ['English', 'Portuguese'],
      bio: 'Builds apps and hikes',
    })
    expect(candidateMatchesPreferences(card, viewer)).toBe(true)
    expect(candidateMatchesPreferences(card, viewer, 'hikes apps')).toBe(true)
    expect(candidateMatchesPreferences(card, viewer, 'hikes painting')).toBe(false)

    const prefs = (patch: Partial<ReturnType<typeof defaultDatingPreferences>>) => ({
      profile: viewerProfile,
      preferences: normalizePreferences({ ...defaultDatingPreferences(), ...patch }),
    })
    expect(candidateMatchesPreferences(card, prefs({ ageMin: 35 }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ ageMax: 30 }))).toBe(false)
    expect(candidateMatchesPreferences(makeCard({ age: undefined }), prefs({ ageMin: 25 }))).toBe(false)
    expect(candidateMatchesPreferences(makeCard({ age: undefined }), viewer)).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ locationQuery: 'lisbon' }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ locationQuery: 'berlin' }))).toBe(false)
    expect(candidateMatchesPreferences(makeCard({ locationLabel: undefined }), prefs({ locationQuery: 'berlin' }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ languages: ['Portuguese'] }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ languages: ['French'] }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ hobbies: ['cycling'] }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ hobbies: ['golf'] }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ lifestyle: ['active'] }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ lifestyle: ['vegan'] }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ interests: ['music'], interestMode: 'any' }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ interests: ['music', 'painting'], interestMode: 'all' }))).toBe(false)
    expect(candidateMatchesPreferences(card, prefs({ interests: ['music', 'hiking', 'painting'], interestMode: 'atLeast', minSharedInterests: 2 }))).toBe(true)
    expect(candidateMatchesPreferences(card, prefs({ interests: ['music', 'hiking', 'painting'], interestMode: 'atLeast', minSharedInterests: 3 }))).toBe(false)
  })

  it('applies coarse geographic distance filtering through haversine distance', () => {
    const near = makeCard({ location: { lat: 52.6, lng: 13.5, precision: 'coarse' } })
    const far = makeCard({ location: { lat: 38.7, lng: -9.1, precision: 'coarse' } })
    const geoViewer = {
      profile: viewerProfile,
      preferences: normalizePreferences({ ...defaultDatingPreferences(), useGeo: true, maxDistanceKm: 100 }),
    }
    expect(candidateMatchesPreferences(near, geoViewer)).toBe(true)
    expect(candidateMatchesPreferences(far, geoViewer)).toBe(false)
    // Without a coarse viewer location, geo filtering refuses to guess.
    const noLocation = {
      profile: null,
      preferences: geoViewer.preferences,
    }
    expect(candidateMatchesPreferences(near, noLocation)).toBe(false)
    expect(candidateMatchesPreferences(makeCard(), geoViewer)).toBe(false)
  })

  it('computes an explainable shared-trait compatibility score', () => {
    const card = makeCard({
      interests: ['music', 'hiking', 'cooking'],
      hobbies: ['chess'],
      lifestyle: ['active'],
      languages: ['English'],
      location: { lat: 52.6, lng: 13.5, precision: 'coarse' },
    })
    const result = computeDatingCompatibility(
      { profile: viewerProfile, preferences: normalizePreferences(defaultDatingPreferences()) },
      card,
    )
    expect(result.sharedInterests).toEqual(['music', 'hiking'])
    expect(result.sharedHobbies).toEqual(['chess'])
    expect(result.sharedLifestyle).toEqual(['active'])
    expect(result.sharedLanguages).toEqual(['English'])
    expect(result.factors.find((f) => f.key === 'interests')?.points).toBe(28)
    expect(result.factors.find((f) => f.key === 'location')?.points).toBe(8)
    expect(result.score).toBe(28 + 10 + 8 + 8 + 8)
    expect(compatibilitySummary(result)).toContain('not a scientific or psychological assessment')
    const empty = computeDatingCompatibility({ profile: null, preferences: defaultDatingPreferences() }, makeCard())
    expect(empty.score).toBe(0)
    expect(compatibilitySummary(empty)).toContain('No shared traits listed yet')
  })
})

describe('Dating cryptography: directory, self state, match keys and encrypted blobs', () => {
  it('encrypts directory cards per hashtag and authenticates tampering', async () => {
    const encrypted = await encryptDirectoryJson('nostr-webrtc', { type: 'dating-card', displayName: 'Alice' })
    expect(encrypted).not.toContain('Alice')
    await expect(decryptDirectoryJson('nostr-webrtc', encrypted)).resolves.toEqual({ type: 'dating-card', displayName: 'Alice' })
    await expect(decryptDirectoryJson('other-hashtag', encrypted)).rejects.toThrow()
    const parsed = JSON.parse(encrypted)
    const tampered = JSON.stringify({ ...parsed, ct: bytesToB64(new Uint8Array([1, 2, 3])) })
    await expect(decryptDirectoryJson('nostr-webrtc', tampered)).rejects.toThrow()
    await expect(decryptDirectoryJson('nostr-webrtc', 'not json')).rejects.toThrow('Malformed')
  })

  it('encrypts AES-GCM JSON with AAD binding and rejects wrong key/AAD', async () => {
    const box = await encryptDatingJson(KEY1, { secret: 'hello' }, 'aad-1')
    await expect(decryptDatingJson(KEY1, box, 'aad-1')).resolves.toEqual({ secret: 'hello' })
    await expect(decryptDatingJson(KEY1, box, 'aad-2')).rejects.toThrow()
    await expect(decryptDatingJson(KEY2, box, 'aad-1')).rejects.toThrow()
  })

  it('encrypts self state with NIP-44 and isolates it to the owner identity', () => {
    const fake = (sk: Uint8Array, pk: string): NostrService =>
      ({
        pubkey: { value: pk },
        encryptDm44: (peer: string, plaintext: string) => nip44.encrypt(plaintext, nip44.getConversationKey(sk, peer)),
        decryptDm44: (peer: string, content: string) => nip44.decrypt(content, nip44.getConversationKey(sk, peer)),
      }) as unknown as NostrService
    const aliceNostr = fake(aliceSk, alicePk)
    const bobNostr = fake(bobSk, bobPk)
    const content = encryptSelfJson(aliceNostr, { likes: ['bob'], profile: { displayName: 'Alice' } })
    expect(content).not.toContain('displayName')
    expect(decryptSelfJson(aliceNostr, content)).toEqual({ likes: ['bob'], profile: { displayName: 'Alice' } })
    expect(() => decryptSelfJson(bobNostr, content)).toThrow()
    expect(() => decryptSelfJson(aliceNostr, JSON.stringify({ v: 1, type: 'wrong', ciphertext: 'x' }))).toThrow('Not a Dating self-encrypted state')
  })

  it('derives deterministic, isolated match IDs and per-epoch match keys', async () => {
    const idAB = deriveMatchId(alicePk, bobPk)
    expect(idAB).toBe(deriveMatchId(bobPk, alicePk))
    expect(idAB).not.toBe(deriveMatchId(alicePk, carolPk))
    expect(idAB).toMatch(/^match_[0-9a-f]{48}$/)

    const convAB = nip44.getConversationKey(aliceSk, bobPk)
    const convBA = nip44.getConversationKey(bobSk, alicePk)
    const convAC = nip44.getConversationKey(aliceSk, carolPk)
    expect(deriveMatchKeyB64(convAB, idAB, 1)).not.toBe(deriveMatchKeyB64(convAB, idAB, 2))
    expect(deriveMatchKeyB64(convAB, idAB, 1)).not.toBe(deriveMatchKeyB64(convAC, idAB, 1))

    const box = await encryptMatchBox(convAB, idAB, 1, { text: 'secret match message' })
    expect(box.ct).not.toContain('secret')
    await expect(decryptMatchBox(convBA, idAB, 1, box)).resolves.toEqual({ text: 'secret match message' })
    // Non-participant cannot decrypt, and key rotation invalidates old epoch key use.
    await expect(decryptMatchBox(convAC, idAB, 1, box)).rejects.toThrow()
    await expect(decryptMatchBox(convBA, idAB, 2, box)).rejects.toThrow()
    await expect(decryptMatchBox(convBA, deriveMatchId(alicePk, carolPk), 1, box)).rejects.toThrow()
  })

  it('chunks encrypted blobs and verifies integrity on reassembly', async () => {
    const big = { v: 1, type: 'dating-photo-blob', previewDataUrl: `data:image/webp;base64,${'A'.repeat(120_000)}`, thumbDataUrl: 'x' }
    const blob = await encryptDatingBlob(KEY1, big, 'blob-aad')
    expect(blob.parts.length).toBeGreaterThan(1)
    expect(blob.parts.join('')).not.toContain('previewDataUrl')
    const ref = { iv: blob.iv, sha256: blob.sha256, ciphertextSize: blob.ciphertextSize }
    await expect(decryptDatingBlob(KEY1, ref, blob.parts, 'blob-aad')).resolves.toEqual(big)
    await expect(decryptDatingBlob(KEY1, ref, blob.parts, 'wrong-aad')).rejects.toThrow()
    const tamperedParts = [...blob.parts]
    tamperedParts[0] = tamperedParts[0].slice(0, -4) + (tamperedParts[0].endsWith('AAAA') ? 'BBBB' : 'AAAA')
    await expect(decryptDatingBlob(KEY1, ref, tamperedParts, 'blob-aad')).rejects.toThrow()
    await expect(decryptDatingBlob(KEY1, { ...ref, sha256: '0'.repeat(64) }, blob.parts, 'blob-aad')).rejects.toThrow('integrity')
  })
})

describe('Dating media validation and coarse location', () => {
  it('detects supported image magic bytes and rejects SVG/mismatched/non-image uploads', async () => {
    expect(detectImageMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(detectImageMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(detectImageMimeFromBytes(new TextEncoder().encode('GIF89a'))).toBe('image/gif')
    expect(detectImageMimeFromBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp')
    expect(detectImageMimeFromBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0])
    const png = new File([pngBytes], 'pic.png', { type: 'image/png' })
    await expect(validateDatingImageFile(png)).resolves.toBe('image/png')
    const fakePng = new File([new TextEncoder().encode('<svg></svg>')], 'fake.png', { type: 'image/png' })
    await expect(validateDatingImageFile(fakePng)).rejects.toThrow('do not match')
    const svg = new File([new TextEncoder().encode('<svg/>')], 'x.svg', { type: 'image/svg+xml' })
    await expect(validateDatingImageFile(svg)).rejects.toThrow('Only JPEG, PNG, WebP or GIF')
    const empty = new File([], 'empty.png', { type: 'image/png' })
    await expect(validateDatingImageFile(empty)).rejects.toThrow('empty')
    const huge = new File([new Uint8Array(64)], 'big.png', { type: 'image/png' })
    await expect(validateDatingImageFile(huge, 32)).rejects.toThrow('too large')
  })

  it('coarsens coordinates and validates bounds', () => {
    expect(coarsenGeo(52.5200066, 13.404954, 1)).toEqual({ lat: 52.5, lng: 13.4, precision: 'coarse' })
    expect(coarsenGeo(52.5200066, 13.404954, 0)).toEqual({ lat: 53, lng: 13, precision: 'coarse' })
    expect(coarsenGeo(NaN, 13)).toBeNull()
    expect(coarsenGeo(91, 0)).toBeNull()
    expect(coarsenGeo(0, 181)).toBeNull()
  })
})

describe('Dating governance, moderation reducer, enforcement and appeals', () => {
  const ROOT = 'a'.repeat(64)
  const MOD_A = 'b'.repeat(64)
  const MOD_B = 'c'.repeat(64)
  const TARGET = 'd'.repeat(64)
  const roots = [ROOT]

  function govRecord(overrides: Partial<DatingGovernanceEventRecord> = {}): DatingGovernanceEventRecord {
    const payload = overrides.payload ?? {
      v: 1,
      type: 'dating-governance',
      moderators: [
        { pubkey: MOD_A, addedAt: 1000, removedAt: 5000 },
        { pubkey: MOD_B, addedAt: 2000, removedAt: null },
      ],
      updatedAt: 2000,
      sequence: 2,
    }
    return {
      eventId: '1'.repeat(64),
      signerPubkey: ROOT,
      eventCreatedAtSec: 10,
      ...overrides,
      payload,
    }
  }

  function actionRecord(
    n: number,
    signer: string,
    payload: Record<string, unknown>,
    createdAt: number,
  ) {
    return {
      eventId: n.toString(16).padStart(64, '0'),
      eventCreatedAtSec: Math.floor(createdAt / 1000),
      signerPubkey: signer,
      payload: normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        actorPubkey: signer,
        createdAt,
        reason: 'moderation reason',
        policy: 'policy-v1',
        ...payload,
      }),
    }
  }

  it('normalizes roots, validates governance and resolves moderator membership at timestamps', () => {
    expect(normalizeGovernanceRoots(` ${ROOT.toUpperCase()}, invalid, ${MOD_A} \n ${ROOT}`)).toEqual([ROOT, MOD_A])
    const record = govRecord()
    expect(validateGovernanceRecord(record, roots)).toEqual({ valid: true, error: '' })
    expect(validateGovernanceRecord(record, [])).toMatchObject({ valid: false })
    expect(validateGovernanceRecord({ ...record, signerPubkey: MOD_A }, roots)).toMatchObject({
      valid: false,
      error: 'Governance event is not signed by a configured governance root',
    })
    expect(validateGovernanceRecord({ ...record, eventId: 'bad' }, roots).valid).toBe(false)
    expect(
      validateGovernanceRecord(
        { ...record, payload: { ...record.payload, moderators: [{ pubkey: 'bad', addedAt: 1, removedAt: null }] } },
        roots,
      ).valid,
    ).toBe(false)
    expect(
      validateGovernanceRecord(
        { ...record, payload: { ...record.payload, moderators: [{ pubkey: MOD_A, addedAt: 1000, removedAt: 500 }] } },
        roots,
      ).valid,
    ).toBe(false)

    expect(isModeratorAt(record.payload, roots, ROOT, 0)).toBe(true)
    expect(isModeratorAt(record.payload, roots, MOD_A, 999)).toBe(false)
    expect(isModeratorAt(record.payload, roots, MOD_A, 1000)).toBe(true)
    expect(isModeratorAt(record.payload, roots, MOD_A, 4999)).toBe(true)
    expect(isModeratorAt(record.payload, roots, MOD_A, 5000)).toBe(false)
    expect(moderatorsAt(record.payload, roots, 1500)).toEqual([ROOT, MOD_A].sort())
    expect(moderatorsAt(record.payload, roots, 2500)).toEqual([ROOT, MOD_A, MOD_B].sort())
    expect(moderationRecipients(record.payload, roots)).toEqual([ROOT, MOD_B].sort())

    const older = govRecord({ eventId: '2'.repeat(64), payload: { ...record.payload, sequence: 1 } })
    const sameSeqNewer = govRecord({
      eventId: '3'.repeat(64),
      eventCreatedAtSec: 20,
      payload: { ...record.payload, updatedAt: 3000 },
    })
    const nonRoot = govRecord({ eventId: '4'.repeat(64), signerPubkey: MOD_A, payload: { ...record.payload, sequence: 99 } })
    expect(pickLatestGovernance([older, record, sameSeqNewer, nonRoot], roots)?.eventId).toBe('3'.repeat(64))

    const added = addModeratorToGovernance(record.payload, roots, TARGET, 6000)
    expect(added.sequence).toBe(3)
    expect(added.moderators.some((m) => m.pubkey === TARGET && m.addedAt === 6000 && m.removedAt === null)).toBe(true)
    expect(addModeratorToGovernance(added, roots, TARGET, 7000).sequence).toBe(3)
    expect(() => addModeratorToGovernance(added, roots, 'bad', 7000)).toThrow('valid moderator')
    const removed = removeModeratorFromGovernance(added, roots, TARGET, 8000)
    expect(removed.moderators.find((m) => m.pubkey === TARGET)?.removedAt).toBe(8000)
    expect(() => removeModeratorFromGovernance(removed, roots, TARGET, 9000)).toThrow('not an active')
    expect(() => removeModeratorFromGovernance(added, roots, ROOT, 9000)).toThrow('Governance root moderators cannot be removed')
    const readded = addModeratorToGovernance(removed, roots, TARGET, 10000)
    expect(readded.moderators.find((m) => m.pubkey === TARGET)).toMatchObject({ addedAt: 10000, removedAt: null })
  })

  it('authorizes moderation actions against the governance snapshot at action time', () => {
    const governance = govRecord().payload
    const state = createDatingModerationState()
    registerReport(state, { reportId: 'drep_1', createdAt: 1000, targetPubkey: TARGET })

    const unknown = actionRecord(1, TARGET, { action: 'warning', reportId: 'drep_1', targetPubkey: TARGET }, 3000)
    expect(applyModerationAction(state, unknown, governance, roots)).toMatchObject({ applied: false, error: 'Signer was not an active Dating moderator at action time' })
    // MOD_A was removed at 5000, so an action created at 6000 is rejected.
    const stale = actionRecord(2, MOD_A, { action: 'assign', reportId: 'drep_1', assignedModeratorPubkey: MOD_A }, 6000)
    expect(applyModerationAction(state, stale, governance, roots)).toMatchObject({ applied: false, error: 'Signer was not an active Dating moderator at action time' })
    // But the same moderator's action sent while active (timestamp 4000) is accepted.
    const valid = actionRecord(3, MOD_A, { action: 'assign', reportId: 'drep_1', assignedModeratorPubkey: MOD_A }, 4000)
    expect(applyModerationAction(state, valid, governance, roots)).toEqual({ applied: true, error: '' })
    expect(state.reports.drep_1).toMatchObject({ status: 'under_review', assignedModeratorPubkey: MOD_A })
    // Replaying the same event is rejected.
    expect(applyModerationAction(state, valid, governance, roots)).toMatchObject({ applied: false, error: 'Duplicate moderation action' })
    // A payload timestamp that contradicts the signed event time is rejected (prevents trivial backdating mismatch).
    const mismatchedTime = {
      ...actionRecord(6, ROOT, { action: 'request-info', reportId: 'drep_1' }, 4000),
      eventCreatedAtSec: 3999 - 3600,
    }
    expect(applyModerationAction(state, mismatchedTime, governance, roots)).toMatchObject({ applied: false, error: 'Action timestamp does not match signed event time' })
    // Actor mismatch is rejected even if governance allows the claimed actor.
    const mismatch = { ...actionRecord(4, MOD_B, { action: 'request-info', reportId: 'drep_1' }, 3000), payload: { ...actionRecord(4, MOD_B, { action: 'request-info', reportId: 'drep_1' }, 3000).payload, actorPubkey: ROOT } }
    expect(applyModerationAction(state, mismatch, governance, roots)).toMatchObject({ applied: false, error: 'Action actor does not match signer' })
    // Assignment target must be an active moderator.
    const badAssign = actionRecord(5, ROOT, { action: 'assign', reportId: 'drep_1', assignedModeratorPubkey: MOD_A }, 6000)
    expect(applyModerationAction(state, badAssign, governance, roots)).toMatchObject({ applied: false, error: 'Assigned moderator is not active' })
  })

  it('tracks report statuses, warnings, temporary suspensions, restrictions and permanent removals', () => {
    const governance = null
    const state = createDatingModerationState()
    registerReport(state, { reportId: 'drep_1', createdAt: 1000, targetPubkey: TARGET })
    registerReport(state, { reportId: 'drep_2', createdAt: 1000, targetPubkey: TARGET })
    registerReport(state, { reportId: 'drep_3', createdAt: 1000, targetPubkey: TARGET })
    registerReport(state, { reportId: 'drep_4', createdAt: 1000, targetPubkey: TARGET })
    registerReport(state, { reportId: 'drep_5', createdAt: 1000, targetPubkey: TARGET })
    const t0 = Date.UTC(2026, 0, 1)
    const warn = actionRecord(10, ROOT, { action: 'warning', reportId: 'drep_1', targetPubkey: TARGET }, t0)
    const suspend = actionRecord(11, ROOT, { action: 'suspend', reportId: 'drep_2', targetPubkey: TARGET, durationHours: 24 }, t0 + 1000)
    const restrict = actionRecord(12, ROOT, { action: 'restrict', reportId: 'drep_3', targetPubkey: TARGET, durationHours: 48 }, t0 + 2000)
    const dismiss = actionRecord(13, ROOT, { action: 'dismiss', reportId: 'drep_4' }, t0 + 3000)
    const remove = actionRecord(14, ROOT, { action: 'remove', reportId: 'drep_5', targetPubkey: TARGET }, t0 + 4000)
    for (const rec of [warn, suspend, restrict, dismiss, remove]) {
      expect(applyModerationAction(state, rec, governance, roots).applied).toBe(true)
    }
    expect(state.reports.drep_1.status).toBe('resolved_warning_issued')
    expect(state.reports.drep_2.status).toBe('resolved_temporary_suspension')
    expect(state.reports.drep_4.status).toBe('resolved_no_violation')
    expect(state.reports.drep_5.status).toBe('resolved_profile_removed')
    expect(state.actions).toHaveLength(5)

    const t = t0 + 5000
    const enforcement = enforcementForPubkey(state, TARGET, t)
    expect(enforcement.warningCount).toBe(1)
    expect(enforcement.suspended).toBe(true)
    expect(enforcement.suspensionExpiresAt).toBe(t0 + 1000 + 24 * 3_600_000)
    expect(enforcement.restricted).toBe(true)
    expect(enforcement.restrictionExpiresAt).toBe(t0 + 2000 + 48 * 3_600_000)
    expect(enforcement.removed).toBe(true)
    expect(isDatingInteractionBlocked(enforcement)).toBe(true)
    expect(enforcement.blockingReason).toBe('Dating profile was removed by moderation')
    // Suspension expires automatically from signed expiresAt.
    const afterSuspendExpiry = enforcementForPubkey(state, TARGET, t0 + 1000 + 24 * 3_600_000 + 1)
    expect(afterSuspendExpiry.suspended).toBe(false)
    expect(afterSuspendExpiry.restricted).toBe(true)
    const afterRestrictExpiry = enforcementForPubkey(state, TARGET, t0 + 2000 + 48 * 3_600_000 + 1)
    expect(afterRestrictExpiry.restricted).toBe(false)
    expect(afterRestrictExpiry.removed).toBe(true)
    expect(enforcementForPubkey(state, MOD_A, t).removed).toBe(false)

    // Reopen moves a report back into review without erasing history.
    const reopen = actionRecord(15, ROOT, { action: 'reopen', reportId: 'drep_4' }, t0 + 6000)
    expect(applyModerationAction(state, reopen, governance, roots).applied).toBe(true)
    expect(state.reports.drep_4.status).toBe('under_review')
    expect(state.reports.drep_4.actions).toHaveLength(2)
  })

  it('handles appeals safely: different reviewer, upheld/modified/overturned outcomes and duplicate prevention', () => {
    const governance = govRecord({
      payload: {
        v: 1,
        type: 'dating-governance',
        moderators: [{ pubkey: MOD_A, addedAt: 0, removedAt: null }],
        updatedAt: 1,
        sequence: 1,
      },
    }).payload
    const state = createDatingModerationState()
    const t0 = Date.UTC(2026, 0, 1)
    registerReport(state, { reportId: 'drep_1', createdAt: t0, targetPubkey: TARGET })
    const suspend = actionRecord(20, ROOT, { action: 'suspend', reportId: 'drep_1', targetPubkey: TARGET, durationHours: 72 }, t0)
    expect(applyModerationAction(state, suspend, governance, roots).applied).toBe(true)
    registerAppeal(state, {
      appealId: 'dapp_1',
      appellantPubkey: TARGET,
      targetDecisionEventId: suspend.eventId,
      createdAt: t0 + 1000,
    })
    expect(state.reports.drep_1.appealIds).toEqual(['dapp_1'])

    const claim = actionRecord(21, MOD_A, { action: 'appeal-claim', appealId: 'dapp_1', reportId: 'drep_1', targetPubkey: TARGET }, t0 + 2000)
    expect(applyModerationAction(state, claim, governance, roots).applied).toBe(true)
    expect(state.appeals.dapp_1.status).toBe('under_review')
    expect(state.appeals.dapp_1.assignedModeratorPubkey).toBe(MOD_A)

    // Original moderator cannot decide while another active moderator exists.
    const selfReview = actionRecord(
      22,
      ROOT,
      {
        action: 'appeal-decision',
        appealId: 'dapp_1',
        reportId: 'drep_1',
        targetPubkey: TARGET,
        targetDecisionEventId: suspend.eventId,
        decision: 'overturned',
      },
      t0 + 3000,
    )
    expect(applyModerationAction(state, selfReview, governance, roots)).toMatchObject({
      applied: false,
      error: 'Another moderator must review this appeal',
    })

    const modifiedExpiry = t0 + 5 * 3_600_000
    const modify = actionRecord(
      23,
      MOD_A,
      {
        action: 'appeal-decision',
        appealId: 'dapp_1',
        reportId: 'drep_1',
        targetPubkey: TARGET,
        targetDecisionEventId: suspend.eventId,
        decision: 'modified',
        expiresAt: modifiedExpiry,
      },
      t0 + 4000,
    )
    expect(applyModerationAction(state, modify, governance, roots).applied).toBe(true)
    expect(state.appeals.dapp_1).toMatchObject({
      status: 'decided',
      outcome: 'modified',
      reviewerPubkey: MOD_A,
      decidedAt: t0 + 4000,
    })
    expect(state.decisions[suspend.eventId].modifiedExpiresAt).toBe(modifiedExpiry)
    expect(state.decisions[suspend.eventId].overturnedBy).toBeUndefined()
    expect(enforcementForPubkey(state, TARGET, t0 + 4 * 3_600_000).suspended).toBe(true)
    expect(enforcementForPubkey(state, TARGET, t0 + 4 * 3_600_000).suspensionExpiresAt).toBe(modifiedExpiry)
    expect(enforcementForPubkey(state, TARGET, modifiedExpiry + 1).suspended).toBe(false)

    // A decided appeal cannot be decided again.
    const again = actionRecord(
      24,
      MOD_A,
      {
        action: 'appeal-decision',
        appealId: 'dapp_1',
        reportId: 'drep_1',
        targetPubkey: TARGET,
        targetDecisionEventId: suspend.eventId,
        decision: 'overturned',
      },
      t0 + 5000,
    )
    expect(applyModerationAction(state, again, governance, roots)).toMatchObject({ applied: false, error: 'Appeal has already been decided' })

    // A fresh decision with an upheld appeal remains enforced.
    const OTHER_TARGET = 'e'.repeat(64)
    const warning = actionRecord(25, MOD_A, { action: 'remove', reportId: 'drep_1', targetPubkey: OTHER_TARGET }, t0 + 6000)
    expect(applyModerationAction(state, warning, governance, roots).applied).toBe(true)
    registerAppeal(state, {
      appealId: 'dapp_2',
      appellantPubkey: OTHER_TARGET,
      targetDecisionEventId: warning.eventId,
      createdAt: t0 + 7000,
    })
    const upheld = actionRecord(
      26,
      ROOT,
      {
        action: 'appeal-decision',
        appealId: 'dapp_2',
        reportId: 'drep_1',
        targetPubkey: OTHER_TARGET,
        targetDecisionEventId: warning.eventId,
        decision: 'upheld',
      },
      t0 + 8000,
    )
    expect(applyModerationAction(state, upheld, governance, roots).applied).toBe(true)
    expect(enforcementForPubkey(state, OTHER_TARGET, t0 + 9000).removed).toBe(true)

    // A fresh decision overturned by another moderator lifts enforcement but preserves history.
    const second = actionRecord(27, ROOT, { action: 'remove', reportId: 'drep_1', targetPubkey: TARGET }, t0 + 10000)
    expect(applyModerationAction(state, second, governance, roots).applied).toBe(true)
    registerAppeal(state, {
      appealId: 'dapp_3',
      appellantPubkey: TARGET,
      targetDecisionEventId: second.eventId,
      createdAt: t0 + 11000,
    })
    const overturn = actionRecord(
      28,
      MOD_A,
      {
        action: 'appeal-decision',
        appealId: 'dapp_3',
        reportId: 'drep_1',
        targetPubkey: TARGET,
        targetDecisionEventId: second.eventId,
        decision: 'overturned',
      },
      t0 + 12000,
    )
    expect(applyModerationAction(state, overturn, governance, roots).applied).toBe(true)
    expect(state.decisions[second.eventId].overturnedBy).toMatchObject({ appealId: 'dapp_3', decision: 'overturned' })
    expect(enforcementForPubkey(state, TARGET, t0 + 13000).removed).toBe(false)

    // When only one moderator exists, that moderator may review the appeal.
    const soloState = createDatingModerationState()
    const soloRoots = [ROOT]
    registerReport(soloState, { reportId: 'drep_9', createdAt: t0, targetPubkey: TARGET })
    const soloSuspension = actionRecord(30, ROOT, { action: 'suspend', reportId: 'drep_9', targetPubkey: TARGET, durationHours: 24 }, t0)
    expect(applyModerationAction(soloState, soloSuspension, null, soloRoots).applied).toBe(true)
    registerAppeal(soloState, {
      appealId: 'dapp_9',
      appellantPubkey: TARGET,
      targetDecisionEventId: soloSuspension.eventId,
      createdAt: t0 + 100,
    })
    const soloDecision = actionRecord(
      31,
      ROOT,
      {
        action: 'appeal-decision',
        appealId: 'dapp_9',
        reportId: 'drep_9',
        targetPubkey: TARGET,
        targetDecisionEventId: soloSuspension.eventId,
        decision: 'overturned',
      },
      t0 + 200,
    )
    expect(applyModerationAction(soloState, soloDecision, null, soloRoots).applied).toBe(true)
    expect(enforcementForPubkey(soloState, TARGET, t0 + 300).suspended).toBe(false)
  })

  it('rejects invalid appeal decisions and appeal claims for unknown or decided appeals', () => {
    const governance = {
      v: 1 as const,
      type: 'dating-governance' as const,
      moderators: [
        { pubkey: MOD_A, addedAt: 0, removedAt: null },
        { pubkey: MOD_B, addedAt: 0, removedAt: null },
      ],
      updatedAt: 1,
      sequence: 1,
    }
    const state = createDatingModerationState()
    const t0 = Date.UTC(2026, 0, 1)
    registerReport(state, { reportId: 'drep_1', createdAt: t0, targetPubkey: TARGET })
    const remove = actionRecord(40, MOD_A, { action: 'remove', reportId: 'drep_1', targetPubkey: TARGET }, t0)
    expect(applyModerationAction(state, remove, governance, roots).applied).toBe(true)
    const missingAppeal = actionRecord(
      41,
      MOD_B,
      {
        action: 'appeal-decision',
        appealId: 'dapp_missing',
        reportId: 'drep_1',
        targetPubkey: TARGET,
        targetDecisionEventId: remove.eventId,
        decision: 'overturned',
      },
      t0 + 1000,
    )
    expect(applyModerationAction(state, missingAppeal, governance, roots)).toMatchObject({ applied: false, error: 'Appeal not found for appeal decision' })

    registerAppeal(state, {
      appealId: 'dapp_mismatch',
      appellantPubkey: TARGET,
      targetDecisionEventId: remove.eventId,
      createdAt: t0 + 1500,
    })
    const wrongTarget = actionRecord(
      42,
      MOD_B,
      {
        action: 'appeal-decision',
        appealId: 'dapp_mismatch',
        reportId: 'drep_1',
        targetPubkey: MOD_A,
        targetDecisionEventId: remove.eventId,
        decision: 'overturned',
      },
      t0 + 1600,
    )
    expect(applyModerationAction(state, wrongTarget, governance, roots)).toMatchObject({ applied: false, error: 'Appeal target decision mismatch' })
    const badClaim = actionRecord(43, MOD_B, { action: 'appeal-claim', appealId: 'dapp_unknown' }, t0 + 1700)
    expect(applyModerationAction(state, badClaim, governance, roots).applied).toBe(false)
  })
})
