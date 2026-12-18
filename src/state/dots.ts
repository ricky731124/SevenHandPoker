import { todayStr, type Profile } from '../platform/profile'
import { ACHIEVEMENTS, earnedTier, metricValues, pendingClaims } from '../game/achievements'
import { seenTabSig, SHOP_TAB_SIGS, SHOP_TABS } from './shopCatalog'
import type { ShopTab } from './appStore'
import { ALL_SUB_STAGE_IDS } from '../game/campaign'
import { achStatsOf } from './achStats'
import { LATEST_ANNOUNCE } from '../ui/announcements'

/** 目前開放的主線小關數。 */
export const CAMPAIGN_RELEASED = ALL_SUB_STAGE_IDS.length

/**
 * 紅點(2026-12-02)。全部由 profile.seen 算出來(存 DB,換裝置也一致)。
 *  - 個人化:註冊玩家 = 有成就獎勵可領;訪客 = 有沒看過的新成就;另加 新特殊卡 / 新頭像(被動拿到的)
 *  - 每日任務:註冊玩家 = 今天還沒簽到;訪客 = 今天還沒打開過、或打開後又完成了新任務
 *  - 公告:最新一筆日期沒看過;商城:上架商品變了
 *  - 主線(開始遊戲 / 主線任務):開了新關卡,且上次看地圖時開放的關卡已全部過完(卡在前面的人不亮);打開地圖就消失
 * seen.init 之前(舊帳號第一次載入、寫入中)一律不亮,免得閃一下。
 */

export const DAILY_KEYS = ['signin', 'match', 'pvpWin1', 'pvpWin2'] as const

/** 商城紅點分頁籤記(12/18):每個頁籤一個商品簽名,上新 → 那頁的簽名變 → 那頁 + 商城按鈕亮紅點,切到那頁才消。 */
function shopTabDots(p: Profile): Record<ShopTab, boolean> {
  const out = {} as Record<ShopTab, boolean>
  for (const t of SHOP_TABS) out[t] = seenTabSig(p.seen, t) !== SHOP_TAB_SIGS[t]
  return out
}

function tiersOf(p: Profile): Record<string, number> {
  const m = metricValues(achStatsOf(p))
  const out: Record<string, number> = {}
  for (const fam of ACHIEVEMENTS) out[fam.id] = earnedTier(fam, p.unlocked.achievements[fam.id], m[fam.metric])
  return out
}

/** 今天已完成幾個每日任務。 */
export function dailyDoneCount(p: Profile, today = todayStr()): number {
  if (p.daily?.date !== today) return 0
  return DAILY_KEYS.filter((k) => !!p.daily[k]).length
}

export interface Dots {
  /** 訪客:有新階數、還沒看過的成就 id */
  achNew: string[]
  /** 個人化 → 成就 頁籤 */
  ach: boolean
  cards: string[]
  avatars: string[]
  /** 主畫面「個人化」按鈕 */
  personalize: boolean
  daily: boolean
  announce: boolean
  /** 商城按鈕(任何一頁有紅點) */
  shop: boolean
  /** 商城各頁籤 */
  shopTabs: Record<ShopTab, boolean>
  campaign: boolean
}

const NONE: Dots = { achNew: [], ach: false, cards: [], avatars: [], personalize: false, daily: false, announce: false, shop: false, shopTabs: { sticker: false, item: false, home: false }, campaign: false }

/** 主線紅點:有新開放的小關,而且上次看地圖時開放的最後一關已經過了(線性解鎖 → 前面全過)。 */
export function campaignDot(p: Profile, released = CAMPAIGN_RELEASED, ids = ALL_SUB_STAGE_IDS): boolean {
  const seen = p.seen.campaign
  if (!seen || released <= seen) return false
  return !!p.progress.stageClearedAt?.[ids[seen - 1]]
}

export function computeDots(p: Profile | null, today = todayStr()): Dots {
  if (!p || !p.seen.init) return NONE
  const registered = !p.isAnonymous
  const tiers = tiersOf(p)
  const achNew = registered ? [] : ACHIEVEMENTS.filter((f) => (tiers[f.id] ?? 0) > (p.seen.ach[f.id] ?? 0)).map((f) => f.id)
  const ach = registered ? pendingClaims(tiers, p.achClaimed ?? {}).length > 0 : achNew.length > 0
  const cards = Object.keys(p.unlocked.specialCards).filter((id) => !p.seen.cards[id])
  const avatars = Object.keys(p.unlocked.avatars).filter((id) => !p.seen.avatars[id])
  let daily: boolean
  if (registered) daily = !(p.daily?.date === today && p.daily?.signin)
  else {
    const [d, n] = p.seen.daily.split(':')
    daily = d !== today || dailyDoneCount(p, today) > Number(n || 0)
  }
  const shopTabs = shopTabDots(p)
  return {
    achNew,
    ach,
    cards,
    avatars,
    personalize: ach || cards.length > 0 || avatars.length > 0,
    daily,
    announce: !!LATEST_ANNOUNCE && p.seen.announce !== LATEST_ANNOUNCE,
    shop: SHOP_TABS.some((t) => shopTabs[t]),
    shopTabs,
    campaign: campaignDot(p),
  }
}

/** 舊帳號 / 新帳號第一次載入:現有的全部當看過(每日任務除外 → 訪客的簽到紅點照亮)。 */
export function seenInitPatch(p: Profile): Record<string, unknown> {
  const tiers = tiersOf(p)
  const ach: Record<string, number> = {}
  for (const [id, t] of Object.entries(tiers)) if (t > 0) ach[id] = t
  return {
    init: true,
    cards: { ...p.unlocked.specialCards },
    avatars: { ...p.unlocked.avatars },
    ach,
    announce: LATEST_ANNOUNCE,
    shop: SHOP_TAB_SIGS.sticker,
    shopTabs: { ...SHOP_TAB_SIGS },
    campaign: CAMPAIGN_RELEASED,
  }
}

/** 訪客看過成就頁 → 記下目前每個成就的階數。 */
export function seenAchPatch(p: Profile): Record<string, unknown> {
  const tiers = tiersOf(p)
  const ach: Record<string, number> = {}
  for (const [id, t] of Object.entries(tiers)) if (t > 0) ach[id] = t
  return { ach }
}
