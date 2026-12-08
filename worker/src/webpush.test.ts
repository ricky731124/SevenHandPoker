import { describe, it, expect } from 'vitest'
import { encryptPayload, vapidAuth, b64urlEncode, b64urlDecode, hkdf, concat } from './webpush'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 扮演瀏覽器(收件端):照 RFC 8291 §3 用自己的私鑰解開 */
async function uaDecrypt(body: Uint8Array, uaKeys: CryptoKeyPair, authSecret: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16)
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16)
  const idlen = body[20]
  const asPublic = body.slice(21, 21 + idlen)
  const cipher = body.slice(21 + idlen)
  expect(rs).toBe(4096)
  expect(idlen).toBe(65)
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', uaKeys.publicKey))
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, uaKeys.privateKey, 256))
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32)
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, cipher))
  expect(plain[plain.length - 1]).toBe(2) // 最後一個 record 的分隔
  return dec.decode(plain.slice(0, -1))
}

async function makeUa() {
  const uaKeys = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const p256dh = b64urlEncode(await crypto.subtle.exportKey('raw', uaKeys.publicKey))
  return { uaKeys, auth, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh, auth: b64urlEncode(auth) } } }
}

describe('web push 加密(RFC 8291)', () => {
  it('瀏覽器端能解開,內容一字不差(含中文)', async () => {
    const { uaKeys, auth, sub } = await makeUa()
    const msg = JSON.stringify({ title: '七手撲克', body: '小明 邀請你對戰,點我加入', url: '/?invite=abc' })
    const body = await encryptPayload(sub, enc.encode(msg))
    expect(await uaDecrypt(body, uaKeys, auth)).toBe(msg)
  })

  it('每次加密都不一樣(隨機 salt + 臨時金鑰)', async () => {
    const { sub } = await makeUa()
    const a = await encryptPayload(sub, enc.encode('x'))
    const b = await encryptPayload(sub, enc.encode('x'))
    expect(b64urlEncode(a)).not.toBe(b64urlEncode(b))
  })

  it('auth 不對就解不開', async () => {
    const { uaKeys, sub } = await makeUa()
    const body = await encryptPayload(sub, enc.encode('secret'))
    await expect(uaDecrypt(body, uaKeys, crypto.getRandomValues(new Uint8Array(16)))).rejects.toThrow()
  })

  it('base64url 來回不變', () => {
    const raw = crypto.getRandomValues(new Uint8Array(65))
    expect([...b64urlDecode(b64urlEncode(raw))]).toEqual([...raw])
  })
})

describe('VAPID 簽名(RFC 8292)', () => {
  it('JWT 用公鑰驗得過,aud = 推播服務網域,exp 12 小時內', async () => {
    const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey)
    const pub = b64urlEncode(await crypto.subtle.exportKey('raw', kp.publicKey))
    const now = 1_800_000_000
    const h = await vapidAuth('https://web.push.apple.com/abc?x=1', jwk, pub, 'https://example.com/', now)
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!
    expect(m[4]).toBe(pub)
    const claims = JSON.parse(dec.decode(b64urlDecode(m[2])))
    expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: now + 12 * 3600, sub: 'https://example.com/' })
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, b64urlDecode(m[3]), enc.encode(`${m[1]}.${m[2]}`))
    expect(ok).toBe(true)
  })
})
