import { describe, expect, it } from 'vitest'
import {
  PBKDF2_ITERATIONS,
  WrongPasswordError,
  b64ToBytes,
  bytesToB64,
  bytesToHex,
  decryptJSON,
  encryptJSON,
  hexToBytes,
  isEnvelopeString,
} from '../../src/lib/crypto'

describe('crypto helpers', () => {
  it('round-trips hex and base64 bytes', () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 200, 254, 255])
    expect(hexToBytes(bytesToHex(bytes))).toEqual(bytes)
    expect(b64ToBytes(bytesToB64(bytes))).toEqual(bytes)
    expect(bytesToHex(new Uint8Array([10, 15, 255]))).toBe('0a0fff')
  })

  it('rejects odd/invalid hex', () => {
    expect(() => hexToBytes('abc')).toThrow()
    expect(() => hexToBytes('zz')).toThrow()
  })
})

describe('password encryption envelopes', () => {
  it('encrypts and decrypts JSON with AES-256-GCM / PBKDF2-SHA-256', async () => {
    const value = { v: 1, type: 'offer', title: 'Café ☕ — secret', nested: { list: [1, 2, 3] }, sdp: 'v=0\r\n…' }
    const envelopeJson = await encryptJSON(value, 'correct horse battery staple')
    expect(isEnvelopeString(envelopeJson)).toBe(true)

    const envelope = JSON.parse(envelopeJson)
    expect(envelope.v).toBe(1)
    expect(envelope.alg).toBe('AES-256-GCM')
    expect(envelope.kdf).toBe('PBKDF2-SHA-256')
    expect(envelope.iter).toBe(PBKDF2_ITERATIONS)
    expect(envelope.iter).toBe(210000)
    expect(b64ToBytes(envelope.salt).length).toBe(16)
    expect(b64ToBytes(envelope.iv).length).toBe(12)
    expect(envelope.ct.length).toBeGreaterThan(20)
    // No plaintext leaks into the envelope.
    expect(envelopeJson).not.toContain('Café')
    expect(envelopeJson).not.toContain('secret')
    expect(envelopeJson).not.toContain('v=0')

    const decrypted = await decryptJSON<typeof value>(envelopeJson, 'correct horse battery staple')
    expect(decrypted).toEqual(value)
  })

  it('uses fresh random salt and IV for every encryption', async () => {
    const a = JSON.parse(await encryptJSON({ text: 'same input' }, 'password-123'))
    const b = JSON.parse(await encryptJSON({ text: 'same input' }, 'password-123'))
    expect(a.salt).not.toBe(b.salt)
    expect(a.iv).not.toBe(b.iv)
    expect(a.ct).not.toBe(b.ct)
    // Both still decrypt with the same password.
    expect(await decryptJSON(JSON.stringify(a), 'password-123')).toEqual({ text: 'same input' })
    expect(await decryptJSON(JSON.stringify(b), 'password-123')).toEqual({ text: 'same input' })
  })

  it('fails authentication with a wrong password or tampered ciphertext', async () => {
    const envelopeJson = await encryptJSON({ secret: 'value' }, 'right-password')
    await expect(decryptJSON(envelopeJson, 'wrong-password')).rejects.toBeInstanceOf(WrongPasswordError)

    const envelope = JSON.parse(envelopeJson)
    const ct = b64ToBytes(envelope.ct)
    ct[0] ^= 0xff
    envelope.ct = bytesToB64(ct)
    await expect(decryptJSON(JSON.stringify(envelope), 'right-password')).rejects.toBeInstanceOf(WrongPasswordError)
  })

  it('validates envelope shape and password presence', async () => {
    await expect(encryptJSON({ a: 1 }, '')).rejects.toThrow('password is required')
    await expect(decryptJSON('not json', 'pw')).rejects.toBeInstanceOf(WrongPasswordError)
    await expect(decryptJSON(JSON.stringify({ v: 1, alg: 'none' }), 'pw')).rejects.toBeInstanceOf(WrongPasswordError)
    await expect(decryptJSON(await encryptJSON({ a: 1 }, 'pw'), '')).rejects.toBeInstanceOf(WrongPasswordError)
    expect(isEnvelopeString('{"v":1}')).toBe(false)
    expect(isEnvelopeString('hello')).toBe(false)
  })
})
