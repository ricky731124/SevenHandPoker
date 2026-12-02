import { describe, expect, it } from 'vitest'
import type { Card, Rank, Suit } from './cards'
import { createGame } from './state'
import {
  ACH_MAX_POINTS,
  detectUnlocks,
  earnedTier,
  getAchievement,
  matchHandTypeCounts,
  metricValues,
  nearestGoal,
  pendingClaims,
  rewardBetween,
  showcaseIds,
  tierFor,
  tierReward,
  unlockTimes,
  type AchMetric,
} from './achievements'

const c = (suit: Suit, rank: Rank): Card => ({ id: `${suit}${rank}`, suit, rank })

const METRICS = (over: Partial<Record<AchMetric, number>> = {}): Record<AchMetric, number> => ({ ...metricValues({}), ...over })

describe('tierFor — 銅/銀/金 門檻', () => {
  const th: [number, number, number] = [3, 5, 10]
  it('未達銅=0', () => expect(tierFor(2, th)).toBe(0))
  it('達銅=1', () => expect(tierFor(3, th)).toBe(1))
  it('達銀=2', () => expect(tierFor(5, th)).toBe(2))
  it('達金=3', () => expect(tierFor(10, th)).toBe(3))
  it('超過金仍=3', () => expect(tierFor(99, th)).toBe(3))
})

describe('matchHandTypeCounts — 數這場我放了幾組各牌型', () => {
  it('同花/葫蘆/鐵支/同花順 各一組', () => {
    const g = createGame(1, 'p1')
    const slots = g.slots.map((s) => ({ ...s, p1: [] as Card[], p2: [] as Card[], owner: null }))
    slots[0].p2 = [c('C', 2), c('C', 5), c('C', 7), c('C', 9), c('C', 13)] // flush
    slots[1].p2 = [c('S', 3), c('H', 3), c('D', 3), c('S', 6), c('H', 6)] // full house
    slots[2].p2 = [c('S', 8), c('H', 8), c('D', 8), c('C', 8)] // quads
    slots[3].p2 = [c('C', 4), c('C', 5), c('C', 6), c('C', 7), c('C', 8)] // straight flush
    g.slots = slots
    expect(matchHandTypeCounts(g, 'p2')).toEqual({ flush: 1, fullHouse: 1, quads: 1, straightFlush: 1 })
  })

  it('兩組同花 → flush=2;空格不計', () => {
    const g = createGame(1, 'p1')
    const slots = g.slots.map((s) => ({ ...s, p1: [] as Card[], p2: [] as Card[], owner: null }))
    slots[0].p2 = [c('C', 2), c('C', 5), c('C', 7), c('C', 9), c('C', 13)]
    slots[1].p2 = [c('H', 2), c('H', 5), c('H', 8), c('H', 10), c('H', 12)]
    g.slots = slots
    expect(matchHandTypeCounts(g, 'p2').flush).toBe(2)
  })
})

describe('detectUnlocks — 只在跳到更高階時通知', () => {
  it('首次達成:連勝銀(5) + 同花銅(2)', () => {
    const { updated, newly } = detectUnlocks({}, METRICS({ streak: 5, flush: 2 }))
    expect(updated.streak).toBe(2)
    expect(updated.flush).toBe(1)
    expect(newly.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'flush', tier: 1, from: 0 },
      { id: 'streak', tier: 2, from: 0 },
    ])
  })

  it('已解鎖同階 → 不再通知', () => {
    const { newly } = detectUnlocks({ streak: 2 }, METRICS({ streak: 6 }))
    expect(newly).toEqual([]) // 6 still silver, already had silver
  })

  it('跨階直上金 → 通知一次金', () => {
    const { updated, newly } = detectUnlocks({ streak: 1 }, METRICS({ streak: 10 }))
    expect(updated.streak).toBe(3)
    expect(newly).toEqual([{ id: 'streak', tier: 3, from: 1 }])
  })

  it('白金 / 鑽石:300 勝補判直上白金、600 勝鑽石', () => {
    expect(detectUnlocks({ wins: 3 }, METRICS({ wins: 300 })).newly).toEqual([{ id: 'wins', tier: 4, from: 3 }])
    expect(detectUnlocks({ wins: 3 }, METRICS({ wins: 600 })).updated.wins).toBe(5)
  })

  it('已拿到的永不收回(數值變小、門檻調高都保留)', () => {
    const { updated, newly } = detectUnlocks({ wins: 3 }, METRICS({ wins: 10 }))
    expect(updated.wins).toBe(3)
    expect(newly).toEqual([])
  })

  it('三階的成就不會超過金', () => {
    expect(detectUnlocks({}, METRICS({ flush: 99 })).updated.flush).toBe(3)
  })
})

describe('五階 / 分數 / 領取', () => {
  it('第三階段加 21 個(16 個五階 + 5 個隱藏)→ 總分 45 + 85 = 130', () => expect(ACH_MAX_POINTS).toBe(130))

  it('新手成就:任何對戰場數/勝場 = 真人 + 電腦相加;快速配對另計', () => {
    const v = metricValues({ pvpGames: 1, soloGames: 2, pvpWins: 0, soloWins: 1, quickGames: 1 })
    expect([v.anyGames, v.anyWins, v.quickGames]).toEqual([3, 1, 1])
    const { updated } = detectUnlocks({}, v)
    expect([updated.rookie, updated.firstWin, updated.quickMatch]).toEqual([1, 1, 1])
    expect(pendingClaims(updated, {}).filter((c) => ['rookie', 'firstWin', 'quickMatch'].includes(c.id)).map((c) => c.amount)).toEqual([5, 5, 5])
  })

  it('快要達成:初出茅廬沒解完就一律先顯示(不看 70%);首戰告捷 / 以牌會友不列', () => {
    expect(nearestGoal({}, METRICS({ anyGames: 1, wins: 29 }))).toEqual({ id: 'rookie', value: 1, next: 3, nextTier: 1 })
    expect(nearestGoal({}, METRICS({ anyGames: 2 }))).toEqual({ id: 'rookie', value: 2, next: 3, nextTier: 1 })
    // 這場剛解 → 換一般規則;一般規則下新手 3 個都不列
    expect(nearestGoal({}, METRICS({ anyGames: 3 }), ['rookie'])).toBeNull()
    expect(nearestGoal({ rookie: 1 }, METRICS({ anyGames: 5, anyWins: 0, quickGames: 0 }))).toBeNull()
  })

  it('tierFor 五階', () => {
    const th = [30, 50, 100, 300, 600]
    expect(tierFor(299, th)).toBe(3)
    expect(tierFor(300, th)).toBe(4)
    expect(tierFor(9999, th)).toBe(5)
  })

  it('earnedTier = max(已存, 依數值),夾在階數內', () => {
    const wins = getAchievement('wins')!
    expect(earnedTier(wins, 2, 0)).toBe(2)
    expect(earnedTier(wins, 0, 100)).toBe(3)
    const flush = getAchievement('flush')!
    expect(earnedTier(flush, 5, 0)).toBe(3)
  })

  it('每階獎勵 5/10/20/30/50,跳階一次算多階', () => {
    const wins = getAchievement('wins')!
    expect([1, 2, 3, 4, 5].map((t) => tierReward(wins, t))).toEqual([5, 10, 20, 30, 50])
    expect(rewardBetween(wins, 0, 3)).toBe(35)
    expect(rewardBetween(wins, 3, 5)).toBe(80)
    expect(tierReward({ ...wins, hidden: { hint: 'x' } }, 1)).toBe(20)
  })

  it('pendingClaims:只算已領之後到目前擁有的;沒擁有就沒有', () => {
    const list = pendingClaims({ wins: 3, games: 1, streak: 0 }, { wins: 1 })
    expect(list).toEqual([
      { id: 'games', from: 0, to: 1, amount: 5 },
      { id: 'wins', from: 1, to: 3, amount: 30 },
    ])
    expect(pendingClaims({ wins: 3 }, { wins: 3 })).toEqual([])
  })

  it('showcaseIds:舊的 famId:tier 轉成 famId、去重、最多 3 個、丟掉不存在的', () => {
    expect(showcaseIds(['wins:1', 'wins:3', 'streak:2', 'nope:1', 'games', 'flush'])).toEqual(['wins', 'streak', 'games'])
  })

  it('nearestGoal:挑比例最高、≥70%、排除單場最佳/剛解鎖/滿階', () => {
    // wins 27/30(90%)> games 40/50(80%);flush 是單場最佳 → 不列
    const R = { rookie: 1 } // 新手已解完(否則一律先顯示初出茅廬)
    const v = METRICS({ wins: 27, games: 40, flush: 1, anyGames: 40 })
    expect(nearestGoal({ ...R, games: 1 }, v)).toEqual({ id: 'wins', value: 27, next: 30, nextTier: 1 })
    expect(nearestGoal({ ...R, games: 1 }, v, ['wins'])).toEqual({ id: 'games', value: 40, next: 50, nextTier: 2 })
    // 已有銅 → 看銀門檻 50
    expect(nearestGoal({ ...R, games: 1 }, METRICS({ games: 40 }))).toEqual({ id: 'games', value: 40, next: 50, nextTier: 2 })
    // 剩超過 30% → 沒有
    expect(nearestGoal(R, METRICS({ wins: 20 }))).toBeNull()
    // 滿階不列
    expect(nearestGoal({ ...R, streak: 5 }, METRICS({ streak: 24 }))).toBeNull()
    // 同比例挑剩下最少的:sfDuel 0.8(4/5)vs streak 0.8(4/5)同剩 1 → 先到的;games 24/30 剩 6
    expect(nearestGoal({ ...R, sfDuel: 2 }, METRICS({ sfDuel: 4, games: 24 }))?.id).toBe('sfDuel')
  })

  it('unlockTimes:跳階時中間每一階都記時間', () => {
    expect(unlockTimes([{ id: 'wins', tier: 3, from: 1 }], 123)).toEqual({ 'wins/2': 123, 'wins/3': 123 })
  })
})
