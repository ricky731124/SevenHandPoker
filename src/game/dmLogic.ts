/**
 * 好友私訊的純邏輯(FRIENDS-SPEC §8.4)。資料層在 src/net/dms.ts。
 */

/** 每段對話留最近幾則 */
export const DM_KEEP = 50
/** 一則文字最多幾個字 */
export const DM_TEXT_MAX = 60
/** 跳出來的黑底小條停多久 */
export const DM_FLASH_MS = 4000

export interface DmMsg {
  id: string
  /** 發話人 uid */
  f: string
  /** 文字 */
  t?: string
  /** 貼圖 id */
  s?: string
  ts: number
}

/** 兩人共用的對話 id:uid 排序後用 "_" 接起來(資料庫規則也照這個認人) */
export function dmConvId(a: string, b: string): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`
}

/** 只留最後 DM_KEEP 則(訂閱多拿的緩衝不顯示) */
export function visibleDms(msgs: DmMsg[]): DmMsg[] {
  return msgs.length > DM_KEEP ? msgs.slice(msgs.length - DM_KEEP) : msgs
}

/** 對方傳來、我還沒讀的則數 */
export function dmUnread(msgs: DmMsg[], peer: string, readTs: number | undefined): number {
  const read = readTs ?? 0
  let n = 0
  for (const m of visibleDms(msgs)) if (m.f === peer && m.ts > read) n++
  return n
}

/** 對話最後一則的時間(標已讀用;0 = 沒有訊息) */
export function lastDmTs(msgs: DmMsg[]): number {
  return msgs.length ? msgs[msgs.length - 1].ts : 0
}

/**
 * 這次更新裡「新來的、對方傳的」訊息(跳黑底小條用)。
 * `seen` = 上次看過的 id;null = 第一次載入 → 一律不算新(離線時收到的不補跳)。
 */
export function freshIncoming(seen: Set<string> | null, msgs: DmMsg[], peer: string): DmMsg[] {
  if (!seen) return []
  return msgs.filter((m) => m.f === peer && !seen.has(m.id))
}

/** 黑底小條 / 對話列預覽的文字 */
export function dmPreview(m: Pick<DmMsg, 't' | 's'>, stickerName?: string): string {
  if (m.s) return `[${stickerName ?? '貼圖'}]`
  return m.t ?? ''
}
