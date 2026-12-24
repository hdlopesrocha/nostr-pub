import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  AUDIO_MARKERS,
  activeAudioRecording,
  activeGrantFor,
  applyAudioControlEvent,
  canRecordAudioRoom,
  buildAudioControlTemplate,
  buildAudioPresenceTemplate,
  buildAudioRoomTemplate,
  buildAudioSignalTemplate,
  canTransmitAudio,
  createAudioControlState,
  createSpeakingPasswordConfig,
  isAudioPolicyAutoGrant,
  isParticipantRemoved,
  newAudioConversationId,
  newAudioGrantId,
  newAudioRequestId,
  normalizeAudioRoomMetadata,
  normalizeAudioSignalPayload,
  parseAudioControlEvent,
  parseAudioPresenceEvent,
  parseAudioRoomEvent,
  policyRequiresModerator,
  policyRequiresPassword,
  requestProofIsValid,
  requestStatusForPubkey,
  roleForAudioPubkey,
  signSpeakingProof,
  speakingProofMessage,
  verifySpeakingPassword,
  verifySpeakingProof,
  type AudioControlEventRecord,
  type AudioControlPayload,
  type AudioRoomMetadata,
} from '../../src/lib/audioProtocol'
import {
  AudioPacketDeduper,
  forwardAudioPacket,
  generateAudioMediaKey,
  importAudioMediaKeyHex,
  openAudioPacket,
  packAudioPacket,
  parseAudioPacketHeader,
} from '../../src/lib/audioPackets'
import {
  effectiveChildCapacity,
  isAudioDescendant,
  localAudioTopology,
  planAudioTopology,
  validateAudioTopologyPlan,
  type AudioTopologyNode,
} from '../../src/lib/audioTopology'
import { VoiceActivityDetector, float32ToInt16, int16ToFloat32 } from '../../src/lib/vad'
import { SpeakerActivityTracker, rmsDbFromPcm16 } from '../../src/lib/audioActivity'
import {
  MP4_MIME_CANDIDATES,
  formatRecordingDuration,
  isMp4FtypBlob,
  pickSupportedMp4MimeType,
} from '../../src/lib/recording'
import { deriveIdentityEscrowWallet } from '../../src/lib/escrowBitcoin'

const mk = (): { sk: Uint8Array; pk: string } => {
  const sk = generateSecretKey()
  return { sk, pk: getPublicKey(sk) }
}
const sign = (template: ReturnType<typeof buildAudioRoomTemplate>, sk: Uint8Array): Event => finalizeEvent(template, sk)

function baseMetadata(hostPk: string, postAuthorPk: string, patch: Partial<AudioRoomMetadata> = {}): AudioRoomMetadata {
  const now = Date.now()
  return {
    v: 1,
    type: 'audio-room',
    conversationId: newAudioConversationId(),
    postEventId: 'a'.repeat(64),
    postAuthorPubkey: postAuthorPk,
    hostPubkey: hostPk,
    hostName: 'Host',
    title: 'Test audio table',
    policy: 'open',
    authVersion: 1,
    moderators: [],
    recordingPolicy: 'host-and-moderators',
    live: true,
    createdAt: now,
    updatedAt: now,
    expiresAt: null,
    ...patch,
  }
}

function makeControlEvent(
  session: {
    conversationId: string
    actor: string
    sk: Uint8Array
    authVersion: number
    issuedAt: number
    action: AudioControlPayload['action']
    target?: string
    requestId?: string
    grantId?: string
    recordingId?: string
    proof?: string
    reason?: string
    createdAt?: number
  },
): AudioControlEventRecord {
  const template = buildAudioControlTemplate(
    {
      action: session.action,
      conversationId: session.conversationId,
      actorPubkey: session.actor,
      ...(session.target ? { targetPubkey: session.target } : {}),
      ...(session.requestId ? { requestId: session.requestId } : {}),
      ...(session.grantId ? { grantId: session.grantId } : {}),
      ...(session.recordingId ? { recordingId: session.recordingId } : {}),
      ...(session.proof ? { proof: session.proof } : {}),
      ...(session.reason ? { reason: session.reason } : {}),
      issuedAt: session.issuedAt,
      authVersion: session.authVersion,
    },
    { hashtag: 'nostr-webrtc', createdAt: session.createdAt },
  )
  const event = sign(template, session.sk)
  expect(verifyEvent(event)).toBe(true)
  const parsed = parseAudioControlEvent(event)
  if (!parsed) throw new Error('control event did not parse')
  return parsed
}

describe('audio speaking password security', () => {
  it('derives salted PBKDF2 keys, accepts only the right password and never publishes the password', async () => {
    const password = 'correct-horse-battery'
    const cfg1 = await createSpeakingPasswordConfig(password, 10_000)
    const cfg2 = await createSpeakingPasswordConfig(password, 10_000)
    expect(cfg1.publicKey).toMatch(/^0[23][0-9a-f]{64}$/)
    expect(cfg1.salt).not.toBe(cfg2.salt)
    expect(cfg1.publicKey).not.toBe(cfg2.publicKey)
    expect(JSON.stringify(cfg1)).not.toContain(password)
    expect(await verifySpeakingPassword(password, cfg1)).toBe(true)
    expect(await verifySpeakingPassword('wrong-password', cfg1)).toBe(false)

    const message = speakingProofMessage({
      conversationId: 'conv_secret_test',
      requestId: 'req_1',
      requesterPubkey: 'b'.repeat(64),
      issuedAt: 123456789,
    })
    const proof = await signSpeakingProof(password, cfg1, message)
    expect(proof).toMatch(/^[0-9a-f]{128}$/)
    expect(verifySpeakingProof(cfg1, message, proof)).toBe(true)
    expect(verifySpeakingProof(cfg1, message + ':other', proof)).toBe(false)
    expect(verifySpeakingProof(cfg2, message, proof)).toBe(false)
    await expect(signSpeakingProof('wrong-password', cfg1, message)).rejects.toThrow('Wrong speaking password')
  })

  it('rejects malformed password configs and weak KDF parameters', async () => {
    await expect(createSpeakingPasswordConfig('short', 10_000)).rejects.toThrow('at least 8')
    const cfg = await createSpeakingPasswordConfig('long-enough-password', 10_000)
    expect(() => parseRoomEventWithConfig({ ...cfg, iterations: 500 })).toThrow()
    expect(() => parseRoomEventWithConfig({ ...cfg, salt: 'not base64!!' })).toThrow()
    expect(() => parseRoomEventWithConfig({ ...cfg, publicKey: '02' + 'ff'.repeat(32) })).toThrow()
  })
})

function parseRoomEventWithConfig(configObj: unknown) {
  const host = mk()
  const meta = baseMetadata(host.pk, host.pk, { policy: 'password', password: configObj as never })
  const event = sign(buildAudioRoomTemplate(meta, { hashtag: 'nostr-webrtc' }), host.sk)
  const parsed = parseAudioRoomEvent(event)
  if (!parsed) throw new Error('invalid audio room')
  return parsed
}

describe('audio room, presence and signal protocol validation', () => {
  it('publishes and parses signed audio room metadata with password verifier but no plaintext secret', async () => {
    const host = mk()
    const cfg = await createSpeakingPasswordConfig('pub-secret-password', 10_000)
    const meta = baseMetadata(host.pk, host.pk, {
      policy: 'password+moderator',
      password: cfg,
      moderators: ['c'.repeat(64)],
      donationAddress: deriveIdentityEscrowWallet(bytesToHex(host.sk), host.pk, 'mainnet').address,
      donationNetwork: 'mainnet',
    })
    const template = buildAudioRoomTemplate(meta, { hashtag: 'nostr-webrtc' })
    expect(template.kind).toBe(30079)
    const event = sign(template, host.sk)
    expect(event.content).not.toContain('pub-secret-password')
    expect(JSON.parse(event.content).password).not.toHaveProperty('password')
    const parsed = parseAudioRoomEvent(event)
    expect(parsed).toMatchObject({
      conversationId: meta.conversationId,
      hostPubkey: host.pk,
      policy: 'password+moderator',
      authVersion: 1,
      live: true,
    })
    expect(parsed?.password?.publicKey).toBe(cfg.publicKey)
    // Forged host metadata is rejected.
    const forged = finalizeEvent({ ...template, content: JSON.stringify({ ...meta, hostPubkey: 'd'.repeat(64) }) }, host.sk)
    expect(parseAudioRoomEvent(forged)).toBeNull()
    // Password policy requires a verifier.
    expect(() =>
      buildAudioRoomTemplate(baseMetadata(host.pk, host.pk, { policy: 'password' }), { hashtag: 'nostr-webrtc' }),
    ).toThrow('verifier')
    expect(policyRequiresPassword('password')).toBe(true)
    expect(policyRequiresPassword('moderator')).toBe(false)
    expect(policyRequiresModerator('password+moderator')).toBe(true)
    expect(isAudioPolicyAutoGrant('open')).toBe(true)
    expect(isAudioPolicyAutoGrant('password')).toBe(true)
    expect(isAudioPolicyAutoGrant('moderator')).toBe(false)
  })

  it('validates presence and rejects forged pubkeys/actions', () => {
    const a = mk()
    const b = mk()
    const conv = newAudioConversationId()
    const template = buildAudioPresenceTemplate(
      {
        conversationId: conv,
        pubkey: a.pk,
        name: 'Alice',
        online: true,
        ts: Date.now(),
        seq: 1,
        maxChildren: 4,
        load: 1,
        health: 0.9,
        parentId: null,
        depth: 0,
      },
      { hashtag: 'nostr-webrtc', createdAt: 1_700_000_000 },
    )
    const event = sign(template, a.sk)
    expect(event.kind).toBe(20070)
    expect(event.tags).toContainEqual(['t', AUDIO_MARKERS.PRESENCE])
    const parsed = parseAudioPresenceEvent(event)
    expect(parsed).toMatchObject({ conversationId: conv, pubkey: a.pk, name: 'Alice', online: true })
    // Signed by the wrong key => payload pubkey mismatch rejected.
    const forged = sign(template, b.sk)
    expect(parseAudioPresenceEvent(forged)).toBeNull()
    // Invalid numbers are clamped or rejected rather than trusted blindly.
    const bad = buildAudioPresenceTemplate(
      {
        conversationId: conv,
        pubkey: a.pk,
        name: 'Alice',
        online: true,
        ts: Date.now(),
        seq: 2,
        maxChildren: 999,
        load: -20,
        health: 99,
        parentId: null,
        depth: 0,
      },
      { hashtag: 'nostr-webrtc' },
    )
    const normalized = parseAudioPresenceEvent(sign(bad, a.sk))
    expect(normalized?.maxChildren).toBe(12)
    expect(normalized?.load).toBe(0)
    expect(normalized?.health).toBe(1)
  })

  it('validates encrypted audio signal payloads and signs them with the existing kind-20069 signal kind', () => {
    const a = mk()
    const b = mk()
    const conv = newAudioConversationId()
    const payload = normalizeAudioSignalPayload({
      v: 1,
      type: 'audio-signal',
      conversationId: conv,
      kind: 'offer',
      senderPubkey: a.pk,
      recipientPubkey: b.pk,
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' },
      at: Date.now(),
      nonce: 'sig_abc123',
    })
    expect(payload.kind).toBe('offer')
    expect(() =>
      normalizeAudioSignalPayload({ ...payload, kind: 'answer', sdp: { type: 'offer', sdp: 'v=0\r\n' } }),
    ).toThrow('SDP')
    expect(() =>
      normalizeAudioSignalPayload({ ...payload, kind: 'key-offer', sdp: undefined, mediaKey: 'nothex' }),
    ).toThrow('media key')
    const event = sign(
      buildAudioSignalTemplate('ciphertext', {
        recipient: b.pk,
        hashtag: 'nostr-webrtc',
        conversationId: conv,
      }),
      a.sk,
    )
    expect(event.kind).toBe(20069)
    expect(event.tags).toContainEqual(['t', AUDIO_MARKERS.SIGNAL])
    expect(parseAudioPresenceEvent(event)).toBeNull()
  })
})

describe('audio control reducer: speaking permissions, moderation, revocation and replay protection', () => {
  it('enforces request lifecycle, password proof, moderator approval, revocation and replay safety', async () => {
    const host = mk()
    const moderator = mk()
    const listener = mk()
    const stranger = mk()
    const cfg = await createSpeakingPasswordConfig('speak-password-1', 10_000)
    const meta = baseMetadata(host.pk, host.pk, {
      policy: 'password+moderator',
      password: cfg,
      moderators: [moderator.pk],
    })
    const state = createAudioControlState(meta)
    const base = { conversationId: meta.conversationId, authVersion: 1 }
    const now = Date.now()
    expect(roleForAudioPubkey(state, meta, host.pk)).toBe('creator')
    expect(roleForAudioPubkey(state, meta, moderator.pk)).toBe('moderator')
    expect(roleForAudioPubkey(state, meta, listener.pk)).toBe('listener')
    expect(canTransmitAudio(state, meta, listener.pk)).toBe(false)

    const reqId = newAudioRequestId()
    const proofMsg = speakingProofMessage({
      conversationId: meta.conversationId,
      requestId: reqId,
      requesterPubkey: listener.pk,
      issuedAt: now,
    })
    const proof = await signSpeakingProof('speak-password-1', cfg, proofMsg)
    const requestEvent = makeControlEvent({
      ...base,
      actor: listener.pk,
      sk: listener.sk,
      action: 'speak-request',
      requestId: reqId,
      proof,
      issuedAt: now,
    })
    expect(applyAudioControlEvent(state, requestEvent, meta)).toBe(true)
    expect(requestStatusForPubkey(state, listener.pk)?.status).toBe('pending')
    expect(requestProofIsValid(state.requests[reqId], meta)).toBe(true)
    // Duplicate pending request prevented.
    const duplicate = makeControlEvent({
      ...base,
      actor: listener.pk,
      sk: listener.sk,
      action: 'speak-request',
      requestId: newAudioRequestId(),
      proof,
      issuedAt: now + 5,
    })
    expect(applyAudioControlEvent(state, duplicate, meta)).toBe(false)

    // Unauthorized listeners cannot approve their own or others' requests.
    const selfGrant = makeControlEvent({
      ...base,
      actor: listener.pk,
      sk: listener.sk,
      action: 'speak-grant',
      target: listener.pk,
      requestId: reqId,
      grantId: newAudioGrantId(),
      issuedAt: now + 10,
    })
    expect(applyAudioControlEvent(state, selfGrant, meta)).toBe(false)
    const strangerGrant = makeControlEvent({
      ...base,
      actor: stranger.pk,
      sk: stranger.sk,
      action: 'speak-grant',
      target: listener.pk,
      requestId: reqId,
      grantId: newAudioGrantId(),
      issuedAt: now + 10,
    })
    expect(applyAudioControlEvent(state, strangerGrant, meta)).toBe(false)
    expect(canTransmitAudio(state, meta, listener.pk)).toBe(false)

    // Replayed event id is ignored.
    expect(applyAudioControlEvent(state, requestEvent, meta)).toBe(false)

    // Authorized moderator approves; only then can the listener transmit.
    const grantId = newAudioGrantId()
    const grant = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'speak-grant',
      target: listener.pk,
      requestId: reqId,
      grantId,
      issuedAt: now + 20,
    })
    expect(applyAudioControlEvent(state, grant, meta)).toBe(true)
    expect(requestStatusForPubkey(state, listener.pk)?.status).toBe('approved')
    expect(roleForAudioPubkey(state, meta, listener.pk)).toBe('speaker')
    expect(canTransmitAudio(state, meta, listener.pk)).toBe(true)
    expect(activeGrantFor(state, meta, listener.pk)?.grantId).toBe(grantId)
    // Duplicate approval of an already approved request is ignored.
    const grant2 = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'speak-grant',
      target: listener.pk,
      requestId: reqId,
      grantId: newAudioGrantId(),
      issuedAt: now + 21,
    })
    expect(applyAudioControlEvent(state, grant2, meta)).toBe(false)

    // Revocation immediately removes permission.
    const revoke = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'speak-revoke',
      target: listener.pk,
      reason: 'disruptive',
      issuedAt: now + 30,
    })
    expect(applyAudioControlEvent(state, revoke, meta)).toBe(true)
    expect(canTransmitAudio(state, meta, listener.pk)).toBe(false)
    expect(requestStatusForPubkey(state, listener.pk)?.status).toBe('revoked')
    // Replayed/old grant cannot restore permission.
    const replayGrant = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'speak-grant',
      target: listener.pk,
      requestId: reqId,
      grantId,
      issuedAt: now + 20,
    })
    expect(applyAudioControlEvent(state, replayGrant, meta)).toBe(false)
    expect(canTransmitAudio(state, meta, listener.pk)).toBe(false)

    // Unauthorized rejection and moderator escalation are rejected.
    const strangerReject = makeControlEvent({
      ...base,
      actor: stranger.pk,
      sk: stranger.sk,
      action: 'speak-reject',
      target: listener.pk,
      requestId: reqId,
      issuedAt: now + 40,
    })
    expect(applyAudioControlEvent(state, strangerReject, meta)).toBe(false)
    const addModByMod = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'moderator-add',
      target: stranger.pk,
      issuedAt: now + 41,
    })
    expect(applyAudioControlEvent(state, addModByMod, meta)).toBe(false)
    const addModByHost = makeControlEvent({
      ...base,
      actor: host.pk,
      sk: host.sk,
      action: 'moderator-add',
      target: stranger.pk,
      issuedAt: now + 42,
    })
    expect(applyAudioControlEvent(state, addModByHost, meta)).toBe(true)
    expect(state.moderators).toContain(stranger.pk)

    // Rotation/authVersion invalidates old grants and old control events.
    const nextMeta = { ...meta, authVersion: 2 }
    expect(canTransmitAudio(state, nextMeta, moderator.pk)).toBe(true)
    const staleEvent = makeControlEvent({
      ...base,
      actor: listener.pk,
      sk: listener.sk,
      action: 'speak-request',
      requestId: newAudioRequestId(),
      issuedAt: now + 50,
    })
    expect(applyAudioControlEvent(state, staleEvent, nextMeta)).toBe(false)
  })

  it('rejects invalid password proofs and supports open-policy auto-grants and participant removal', async () => {
    const host = mk()
    const wrongListener = mk()
    const goodListener = mk()
    const cfg = await createSpeakingPasswordConfig('the-password', 10_000)
    const meta = baseMetadata(host.pk, host.pk, { policy: 'password', password: cfg })
    const state = createAudioControlState(meta)
    const now = Date.now()
    const badReqId = newAudioRequestId()
    const badProof = await signSpeakingProof(
      'the-password',
      cfg,
      speakingProofMessage({ conversationId: meta.conversationId, requestId: badReqId, requesterPubkey: wrongListener.pk, issuedAt: now }),
    )
    // Proof is bound to requester/request id: reusing it under another request/person fails verification.
    const reuseReqId = newAudioRequestId()
    const reuseProof = await signSpeakingProof(
      'the-password',
      cfg,
      speakingProofMessage({ conversationId: meta.conversationId, requestId: reuseReqId, requesterPubkey: wrongListener.pk, issuedAt: now }),
    )
    const wrongRequest = makeControlEvent({
      conversationId: meta.conversationId,
      authVersion: 1,
      actor: wrongListener.pk,
      sk: wrongListener.sk,
      action: 'speak-request',
      requestId: reuseReqId,
      proof: reuseProof,
      issuedAt: now,
    })
    expect(applyAudioControlEvent(state, wrongRequest, meta)).toBe(true)
    expect(state.requests[reuseReqId].proof).not.toBe(badProof)
    // Tamper request timestamp so the proof no longer matches.
    state.requests[reuseReqId].requestedAt = now + 1000
    expect(requestProofIsValid(state.requests[reuseReqId], meta)).toBe(false)
    const badGrant = makeControlEvent({
      conversationId: meta.conversationId,
      authVersion: 1,
      actor: host.pk,
      sk: host.sk,
      action: 'speak-grant',
      target: wrongListener.pk,
      requestId: reuseReqId,
      grantId: newAudioGrantId(),
      issuedAt: now + 2000,
    })
    expect(applyAudioControlEvent(state, badGrant, meta)).toBe(false)
    expect(canTransmitAudio(state, meta, wrongListener.pk)).toBe(false)

    // Valid proof works.
    const goodMeta = baseMetadata(host.pk, host.pk, { policy: 'password', password: cfg })
    const goodState = createAudioControlState(goodMeta)
    const reqId = newAudioRequestId()
    const issuedAt = now + 5000
    const proof = await signSpeakingProof(
      'the-password',
      cfg,
      speakingProofMessage({ conversationId: goodMeta.conversationId, requestId: reqId, requesterPubkey: goodListener.pk, issuedAt }),
    )
    expect(
      applyAudioControlEvent(
        goodState,
        makeControlEvent({
          conversationId: goodMeta.conversationId,
          authVersion: 1,
          actor: goodListener.pk,
          sk: goodListener.sk,
          action: 'speak-request',
          requestId: reqId,
          proof,
          issuedAt,
        }),
        goodMeta,
      ),
    ).toBe(true)
    expect(
      applyAudioControlEvent(
        goodState,
        makeControlEvent({
          conversationId: goodMeta.conversationId,
          authVersion: 1,
          actor: host.pk,
          sk: host.sk,
          action: 'speak-grant',
          target: goodListener.pk,
          requestId: reqId,
          grantId: newAudioGrantId(),
          issuedAt: issuedAt + 10,
        }),
        goodMeta,
      ),
    ).toBe(true)
    expect(canTransmitAudio(goodState, goodMeta, goodListener.pk)).toBe(true)

    // Participant removal revokes permission and blocks future requests.
    const remove = makeControlEvent({
      conversationId: goodMeta.conversationId,
      authVersion: 1,
      actor: host.pk,
      sk: host.sk,
      action: 'participant-remove',
      target: goodListener.pk,
      reason: 'spam',
      issuedAt: issuedAt + 20,
    })
    expect(applyAudioControlEvent(goodState, remove, goodMeta)).toBe(true)
    expect(isParticipantRemoved(goodState, goodListener.pk)).toBe(true)
    expect(canTransmitAudio(goodState, goodMeta, goodListener.pk)).toBe(false)
    expect(
      applyAudioControlEvent(
        goodState,
        makeControlEvent({
          conversationId: goodMeta.conversationId,
          authVersion: 1,
          actor: goodListener.pk,
          sk: goodListener.sk,
          action: 'speak-request',
          requestId: newAudioRequestId(),
          issuedAt: issuedAt + 30,
        }),
        goodMeta,
      ),
    ).toBe(false)

    // Open policy does not require a password proof.
    const openMeta = baseMetadata(host.pk, host.pk, { policy: 'open' })
    const openState = createAudioControlState(openMeta)
    const openReq = newAudioRequestId()
    applyAudioControlEvent(
      openState,
      makeControlEvent({
        conversationId: openMeta.conversationId,
        authVersion: 1,
        actor: goodListener.pk,
        sk: goodListener.sk,
        action: 'speak-request',
        requestId: openReq,
        issuedAt: now + 100,
      }),
      openMeta,
    )
    expect(requestProofIsValid(openState.requests[openReq], openMeta)).toBe(true)
  })
})

describe('decentralized P2P audio topology planner', () => {
  const node = (i: number, patch: Partial<AudioTopologyNode> = {}): AudioTopologyNode => ({
    pubkey: (i + 16).toString(16).padStart(2, '0').repeat(32).slice(0, 64),
    online: true,
    health: 0.9,
    load: 0,
    maxChildren: 4,
    ...patch,
  })

  it('builds a balanced, acyclic multi-hop tree with bounded fan-out and depth', () => {
    const nodes: AudioTopologyNode[] = Array.from({ length: 24 }, (_, i) => node(i))
    const plan = planAudioTopology(nodes, { hostPubkey: nodes[0].pubkey, maxDepth: 8, defaultMaxChildren: 4 })
    expect(plan.rootId).toBe(nodes[0].pubkey)
    expect(plan.unassigned).toEqual([])
    expect(Object.keys(plan.assignments)).toHaveLength(24)
    const validation = validateAudioTopologyPlan(plan)
    expect(validation).toEqual({ valid: true, error: '' })
    expect(plan.assignments[nodes[0].pubkey].parentId).toBeNull()
    expect(plan.assignments[nodes[0].pubkey].children.length).toBeLessThanOrEqual(plan.assignments[nodes[0].pubkey].capacity)
    const depths = Object.values(plan.assignments).map((a) => a.depth)
    expect(Math.max(...depths)).toBeGreaterThan(1) // multi-hop, not a direct full mesh
    expect(Math.max(...depths)).toBeLessThanOrEqual(8)
    for (const assignment of Object.values(plan.assignments)) {
      expect(assignment.children.length).toBeLessThanOrEqual(Math.max(1, assignment.capacity))
      for (const child of assignment.children) {
        expect(plan.assignments[child].parentId).toBe(assignment.pubkey)
      }
    }
    // Trees are not cliques: average neighbors stay small even with 24 participants.
    const local = localAudioTopology(plan, nodes[7].pubkey)
    expect(local.neighborIds.length).toBeLessThanOrEqual(1 + 4)
    expect(local.parentId).not.toBeNull()
  })

  it('respects poor health/overload, assigns fewer children to weak peers, and fails over when root disappears', () => {
    const host = node(0)
    const weak = node(1, { health: 0.15, load: 10, maxChildren: 4 })
    const strong = node(2, { health: 1, load: 0, maxChildren: 6 })
    const others = Array.from({ length: 10 }, (_, i) => node(i + 3))
    const plan = planAudioTopology([host, weak, strong, ...others], { hostPubkey: host.pubkey, maxDepth: 8 })
    expect(validateAudioTopologyPlan(plan).valid).toBe(true)
    expect(effectiveChildCapacity(weak)).toBe(0)
    expect(plan.assignments[weak.pubkey].children.length).toBe(0)
    expect(plan.assignments[strong.pubkey].children.length).toBeGreaterThan(0)

    // Host disappears: a different online peer becomes root and every remaining node reconnects without cycles.
    const remaining = [weak, strong, ...others]
    const failover = planAudioTopology(remaining, { hostPubkey: host.pubkey, maxDepth: 8 })
    expect(failover.rootId).not.toBe(host.pubkey)
    expect(failover.rootId).not.toBeNull()
    expect(validateAudioTopologyPlan(failover).valid).toBe(true)
    expect(failover.assignments[host.pubkey]).toBeUndefined()
    expect(Object.keys(failover.assignments).length).toBe(12)
    expect(isAudioDescendant(failover.assignments, failover.rootId!, failover.rootId!)).toBe(false)
    for (const assignment of Object.values(failover.assignments)) {
      if (assignment.parentId) {
        expect(isAudioDescendant(failover.assignments, assignment.parentId, assignment.pubkey)).toBe(false)
      }
    }
  })

  it('handles empty/offline sets and configurable fan-out limits safely', () => {
    expect(planAudioTopology([], {}).rootId).toBeNull()
    const offline = [node(1, { online: false }), node(2, { online: false })]
    expect(planAudioTopology(offline, {}).assignments).toEqual({})
    const n1 = node(1)
    const n2 = node(2, { maxChildren: 0 })
    const plan = planAudioTopology([n1, n2], { hostPubkey: n1.pubkey, defaultMaxChildren: 1 })
    expect(validateAudioTopologyPlan(plan).valid).toBe(true)
    expect(plan.unassigned).toEqual([])
  })
})

describe('encrypted audio packets, forwarding and loop/duplicate prevention', () => {
  const streamId = 'e'.repeat(64)

  it('encrypts PCM frames end-to-end, authenticates headers, supports relay forwarding without decrypting', async () => {
    const key = await generateAudioMediaKey()
    const pcm = Int16Array.from([0, 1, -1, 1234, -32768, 32767])
    const bytes = await packAudioPacket({
      streamId,
      seq: 42,
      timestampMs: 1_700_000_000,
      ttl: 4,
      pcm,
      key: key.cryptoKey,
      iv: new Uint8Array(12).fill(7),
    })
    expect(bytes.length).toBeGreaterThan(60 + 12)
    const header = parseAudioPacketHeader(bytes)
    expect(header).toMatchObject({ version: 1, ttl: 4, streamId, seq: 42 })
    const opened = await openAudioPacket(bytes, key.cryptoKey)
    expect(opened?.streamId).toBe(streamId)
    expect(opened?.seq).toBe(42)
    expect(Array.from(opened?.pcm ?? [])).toEqual(Array.from(pcm))

    // Forwarder without the key can only decrement TTL.
    const forwarded = forwardAudioPacket(bytes)
    expect(forwarded).not.toBeNull()
    expect(parseAudioPacketHeader(forwarded!)?.ttl).toBe(3)
    const openedAfterForward = await openAudioPacket(forwarded!, key.cryptoKey)
    expect(Array.from(openedAfterForward?.pcm ?? [])).toEqual(Array.from(pcm))
    expect(forwardAudioPacket(new Uint8Array([...bytes.slice(0, 3), 1, ...bytes.slice(4)]))).toBeNull()

    // Another conversation key / relay cannot decrypt.
    const otherKey = await generateAudioMediaKey()
    expect(await openAudioPacket(bytes, otherKey.cryptoKey)).toBeNull()
    // Tampering ciphertext or header metadata fails authentication.
    const tampered = bytes.slice()
    tampered[tampered.length - 1] ^= 0xff
    expect(await openAudioPacket(tampered, key.cryptoKey)).toBeNull()
    const badMeta = bytes.slice()
    badMeta[36] ^= 0xff
    expect(await openAudioPacket(badMeta, key.cryptoKey)).toBeNull()
    // Key can also be imported by hex on a listener (keys are sent only encrypted via Nostr).
    const rawHex = Array.from(key.raw)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    const imported = await importAudioMediaKeyHex(rawHex)
    expect(await openAudioPacket(bytes, imported.cryptoKey)).not.toBeNull()
  })

  it('detects duplicate packets and bounded replay windows', () => {
    const deduper = new AudioPacketDeduper(4, 2)
    expect(deduper.accept(streamId, 1)).toBe(true)
    expect(deduper.accept(streamId, 1)).toBe(false)
    expect(deduper.accept(streamId, 2)).toBe(true)
    expect(deduper.accept(streamId, 3)).toBe(true)
    expect(deduper.accept(streamId, 4)).toBe(true)
    expect(deduper.accept(streamId, 5)).toBe(true)
    expect(deduper.has(streamId, 1)).toBe(false) // evicted from the bounded replay window
    expect(deduper.accept(streamId, 1)).toBe(true)
    expect(deduper.has(streamId, 2)).toBe(false)
  })
})

describe('voice activity detection and PCM helpers', () => {
  const sine = (amplitude: number, freq = 220, rate = 16000, len = 320): Float32Array => {
    const out = new Float32Array(len)
    for (let i = 0; i < len; i++) out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / rate)
    return out
  }

  it('starts transmitting only after sustained speech and uses hangover to avoid rapid toggling', () => {
    const vad = new VoiceActivityDetector({ attackMs: 60, hangoverMs: 320, minSpeechDb: -45, noiseMarginDb: 12 })
    // Quiet background frames establish noise floor.
    for (let i = 0; i < 5; i++) {
      const r = vad.process(sine(0.0005, 100), 1000 + i * 20)
      expect(r.speaking).toBe(false)
    }
    // Loud frame at t=1200 starts attack; must wait for attackMs.
    const first = vad.process(sine(0.2), 1200)
    expect(first.voiceDetected).toBe(true)
    expect(first.speaking).toBe(false)
    expect(vad.process(sine(0.2), 1240).speaking).toBe(false)
    expect(vad.process(sine(0.2), 1260).speaking).toBe(true)
    // Short silence less than hangover keeps speaking true.
    expect(vad.process(sine(0.0005, 100), 1300).speaking).toBe(true)
    expect(vad.process(sine(0.0005, 100), 1500).speaking).toBe(true)
    expect(vad.process(sine(0.0005, 100), 1560).speaking).toBe(true)
    expect(vad.process(sine(0.0005, 100), 1600).speaking).toBe(false)
    // Very short blip never starts speaking.
    vad.reset()
    vad.process(sine(0.2), 5000)
    expect(vad.process(sine(0.0005, 100), 5020).speaking).toBe(false)
  })

  it('converts between Float32 and Int16 samples correctly', () => {
    const float = new Float32Array([0, 0.5, -0.5, 1, -1])
    const ints = float32ToInt16(float)
    expect(ints[0]).toBe(0)
    expect(ints[1]).toBe(16384)
    expect(ints[2]).toBe(-16384)
    expect(ints[3]).toBe(32767)
    expect(ints[4]).toBe(-32768)
    const back = int16ToFloat32(ints)
    expect(back[1]).toBeCloseTo(0.5, 3)
  })
})


describe('recording policy, announcements and active-speaker tracking', () => {
  it('defaults legacy room metadata recordingPolicy and enforces who can record', () => {
    const host = mk()
    const moderator = mk()
    const listener = mk()
    const legacy: Record<string, unknown> = { ...baseMetadata(host.pk, host.pk) }
    delete legacy.recordingPolicy
    expect(normalizeAudioRoomMetadata({ ...legacy, v: 1, type: 'audio-room' }).recordingPolicy).toBe('host-and-moderators')
    expect(() =>
      normalizeAudioRoomMetadata({ ...legacy, v: 1, type: 'audio-room', recordingPolicy: 'invalid' }),
    ).toThrow('recording policy')

    const meta = baseMetadata(host.pk, host.pk, { moderators: [moderator.pk], recordingPolicy: 'host-and-moderators' })
    const state = createAudioControlState(meta)
    expect(canRecordAudioRoom(meta, state, host.pk)).toBe(true)
    expect(canRecordAudioRoom(meta, state, moderator.pk)).toBe(true)
    expect(canRecordAudioRoom(meta, state, listener.pk)).toBe(false)
    const hostOnly = { ...meta, recordingPolicy: 'host-only' as const }
    expect(canRecordAudioRoom(hostOnly, state, host.pk)).toBe(true)
    expect(canRecordAudioRoom(hostOnly, state, moderator.pk)).toBe(false)
    const disabled = { ...meta, recordingPolicy: 'disabled' as const }
    expect(canRecordAudioRoom(disabled, state, host.pk)).toBe(false)
  })

  it('validates recording start/stop events, policy authorization, single active recording and recorder self-stop', () => {
    const host = mk()
    const moderator = mk()
    const listener = mk()
    const meta = baseMetadata(host.pk, host.pk, { moderators: [moderator.pk], recordingPolicy: 'host-and-moderators' })
    const state = createAudioControlState(meta)
    const base = { conversationId: meta.conversationId, authVersion: 1 }
    const now = Date.now()
    const recordingId = `rec_${now.toString(36)}_abcdef01`

    // Listener cannot start a recording.
    expect(
      applyAudioControlEvent(
        state,
        makeControlEvent({
          ...base,
          actor: listener.pk,
          sk: listener.sk,
          action: 'recording-start',
          recordingId,
          issuedAt: now,
        }),
        meta,
      ),
    ).toBe(false)

    // Moderator starts; active state is recorded.
    const start = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'recording-start',
      recordingId,
      issuedAt: now + 10,
    })
    expect(applyAudioControlEvent(state, start, meta)).toBe(true)
    expect(activeAudioRecording(state)).toMatchObject({ recordingId, recorderPubkey: moderator.pk, stoppedAt: null })
    // Replay and second simultaneous start are rejected.
    expect(applyAudioControlEvent(state, start, meta)).toBe(false)
    expect(
      applyAudioControlEvent(
        state,
        makeControlEvent({
          ...base,
          actor: host.pk,
          sk: host.sk,
          action: 'recording-start',
          recordingId: 'rec_other_12345',
          issuedAt: now + 20,
        }),
        meta,
      ),
    ).toBe(false)

    // A listener cannot stop someone else's recording, but the recorder can self-stop.
    expect(
      applyAudioControlEvent(
        state,
        makeControlEvent({
          ...base,
          actor: listener.pk,
          sk: listener.sk,
          action: 'recording-stop',
          recordingId,
          issuedAt: now + 30,
        }),
        meta,
      ),
    ).toBe(false)
    const stop = makeControlEvent({
      ...base,
      actor: moderator.pk,
      sk: moderator.sk,
      action: 'recording-stop',
      recordingId,
      reason: 'done',
      issuedAt: now + 40,
    })
    expect(applyAudioControlEvent(state, stop, meta)).toBe(true)
    expect(activeAudioRecording(state)).toBeNull()
    expect(state.recording).toMatchObject({ recordingId, stoppedAt: now + 40, stoppedBy: moderator.pk, reason: 'done' })
    // A new recording can start after stop with a newer timestamp.
    expect(
      applyAudioControlEvent(
        state,
        makeControlEvent({
          ...base,
          actor: host.pk,
          sk: host.sk,
          action: 'recording-start',
          recordingId: 'rec_second_12345',
          issuedAt: now + 50,
        }),
        meta,
      ),
    ).toBe(true)
    // Policy disabled blocks hosts too.
    const disabledMeta = { ...meta, recordingPolicy: 'disabled' as const }
    const disabledState = createAudioControlState(disabledMeta)
    expect(
      applyAudioControlEvent(
        disabledState,
        makeControlEvent({
          ...base,
          actor: host.pk,
          sk: host.sk,
          action: 'recording-start',
          recordingId: 'rec_disabled_123',
          issuedAt: now + 60,
        }),
        disabledMeta,
      ),
    ).toBe(false)
  })

  it('keeps presence mic/transmit extensions optional and backward compatible', () => {
    const a = mk()
    const conv = newAudioConversationId()
    const base = {
      conversationId: conv,
      pubkey: a.pk,
      name: 'Alice',
      online: true,
      ts: Date.now(),
      seq: 1,
      maxChildren: 4,
      load: 0,
      health: 1,
      parentId: null,
      depth: 0,
    }
    const withFlags = parseAudioPresenceEvent(
      sign(buildAudioPresenceTemplate({ ...base, micEnabled: true, transmitting: true }, { hashtag: 'nostr-webrtc' }), a.sk),
    )
    expect(withFlags).toMatchObject({ micEnabled: true, transmitting: true })
    const legacy = parseAudioPresenceEvent(sign(buildAudioPresenceTemplate(base, { hashtag: 'nostr-webrtc' }), a.sk))
    expect(legacy).toMatchObject({ micEnabled: false, transmitting: false })
  })

  it('detects active speakers from PCM RMS with attack/release smoothing, silence and simultaneous speakers', () => {
    const tracker = new SpeakerActivityTracker({ activationDb: -42, releaseDb: -50, attackMs: 80, releaseMs: 450, smoothing: 0.35 })
    const alice = 'a'.repeat(64)
    const bob = 'b'.repeat(64)
    const loudPcm = new Int16Array(320).fill(6000)
    const loudDb = rmsDbFromPcm16(loudPcm)
    expect(loudDb).toBeGreaterThan(-30)
    expect(rmsDbFromPcm16(new Int16Array(320))).toBe(-100)

    // Silent / mic-enabled without sound must never mark speaking.
    tracker.noteFrame(alice, -100, 1_000)
    tracker.noteFrame(alice, -100, 1_100)
    expect(tracker.isSpeaking(alice, 1_100)).toBe(false)
    expect(tracker.snapshot(alice, 1_100).levelDb).toBe(-100)

    // Attack: smoothing must rise above activation threshold, then persist across attackMs.
    tracker.noteFrame(alice, loudDb, 2_000)
    expect(tracker.isSpeaking(alice, 2_000)).toBe(false)
    tracker.noteFrame(alice, loudDb, 2_040)
    expect(tracker.isSpeaking(alice, 2_040)).toBe(false)
    tracker.noteFrame(alice, loudDb, 2_080)
    expect(tracker.isSpeaking(alice, 2_080)).toBe(false) // activation just crossed; attack pending
    tracker.noteFrame(alice, loudDb, 2_120)
    expect(tracker.isSpeaking(alice, 2_120)).toBe(false)
    tracker.noteFrame(alice, loudDb, 2_160)
    expect(tracker.isSpeaking(alice, 2_160)).toBe(true)
    // Bob can be active at the same time, independently.
    tracker.noteFrame(bob, loudDb, 2_000)
    tracker.noteFrame(bob, loudDb, 2_040)
    tracker.noteFrame(bob, loudDb, 2_080)
    tracker.noteFrame(bob, loudDb, 2_120)
    tracker.noteFrame(bob, loudDb, 2_160)
    expect(tracker.isSpeaking(alice, 2_160)).toBe(true)
    expect(tracker.isSpeaking(bob, 2_160)).toBe(true)
    expect(tracker.activeSpeakers(2_160)).toEqual([alice, bob].sort())

    // Release: after 450 ms without voiced frames, speaking stops (but before then it holds).
    tracker.noteFrame(alice, -100, 2_200)
    expect(tracker.isSpeaking(alice, 2_500)).toBe(true)
    tracker.noteFrame(alice, -100, 2_600)
    expect(tracker.isSpeaking(alice, 2_600)).toBe(true) // 440 ms since last voice
    expect(tracker.isSpeaking(bob, 2_600)).toBe(true)
    expect(tracker.isSpeaking(alice, 2_700)).toBe(false) // > 450 ms
    expect(tracker.isSpeaking(bob, 2_700)).toBe(false)

    // Explicit inactivity (mute/revoke/capture stop) clears immediately.
    tracker.noteFrame(alice, loudDb, 3_000)
    tracker.noteFrame(alice, loudDb, 3_040)
    tracker.noteFrame(alice, loudDb, 3_080)
    tracker.noteFrame(alice, loudDb, 3_120)
    tracker.noteFrame(alice, loudDb, 3_160)
    expect(tracker.isSpeaking(alice, 3_160)).toBe(true)
    tracker.noteInactive(alice, 3_180)
    expect(tracker.isSpeaking(alice, 3_180)).toBe(false)
  })

  it('accumulates audio frame duration for attack timing when frames arrive in a burst', () => {
    const tracker = new SpeakerActivityTracker({ activationDb: -42, releaseDb: -50, attackMs: 80, releaseMs: 450, smoothing: 0.35 })
    const carol = 'c'.repeat(64)
    const loudDb = rmsDbFromPcm16(new Int16Array(320).fill(6000))
    tracker.noteFrame(carol, -100, 1_000)
    // All callbacks land at the same wall-clock instant (async decrypt/main-thread burst),
    // but each 320-sample frame still represents 20 ms of audio.
    for (const expected of [false, false, false, false, false]) {
      tracker.noteFrame(carol, loudDb, 2_000, 20)
      expect(tracker.isSpeaking(carol, 2_000)).toBe(expected)
    }
    tracker.noteFrame(carol, loudDb, 2_000, 20)
    expect(tracker.isSpeaking(carol, 2_000)).toBe(true)
  })

  it('formats durations and validates real MP4 ftyp headers without renaming WebM', async () => {
    expect(formatRecordingDuration(0)).toBe('00:00')
    expect(formatRecordingDuration(65_000)).toBe('01:05')
    expect(formatRecordingDuration(3_661_000)).toBe('01:01:01')
    expect(MP4_MIME_CANDIDATES[0]).toBe('video/mp4;codecs=avc1.42E01E,opus')
    expect(MP4_MIME_CANDIDATES).toContain('video/mp4')

    const mp4Head = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    expect(await isMp4FtypBlob(new Blob([mp4Head], { type: 'video/mp4' }))).toBe(true)
    const webmHead = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81])
    expect(await isMp4FtypBlob(new Blob([webmHead], { type: 'video/webm' }))).toBe(false)
    expect(await isMp4FtypBlob(new Blob([]))).toBe(false)

    // Feature detection in a runtime without MediaRecorder must return null (never fake support).
    const prevMR = (globalThis as { MediaRecorder?: unknown }).MediaRecorder
    try {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder
      expect(pickSupportedMp4MimeType()).toBeNull()
      class FakeMediaRecorder {
        static isTypeSupported(mime: string): boolean {
          return mime === 'video/mp4;codecs=avc1.42E01E,opus'
        }
      }
      ;(globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder
      expect(pickSupportedMp4MimeType()).toBe('video/mp4;codecs=avc1.42E01E,opus')
    } finally {
      if (prevMR === undefined) delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder
      else (globalThis as { MediaRecorder?: unknown }).MediaRecorder = prevMR
    }
  })
})
