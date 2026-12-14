/**
 * 彈幕「同時顯示幾行」的規則（純函式，方便測試；DanmakuLayer 用它）。
 * 2026-10 使用者定案：
 *   - 同時最多 DANMAKU_MAX_LINES 行，新的從最下面進、整串往上推。
 *   - 正常情況每行顯示 DANMAKU_LIFE_MS（15 秒）後自己滑掉。
 *   - 已經滿行又來新的 → 不排隊等，最舊的那行立刻被擠掉（就算還沒滿 15 秒）。
 * 2026-12 (FRIENDS-SPEC §8.6)：貼圖那條佔 2 行高 → 用「行數」算(weight),不是條數。
 */
export const DANMAKU_MAX_LINES = 6
export const DANMAKU_LIFE_MS = 15000
/** 貼圖彈幕佔幾行高 */
export const DANMAKU_STICKER_ROWS = 2

/** 把新進的彈幕接到目前顯示的後面；超過上限(行數)就從最舊(最上面)開始擠掉。回傳新的顯示串 + 被擠掉的。 */
export function admitLines<T>(cur: T[], incoming: T[], max = DANMAKU_MAX_LINES, rows: (x: T) => number = () => 1): { lines: T[]; dropped: T[] } {
  const all = [...cur, ...incoming]
  let total = all.reduce((n, x) => n + rows(x), 0)
  let cut = 0
  while (total > max && cut < all.length - 1) {
    total -= rows(all[cut])
    cut++
  }
  return { lines: all.slice(cut), dropped: all.slice(0, cut) }
}
