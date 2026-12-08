/**
 * 標準 Web Push(RFC 8291 aes128gcm 加密 + RFC 8292 VAPID 簽名),只用 WebCrypto(Cloudflare Workers / Node 20 / 瀏覽器都有)。
 * 不裝第三方套件;正確性由 webpush.test.ts 的「照 RFC 反向解密」驗證。
 */

export interface PushSub {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

const enc = new TextEncoder()

export function b64urlEncode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/** HKDF(SHA-256)= Expand(Extract(salt, ikm), info, len) */
export async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8)
  return new Uint8Array(bits)
}

const RS = 4096

/**
 * RFC 8291:用訂閱的 p256dh / auth 加密內容。回傳整個 HTTP body(header + 密文)。
 * `fixed` 只給測試用(固定伺服器金鑰與 salt)。
 */
export async function encryptPayload(
  sub: PushSub,
  plaintext: Uint8Array,
  fixed?: { asKeys: CryptoKeyPair; salt: Uint8Array },
): Promise<Uint8Array> {
  const uaPublic = b64urlDecode(sub.keys.p256dh)
  const authSecret = b64urlDecode(sub.keys.auth)
  const asKeys = fixed?.asKeys ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair)
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256))

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic)
  const ikm = await hkdf(authSecret, shared, keyInfo, 32)
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)

  const padded = concat(plaintext, new Uint8Array([2])) // 單一 record,結尾分隔 0x02
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, padded))

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, RS)
  header[20] = asPublic.length
  header.set(asPublic, 21)
  return concat(header, cipher)
}

/** RFC 8292:VAPID JWT(ES256)。privateJwk = VAPID 私鑰(JWK);回傳 Authorization header 的值。 */
export async function vapidAuth(endpoint: string, privateJwk: JsonWebKey, publicKeyB64: string, subject: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const aud = new URL(endpoint).origin
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64urlEncode(enc.encode(JSON.stringify({ aud, exp: nowSec + 12 * 3600, sub: subject })))
  const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`))
  return `vapid t=${header}.${claims}.${b64urlEncode(sig)}, k=${publicKeyB64}`
}

export interface SendResult {
  endpoint: string
  status: number
  /** 訂閱已失效(404 / 410),呼叫端可以提醒對方重開 */
  gone: boolean
}

/** 送一則推播。ttl = 推播服務最多替你保留幾秒(邀請 2 分鐘就沒意義了)。 */
export async function sendPush(
  sub: PushSub,
  payload: unknown,
  vapid: { privateJwk: JsonWebKey; publicKey: string; subject: string },
  opts: { ttl: number; urgency?: 'normal' | 'high'; topic?: string },
): Promise<SendResult> {
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)))
  const headers: Record<string, string> = {
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(opts.ttl),
    Urgency: opts.urgency ?? 'normal',
    Authorization: await vapidAuth(sub.endpoint, vapid.privateJwk, vapid.publicKey, vapid.subject),
  }
  if (opts.topic) headers.Topic = opts.topic // 同 topic 的舊通知會被新的取代(還沒送達的話)
  const res = await fetch(sub.endpoint, { method: 'POST', headers, body })
  return { endpoint: sub.endpoint, status: res.status, gone: res.status === 404 || res.status === 410 }
}
