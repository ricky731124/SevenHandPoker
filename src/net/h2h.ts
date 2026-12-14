import { ref, get, update, increment, remove } from 'firebase/database'
import { getDb } from './firebase'
import type { LimitedMode } from '../game/limited'

/**
 * 好友間戰績(FRIENDS-SPEC §8.3):資訊卡「對戰紀錄 3 勝 2 敗」+ 點進去看近 10 場;戰績頁「你的宿敵」。
 *
 * - 總數存在自己這邊 `users/{me}/h2h/{對手 uid}` = { w, l, t }(t = 最後交手時間,宿敵同場數比新舊用)。
 *   只記自己的勝敗(對方那邊由對方自己記)。
 * - 近 10 場明細 `users/{me}/h2hLog/{對手 uid}/{時間}` = { w, k, m?, q? },超過 10 筆刪最舊的。
 *   k = 'quick' 快速配對 / 'friend' 朋友房;m = 限定房玩法;q = 這場有人中離(贏 = 對方跑了、輸 = 我跑了)。
 *   明細從這版上線才開始記,以前的場次只有總數。
 * - 所有真人對戰(朋友房、快速配對)都算,快速配對碰到的人機也照記;電腦練習、主線不算。
 * - 跟現有勝負同一個出口:platformStore.recordMatchResult('pvp', …) 記一筆,這裡就跟著記。
 *   所以中離判敗、關分頁下次開 App 補判也一樣算,也一樣只算一次。
 * - 對手是誰:發牌那一刻(useFriendGameHooks)setH2hFoe 記下;同時寫進 localStorage,
 *   關分頁補判時(沒有記憶體狀態)用它。
 */

const KEY = 'shp.h2hFoe'
/** 補判用的紀錄放太久就不信(避免很久以前的對手被算進新的一場) */
const STALE_MS = 24 * 60 * 60 * 1000
export const H2H_LOG_MAX = 10

export type H2hRoom = 'quick' | 'friend'
export interface H2hFoe {
  id: string
  k: H2hRoom
  m?: LimitedMode
}

let _foe: H2hFoe | null = null

/** 這場的真人對手(發牌時呼叫);null = 清掉 */
export function setH2hFoe(foe: H2hFoe | null): void {
  _foe = foe
  try {
    if (foe) localStorage.setItem(KEY, JSON.stringify({ ...foe, ts: Date.now() }))
    else localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

/** 拿走這場的對手(拿一次就清掉,同一場不會記兩次)。replayed = 開 App 補判上次關掉的那場 */
function takeFoe(replayed: boolean): H2hFoe | null {
  let foe: H2hFoe | null = replayed ? null : _foe
  if (!foe) {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Partial<H2hFoe> & { ts?: number }) | null
      if (v?.id && typeof v.ts === 'number' && Date.now() - v.ts < STALE_MS) {
        foe = { id: v.id, k: v.k === 'friend' ? 'friend' : 'quick', ...(v.m ? { m: v.m } : {}) }
      }
    } catch {
      /* ignore */
    }
  }
  setH2hFoe(null)
  return foe
}

/** recordMatchResult('pvp') 時呼叫:記一筆勝 / 敗 + 一筆明細。沒有對手紀錄就不記。
 *  quit = 這場沒打完(有人中離);replayed(補判)一定是我中離。 */
export async function recordH2h(uid: string, won: boolean, replayed: boolean, quit = false): Promise<void> {
  const foe = takeFoe(replayed)
  if (!foe || foe.id === uid) return
  const now = Date.now()
  const entry: H2hLogEntry = { w: won ? 1 : 0, k: foe.k }
  if (foe.m) entry.m = foe.m
  if (quit || replayed) entry.q = 1
  await update(ref(getDb(), `users/${uid}`), {
    [`h2h/${foe.id}/w`]: increment(won ? 1 : 0),
    [`h2h/${foe.id}/l`]: increment(won ? 0 : 1),
    [`h2h/${foe.id}/t`]: now,
    [`h2hLog/${foe.id}/${now}`]: entry,
  })
  // 只留最近 10 筆
  const logRef = ref(getDb(), `users/${uid}/h2hLog/${foe.id}`)
  const all = (await get(logRef)).val() as Record<string, unknown> | null
  const keys = Object.keys(all ?? {}).sort((a, b) => Number(a) - Number(b))
  const extra = keys.slice(0, Math.max(0, keys.length - H2H_LOG_MAX))
  await Promise.all(extra.map((k) => remove(ref(getDb(), `users/${uid}/h2hLog/${foe.id}/${k}`))))
}

export interface H2h {
  w: number
  l: number
  /** 最後交手時間(這版之前的舊紀錄沒有 = 0) */
  t: number
}

export interface H2hLogEntry {
  w: 0 | 1
  k: H2hRoom
  m?: LimitedMode
  q?: 1
}
export interface H2hLogRow extends H2hLogEntry {
  t: number
}

function toH2h(v: Partial<H2h> | null): H2h | null {
  if (!v) return null
  const w = typeof v.w === 'number' ? v.w : 0
  const l = typeof v.l === 'number' ? v.l : 0
  const t = typeof v.t === 'number' ? v.t : 0
  return w + l > 0 ? { w, l, t } : null
}

/** 讀我對某人的戰績(資訊卡用);沒交手過回 null */
export async function fetchH2h(uid: string, foe: string): Promise<H2h | null> {
  return toH2h((await get(ref(getDb(), `users/${uid}/h2h/${foe}`))).val() as Partial<H2h> | null)
}

/** 近 10 場明細,新的在前 */
export async function fetchH2hLog(uid: string, foe: string): Promise<H2hLogRow[]> {
  const v = (await get(ref(getDb(), `users/${uid}/h2hLog/${foe}`))).val() as Record<string, H2hLogEntry> | null
  return Object.entries(v ?? {})
    .map(([t, e]) => ({ ...e, t: Number(t) }))
    .filter((r) => Number.isFinite(r.t))
    .sort((a, b) => b.t - a.t)
    .slice(0, H2H_LOG_MAX)
}

/** 你的宿敵:交手最多的前 n 位(同場數 → 最近交手的在前) */
export function topRivals(all: Record<string, Partial<H2h>> | null, n = 4): { id: string; h: H2h }[] {
  return Object.entries(all ?? {})
    .map(([id, v]) => ({ id, h: toH2h(v) }))
    .filter((r): r is { id: string; h: H2h } => !!r.h)
    .sort((a, b) => b.h.w + b.h.l - (a.h.w + a.h.l) || b.h.t - a.h.t)
    .slice(0, n)
}

export async function fetchRivals(uid: string, n = 4): Promise<{ id: string; h: H2h }[]> {
  const v = (await get(ref(getDb(), `users/${uid}/h2h`))).val() as Record<string, Partial<H2h>> | null
  return topRivals(v, n)
}
