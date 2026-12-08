import { ref, set, remove, get, update, serverTimestamp } from 'firebase/database'
import { getDb } from '../net/firebase'
import { currentUser } from './auth'
import { isInAppBrowser, isIOS, isStandalone } from './pwa'

/**
 * 推播通知(網頁端,FRIENDS-SPEC §2.5 / §4.3)。
 * - 開關是「每台裝置各自開」:這台有推播訂閱 + pushSubs/{uid}/{deviceId} 有資料 = 開。
 * - 細項(好友上線 / 好友邀戰)存 pushPrefs/{uid},套用到所有裝置(在 net/friends.ts)。
 * - 送推播由 Cloudflare Worker 做(worker/),這裡只負責呼叫。
 */

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined
const PUSH_URL = (import.meta.env.VITE_PUSH_URL as string | undefined)?.replace(/\/$/, '')
const DEVICE_KEY = 'shp.deviceId'
const MAX_DEVICES = 5

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY)
    if (!id) {
      id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
      localStorage.setItem(DEVICE_KEY, id)
    }
    // 測試站跟正式站同網域(localStorage 共用),但推播訂閱各自一份 → 分開記,別互相蓋掉
    return import.meta.env.BASE_URL.includes('-test') ? `${id}t` : id
  } catch {
    return 'd-unknown'
  }
}

/** 這個環境能不能收推播;不能的話回原因(畫面照原因給引導)。 */
export type PushBlock = null | 'inapp' | 'ios-home' | 'unsupported' | 'denied' | 'no-config'
export function pushBlock(): PushBlock {
  if (!VAPID_PUBLIC_KEY || !PUSH_URL) return 'no-config'
  if (isInAppBrowser() && !isStandalone()) return 'inapp' // LINE / FB 內建瀏覽器收不到
  if (isIOS() && !isStandalone()) return 'ios-home' // iOS 要先加到主畫面(16.4+)
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  return null
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
  if (existing) return existing
  // 正式版開 App 時就註冊了;開發模式平常不註冊(pwa.ts),要用推播時才補
  await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
  return navigator.serviceWorker.ready
}

function urlB64ToUint8(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

async function currentSub(): Promise<PushSubscription | null> {
  if (pushBlock() && pushBlock() !== 'denied') return null
  try {
    const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
    return (await reg?.pushManager.getSubscription()) ?? null
  } catch {
    return null
  }
}

async function writeSub(uid: string, sub: PushSubscription): Promise<void> {
  const j = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } }
  if (!j.endpoint || !j.keys?.p256dh || !j.keys?.auth) throw new Error('bad subscription')
  await set(ref(getDb(), `pushSubs/${uid}/${deviceId()}`), {
    endpoint: j.endpoint,
    keys: { p256dh: j.keys.p256dh, auth: j.keys.auth },
    ts: serverTimestamp(),
  })
  // 每個帳號最多留 5 台(最新的優先)
  const all = ((await get(ref(getDb(), `pushSubs/${uid}`))).val() ?? {}) as Record<string, { ts?: number }>
  const ids = Object.keys(all).sort((a, b) => (all[b]?.ts ?? 0) - (all[a]?.ts ?? 0))
  if (ids.length > MAX_DEVICES) await update(ref(getDb(), `pushSubs/${uid}`), Object.fromEntries(ids.slice(MAX_DEVICES).map((id) => [id, null])))
}

/** 這台裝置的推播是不是開著(有訂閱,而且資料庫有這台的紀錄)。 */
export async function isPushOn(uid: string): Promise<boolean> {
  const sub = await currentSub()
  if (!sub || Notification.permission !== 'granted') return false
  try {
    return (await get(ref(getDb(), `pushSubs/${uid}/${deviceId()}`))).exists()
  } catch {
    return false
  }
}

export type EnableResult = 'ok' | 'denied' | 'dismissed' | 'error' | Exclude<PushBlock, null>

/** 開推播:問權限 → 訂閱 → 寫 pushSubs。要在使用者點按鈕的當下呼叫(瀏覽器規定)。 */
export async function enablePush(uid: string): Promise<EnableResult> {
  const block = pushBlock()
  if (block) return block
  try {
    const perm = await Notification.requestPermission()
    if (perm === 'denied') return 'denied'
    if (perm !== 'granted') return 'dismissed'
    const reg = await registration()
    let sub = await reg.pushManager.getSubscription()
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(VAPID_PUBLIC_KEY!) })
    await writeSub(uid, sub)
    return 'ok'
  } catch {
    return 'error'
  }
}

/** 關推播:取消這台的訂閱、刪 pushSubs/{uid}/{deviceId}。 */
export async function disablePush(uid: string): Promise<void> {
  try {
    await (await currentSub())?.unsubscribe()
  } catch {
    /* ignore */
  }
  await removeDeviceSub(uid)
}

/** 登出前呼叫(還有權限時):這台不再收這個帳號的通知。 */
export async function removeDeviceSub(uid: string): Promise<void> {
  try {
    await remove(ref(getDb(), `pushSubs/${uid}/${deviceId()}`))
  } catch {
    /* best-effort */
  }
}

/** 每次開 App:這台開著推播的話,把最新的訂閱寫回去(訂閱可能被瀏覽器換掉)。 */
export async function refreshPushSub(uid: string): Promise<void> {
  try {
    if (Notification.permission !== 'granted') return
    const sub = await currentSub()
    if (!sub) return
    const node = await get(ref(getDb(), `pushSubs/${uid}/${deviceId()}`))
    if (!node.exists()) return // 這台之前按過「關」(或登出過)→ 尊重
    const j = sub.toJSON() as { endpoint?: string }
    if ((node.val() as { endpoint?: string }).endpoint !== j.endpoint) await writeSub(uid, sub)
  } catch {
    /* best-effort */
  }
}

/** 呼叫推播伺服器(帶 Firebase 登入憑證)。失敗不影響主流程。 */
export async function callPush(path: '/invite' | '/online' | '/test', body: Record<string, unknown> = {}): Promise<Record<string, unknown> | null> {
  const user = currentUser()
  if (!PUSH_URL || !user || user.isAnonymous) return null
  try {
    const token = await user.getIdToken()
    const res = await fetch(`${PUSH_URL}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await res.json().catch(() => null)) as Record<string, unknown> | null
  } catch {
    return null
  }
}
