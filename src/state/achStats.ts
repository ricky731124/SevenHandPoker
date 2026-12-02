/**
 * 成就用的 stats = profile.stats + 由 profile 現況算出來的幾個值(不另外寫進 DB,永遠跟現況一致):
 *  - stagesCleared:主線通關的大關數(三小關全過)→ 過關斬將
 *  - paidStickers:擁有的付費貼圖張數 → 貼圖集冊
 *  - diamondsEarned:累計獲得鑽石,至少 = 目前餘額(跟排行榜「積鑽達人」同一個算法)→ 富甲一方
 * 所有「依 profile 算成就階數」的地方都要用這支,不要直接拿 p.stats。
 */
import type { Profile } from '../platform/profile'
import { CAMPAIGN } from '../game/campaign'
import { ALL_PAID_STICKER_IDS } from '../game/stickers'

export function stagesClearedOf(p: Pick<Profile, 'progress'>): number {
  const at = p.progress?.stageClearedAt ?? {}
  return CAMPAIGN.filter((s) => s.subStages.length > 0 && s.subStages.every((ss) => !!at[ss.id])).length
}

export function achStatsOf(p: Profile): Record<string, number> {
  const s = p.stats ?? {}
  return {
    ...s,
    stagesCleared: stagesClearedOf(p),
    paidStickers: ALL_PAID_STICKER_IDS.filter((id) => !!p.unlocked?.emojis?.[id]).length,
    diamondsEarned: Math.max(s.diamondsEarned ?? 0, p.diamonds ?? 0),
  }
}

/** 本機日期字串 YYYY-MM-DD → 天數編號(連續簽到用;只比相鄰,時區無所謂)。 */
export function dayIndex(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return Math.round(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000)
}

/**
 * 今天簽到後的連續天數:昨天有簽 → +1;今天已經記過 → 不變;其他 → 從 1 開始。
 * 回傳要寫進 stats 的三個值。
 */
export function signinStreakAfter(stats: Record<string, number>, today: string): { signinStreak: number; signinBest: number; signinLast: number } {
  const idx = dayIndex(today)
  const last = stats.signinLast ?? 0
  const cur = stats.signinStreak ?? 0
  const signinStreak = last === idx ? Math.max(1, cur) : last === idx - 1 ? cur + 1 : 1
  return { signinStreak, signinBest: Math.max(stats.signinBest ?? 0, signinStreak), signinLast: idx }
}

/** 目前還有效的連續簽到天數(昨天或今天有簽才算;給結算「快要達成」用)。 */
export function currentSigninStreak(stats: Record<string, number>, today: string): number {
  const idx = dayIndex(today)
  const last = stats.signinLast ?? 0
  return last === idx || last === idx - 1 ? stats.signinStreak ?? 0 : 0
}
