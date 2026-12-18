import type { Profile } from '../platform/profile'
import { THEMES, type Theme } from '../ui/theme/themes'

/**
 * 主畫面主題免費試用(12/18):
 *  - 每個付費主題、每個帳號可以試用一次 TRIAL_DAYS 天:預覽裡按〔免費試用 3 天〕→ 記到期時間 + 直接換上(含音樂、特效)。
 *  - 試用期間主畫面左下顯示「試用中・剩 N 天」;到期自動換回原本的主題(themeStore 會在到期那一刻重算)。
 *  - 到期後(沒買)回主畫面跳一次「試用結束」提示,附〔去商城〕〔不用了〕;看過記在 seen/trialEnd/{id}。
 *  - 試用中 / 試用後買了 → 跟一般買到的一樣(equipped.theme 本來就是它,直接接著用)。
 * 時間用這台裝置的時鐘(改時鐘能多玩幾天,影響不大,不擋)。
 */
export const TRIAL_DAYS = 3
export const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000

const owns = (p: Profile, id: string): boolean => (THEMES[id]?.price ?? 1) === 0 || !!p.unlocked.themes?.[id]

/** 試用到期時間(沒試用過 = undefined) */
export function trialEnd(p: Profile | null, id: string): number | undefined {
  return p?.themeTrials?.[id]
}

/** 正在試用(沒買、還沒到期) */
export function trialActive(p: Profile | null, id: string, now = Date.now()): boolean {
  if (!p || owns(p, id)) return false
  const end = trialEnd(p, id)
  return !!end && now < end
}

/** 這個主題現在能不能用(免費 / 買過 / 試用中) */
export function canUseTheme(p: Profile, id: string, now = Date.now()): boolean {
  return owns(p, id) || trialActive(p, id, now)
}

/** 還能不能開始試用(付費、沒買、沒試用過) */
export function canStartTrial(p: Profile | null, id: string): boolean {
  if (!p || !THEMES[id] || THEMES[id].price <= 0) return false
  return !owns(p, id) && trialEnd(p, id) === undefined
}

/** 「剩 3 天」「剩 5 小時」「剩不到 1 小時」 */
export function trialLeftText(end: number, now = Date.now()): string {
  const ms = end - now
  if (ms <= 0) return '已結束'
  const h = ms / 3600000
  if (h >= 24) return `剩 ${Math.ceil(h / 24)} 天`
  if (h >= 1) return `剩 ${Math.floor(h)} 小時`
  return '剩不到 1 小時'
}

/** 下一個試用到期時間(themeStore 在這個時間點重算要用哪個主題) */
export function nextTrialExpiry(p: Profile | null, now = Date.now()): number | null {
  let next: number | null = null
  for (const end of Object.values(p?.themeTrials ?? {})) if (end > now && (next === null || end < next)) next = end
  return next
}

/** 試用結束、沒買、還沒看過提示的主題(要跳「試用結束」) */
export function endedTrialToNotify(p: Profile | null, now = Date.now()): Theme | null {
  if (!p) return null
  for (const [id, end] of Object.entries(p.themeTrials ?? {})) {
    if (end <= now && THEMES[id] && !owns(p, id) && !p.seen.trialEnd?.[id]) return THEMES[id]
  }
  return null
}
