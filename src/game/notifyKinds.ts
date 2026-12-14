/**
 * 通知種類表(docs/FRIENDS-SPEC.md §2.5、A2、E1~E3)。
 *
 * 這裡的開關**只管手機要不要彈通知**,遊戲內的橫幅一律照常(E3)。
 * 細項視窗照這張表畫開關;推播伺服器送之前照這張表查玩家設定。
 * 之後使用者整理出「統一的通知清單」,加新種類就是在這裡多一列。
 *
 * - 「推播通知」開 / 關 = **每台裝置各自**:這台有訂閱(`pushSubs/{uid}/{deviceId}`)就是開(E1)。
 * - 細項開關存 `pushPrefs/{uid}/kinds`,**套用到所有裝置**。沒設定過 = 用 defaultOn。
 */
export interface NotifyKind {
  id: NotifyKindId
  /** 細項視窗上的名稱 */
  label: string
  /** 名稱下的小字說明 */
  desc: string
  /** 沒設定過時的預設值 */
  defaultOn: boolean
}

export type NotifyKindId = 'online' | 'invite'

export const NOTIFY_KINDS: readonly NotifyKind[] = [
  { id: 'online', label: '好友上線', desc: '好友上線時通知你(同一個好友 3 小時最多一次)', defaultOn: true },
  { id: 'invite', label: '好友邀戰', desc: '好友邀你對戰時通知你;關掉後在遊戲裡一樣看得到邀請', defaultOn: true },
]

/**
 * 勿擾時段(FRIENDS-SPEC §8.2)。只擋手機通知,遊戲內照常;勿擾中的通知直接不送、不補送。
 * from / to 是玩家手機的當地時間 "HH:MM",可以跨午夜(23:00~08:00);一樣 = 整天。
 * tz = 存檔那一刻手機的時區(比 UTC 快幾分鐘,台灣 480),伺服器用它換算。
 */
export interface DndPrefs {
  on: boolean
  from: string
  to: string
  tz: number
}
export const DND_DEFAULT: DndPrefs = { on: false, from: '23:00', to: '08:00', tz: 480 }

export interface PushPrefs {
  kinds?: Partial<Record<NotifyKindId, boolean>>
  dnd?: DndPrefs
}

export function kindOn(prefs: PushPrefs | null | undefined, id: NotifyKindId): boolean {
  const v = prefs?.kinds?.[id]
  if (typeof v === 'boolean') return v
  return NOTIFY_KINDS.find((k) => k.id === id)?.defaultOn ?? true
}

/** "HH:MM" → 一天中的第幾分鐘;格式不對回 null */
export function hhmmToMin(s: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? '')
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  return h < 24 && mi < 60 ? h * 60 + mi : null
}

/** 現在(nowMs)是不是在他的勿擾時段裡 */
export function inDnd(dnd: DndPrefs | null | undefined, nowMs: number): boolean {
  if (!dnd?.on) return false
  const from = hhmmToMin(dnd.from)
  const to = hhmmToMin(dnd.to)
  if (from === null || to === null) return false
  const tz = typeof dnd.tz === 'number' ? dnd.tz : DND_DEFAULT.tz
  const local = (((Math.floor(nowMs / 60000) + tz) % 1440) + 1440) % 1440
  if (from === to) return true // 一樣 = 整天
  return from < to ? local >= from && local < to : local >= from || local < to
}

/** 這種通知現在送不送得到他的手機:至少一台裝置開了推播、這個種類沒關、不在勿擾時段 */
export const pushReachable = (prefs: PushPrefs | null | undefined, deviceCount: number, id: NotifyKindId, nowMs: number = Date.now()): boolean =>
  deviceCount > 0 && kindOn(prefs, id) && !inDnd(prefs?.dnd, nowMs)
