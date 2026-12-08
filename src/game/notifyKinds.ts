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

export interface PushPrefs {
  kinds?: Partial<Record<NotifyKindId, boolean>>
}

export function kindOn(prefs: PushPrefs | null | undefined, id: NotifyKindId): boolean {
  const v = prefs?.kinds?.[id]
  if (typeof v === 'boolean') return v
  return NOTIFY_KINDS.find((k) => k.id === id)?.defaultOn ?? true
}

/** 這種通知送不送得到他的手機:至少一台裝置開了推播,而且這個種類沒關。(下一批再加勿擾) */
export const pushReachable = (prefs: PushPrefs | null | undefined, deviceCount: number, id: NotifyKindId): boolean =>
  deviceCount > 0 && kindOn(prefs, id)
