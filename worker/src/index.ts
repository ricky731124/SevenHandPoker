/**
 * 七手撲克推播伺服器(Cloudflare Worker,FRIENDS-SPEC §4)。
 *
 *   POST /invite {to}   A 邀請 B 之後呼叫:B 不在看遊戲畫面、沒關「好友邀戰」→ 推到 B 的每台裝置
 *   POST /online        我上線了(App 判斷離線 ≥ 30 分):3 小時冷卻;推給不在看畫面、沒關「好友上線」的好友
 *   POST /test          傳一則測試推播給自己
 *
 * 每個請求都要帶 Firebase 登入憑證(Authorization: Bearer <ID token>)。伺服器用 Google 公鑰驗簽,
 * 再「用呼叫者自己的憑證」讀資料庫(資料庫規則照樣把關),所以不需要任何 Firebase 密鑰。
 * 唯一的密鑰是 VAPID 私鑰(wrangler secret,不進 git)。通知文字一律從資料庫讀,不信任呼叫者傳來的內容。
 */
import { sendPush, type PushSub, type SendResult } from './webpush'
// 勿擾判斷跟網頁共用同一份(純函式,wrangler 打包時一起帶進來)
import { inDnd, type DndPrefs } from '../../src/game/notifyKinds'

export interface Env {
  FB_PROJECT_ID: string
  FB_DB_URL: string
  VAPID_PUBLIC_KEY: string
  VAPID_SUBJECT: string
  /** JSON 字串(JWK),wrangler secret put VAPID_PRIVATE_JWK */
  VAPID_PRIVATE_JWK: string
}

// 「在看遊戲畫面」= 90 秒內有回報、而且不是暫離。App 在前景時每 60 秒回報一次(src/net/presence.ts);
// iOS 凍結 App 時常來不及寫「暫離」,所以不能用 10 分鐘的在線判斷,否則會誤判成在看、不推。
const WATCH_WINDOW_MS = 90 * 1000
const INVITE_FRESH_MS = 30 * 1000 // 邀請超過 30 秒不推(擋重播)
const ONLINE_NOTICE_COOLDOWN_MS = 3 * 60 * 60 * 1000 // 同 src/game/friendLogic.ts
const TITLE = '七手撲克'

// ---- CORS --------------------------------------------------------------------------------
function allowOrigin(origin: string | null): string | null {
  if (!origin) return null
  if (origin === 'https://ricky731124.github.io') return origin // 正式站 + 測試站(同網域不同路徑)
  if (/^http:\/\/([a-z0-9-]+\.)?localhost(:\d+)?$/.test(origin)) return origin // 開發
  return null
}
function json(body: unknown, status: number, origin: string | null): Response {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (origin) {
    h['Access-Control-Allow-Origin'] = origin
    h.Vary = 'Origin'
  }
  return new Response(JSON.stringify(body), { status, headers: h })
}

// ---- Firebase ID token 驗證 ----------------------------------------------------------------
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
let _jwks: { at: number; keys: Record<string, JsonWebKey> } | null = null

async function googleKeys(): Promise<Record<string, JsonWebKey>> {
  if (_jwks && Date.now() - _jwks.at < 60 * 60 * 1000) return _jwks.keys
  const res = await fetch(JWKS_URL)
  const data = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] }
  const keys: Record<string, JsonWebKey> = {}
  for (const k of data.keys) keys[k.kid] = k
  _jwks = { at: Date.now(), keys }
  return keys
}

function b64urlJson(part: string): Record<string, unknown> {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4)
  const bin = atob(b64)
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes))
}
function b64urlBytes(part: string): Uint8Array {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4)
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

/** 驗證通過回 uid;訪客(匿名登入)、過期、簽章不對一律 null */
async function verifyIdToken(token: string, projectId: string): Promise<string | null> {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const header = b64urlJson(parts[0]) as { alg?: string; kid?: string }
  const claims = b64urlJson(parts[1]) as {
    aud?: string; iss?: string; exp?: number; iat?: number; sub?: string
    firebase?: { sign_in_provider?: string }
  }
  if (header.alg !== 'RS256' || !header.kid) return null
  const jwk = (await googleKeys())[header.kid]
  if (!jwk) return null
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
  if (!ok) return null
  const now = Math.floor(Date.now() / 1000)
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) return null
  if (!claims.exp || claims.exp < now || (claims.iat ?? 0) > now + 60) return null
  if (!claims.sub || claims.firebase?.sign_in_provider === 'anonymous') return null
  return claims.sub
}

// ---- 資料庫(REST,用呼叫者的憑證) -------------------------------------------------------
class Db {
  constructor(private base: string, private token: string) {}
  private url(path: string) {
    return `${this.base.replace(/\/$/, '')}/${path}.json?auth=${encodeURIComponent(this.token)}`
  }
  async get<T>(path: string): Promise<T | null> {
    const res = await fetch(this.url(path))
    if (!res.ok) return null // 沒權限也當作沒有
    return (await res.json()) as T | null
  }
  async put(path: string, value: unknown): Promise<boolean> {
    const res = await fetch(this.url(path), { method: 'PUT', body: JSON.stringify(value) })
    return res.ok
  }
}

type Presence = Record<string, { lastActive?: number; away?: boolean } | true>
type Prefs = { kinds?: Record<string, boolean>; dnd?: DndPrefs } | null

/** 有沒有任何連線「正在看遊戲畫面」(90 秒內有回報、而且不是暫離) */
function watching(p: Presence | null, now: number): boolean {
  return Object.values(p ?? {}).some((c) => c !== true && typeof c?.lastActive === 'number' && now - c.lastActive < WATCH_WINDOW_MS && c.away !== true)
}
const kindOn = (prefs: Prefs, kind: string) => prefs?.kinds?.[kind] !== false

async function pushAll(env: Env, subs: Record<string, PushSub> | null, payload: unknown, opts: { ttl: number; urgency?: 'normal' | 'high'; topic?: string }): Promise<SendResult[]> {
  // 去掉開頭的 BOM:Windows PowerShell 管線上傳 secret 時會偷加
  const vapid = { privateJwk: JSON.parse(env.VAPID_PRIVATE_JWK.replace(/^﻿/, '').trim()) as JsonWebKey, publicKey: env.VAPID_PUBLIC_KEY, subject: env.VAPID_SUBJECT }
  const list = Object.values(subs ?? {}).filter((s) => s?.endpoint && s.keys?.p256dh && s.keys?.auth)
  return Promise.all(list.map((s) => sendPush(s, payload, vapid, opts).catch(() => ({ endpoint: s.endpoint, status: 0, gone: false }))))
}

// ---- 三個 API ------------------------------------------------------------------------------
async function handleInvite(env: Env, db: Db, me: string, to: string): Promise<Record<string, unknown>> {
  if (!to || to === me || !/^[A-Za-z0-9_-]{6,64}$/.test(to)) return { error: 'bad-to' }
  const now = Date.now()
  const [friend, inv] = await Promise.all([
    db.get<{ since: number }>(`friends/${me}/${to}`),
    db.get<{ ts: number; status: string; name: string; roomType: string }>(`invites/${to}/${me}`),
  ])
  if (!friend) return { error: 'not-friend' }
  if (!inv || inv.status !== 'pending' || typeof inv.ts !== 'number' || now - inv.ts > INVITE_FRESH_MS) return { skipped: 'no-fresh-invite' }
  const [presence, prefs, subs] = await Promise.all([
    db.get<Presence>(`presence/${to}`),
    db.get<Prefs>(`pushPrefs/${to}`),
    db.get<Record<string, PushSub>>(`pushSubs/${to}`),
  ])
  if (watching(presence, now)) return { skipped: 'watching' } // 他在看畫面 → 橫幅就夠了(E4)
  if (!kindOn(prefs, 'invite')) return { skipped: 'kind-off' } // E3
  if (inDnd(prefs?.dnd, now)) return { skipped: 'dnd' } // §8.2:勿擾中直接不送、不補送
  if (!subs || !Object.keys(subs).length) return { sent: 0, devices: 0 }
  // 同一筆邀請只推一次(重複呼叫不會讓對方手機一直響);用呼叫者自己的 users/{me} 記
  const last = await db.get<{ to?: string; ts?: number }>(`users/${me}/lastInvitePush`)
  if (last?.to === to && last.ts === inv.ts) return { skipped: 'dup' }
  await db.put(`users/${me}/lastInvitePush`, { to, ts: inv.ts })
  const results = await pushAll(env, subs, {
    title: TITLE,
    body: `${inv.name || '好友'} 邀請你對戰,點我加入`,
    url: `./?invite=${me}`,
    tag: `invite-${me}`,
    kind: 'invite',
    from: me,
  }, { ttl: 120, urgency: 'high' })
  return { sent: results.filter((r) => r.status >= 200 && r.status < 300).length, gone: results.filter((r) => r.gone).length, devices: results.length, statuses: results.map((r) => r.status) }
}

async function handleOnline(env: Env, db: Db, me: string): Promise<Record<string, unknown>> {
  const now = Date.now()
  const last = await db.get<number>(`users/${me}/onlineNoticeAt`)
  if (typeof last === 'number' && now - last < ONLINE_NOTICE_COOLDOWN_MS) return { skipped: 'cooldown' }
  await db.put(`users/${me}/onlineNoticeAt`, { '.sv': 'timestamp' })
  const [name, friends] = await Promise.all([
    db.get<string>(`cards/${me}/displayName`),
    db.get<Record<string, unknown>>(`friends/${me}`),
  ])
  let sent = 0
  const why: string[] = [] // 每個好友的結果(除錯用:watching / kind-off / 狀態碼)
  for (const f of Object.keys(friends ?? {}).slice(0, 20)) {
    const [presence, prefs, subs] = await Promise.all([
      db.get<Presence>(`presence/${f}`),
      db.get<Prefs>(`pushPrefs/${f}`),
      db.get<Record<string, PushSub>>(`pushSubs/${f}`),
    ])
    if (watching(presence, now)) { why.push('watching'); continue } // 在看畫面的人看好友鈕就知道(E7)
    if (!kindOn(prefs, 'online')) { why.push('kind-off'); continue }
    if (inDnd(prefs?.dnd, now)) { why.push('dnd'); continue }
    const rs = await pushAll(env, subs, {
      title: TITLE,
      body: `${name || '你的好友'} 上線了,來找他玩吧`,
      url: './',
      tag: `online-${me}`,
      kind: 'online',
      from: me,
    }, { ttl: 600 })
    sent += rs.filter((r) => r.status >= 200 && r.status < 300).length
    why.push(rs.length ? rs.map((r) => r.status).join('/') : 'no-device')
  }
  return { sent, why }
}

async function handleTest(env: Env, db: Db, me: string): Promise<Record<string, unknown>> {
  const subs = await db.get<Record<string, PushSub>>(`pushSubs/${me}`)
  const results = await pushAll(env, subs, {
    title: TITLE,
    body: '推播測試成功!之後好友邀你對戰、好友上線都會這樣通知你',
    url: './',
    tag: 'test',
    kind: 'test',
  }, { ttl: 60, urgency: 'high' })
  return { sent: results.filter((r) => r.status >= 200 && r.status < 300).length, gone: results.filter((r) => r.gone).length, devices: results.length, statuses: results.map((r) => r.status) }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const origin = allowOrigin(req.headers.get('Origin'))
    if (req.method === 'OPTIONS') {
      if (!origin) return new Response(null, { status: 403 })
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        },
      })
    }
    const path = new URL(req.url).pathname
    if (req.method === 'GET' && path === '/') return new Response('shp-push ok')
    if (req.method !== 'POST' || !origin) return json({ error: 'forbidden' }, 403, origin)

    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const me = token ? await verifyIdToken(token, env.FB_PROJECT_ID).catch(() => null) : null
    if (!me) return json({ error: 'unauthorized' }, 401, origin)
    const db = new Db(env.FB_DB_URL, token)
    const body = (await req.json().catch(() => ({}))) as { to?: string }

    try {
      if (path === '/invite') return json(await handleInvite(env, db, me, String(body.to ?? '')), 200, origin)
      if (path === '/online') return json(await handleOnline(env, db, me), 200, origin)
      if (path === '/test') return json(await handleTest(env, db, me), 200, origin)
      return json({ error: 'not-found' }, 404, origin)
    } catch (e) {
      console.error('push worker error', path, e instanceof Error ? `${e.name}: ${e.message}` : String(e)) // 看 wrangler tail
      return json({ error: 'server' }, 500, origin)
    }
  },
}
