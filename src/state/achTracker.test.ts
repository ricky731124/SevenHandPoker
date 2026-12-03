import { beforeEach, describe, expect, it } from 'vitest'
import type { Card, Rank, Suit } from '../game/cards'
import { createGame, type GameState, type Showdown } from '../game/state'
import { noteSpecial, observeEngine, resetAchTracker, takeMatchEnd } from './achTracker'
import { achStatsOf, currentSigninStreak, signinStreakAfter, stagesClearedOf } from './achStats'
import type { Profile } from '../platform/profile'

const c = (suit: Suit, rank: Rank): Card => ({ id: `${suit}${rank}`, suit, rank })
const noon = new Date(2026, 11, 2, 12, 0)

function game(hand: Card[], over: Partial<GameState> = {}): GameState {
  const g = createGame(11, 'p1')
  return { ...g, hands: { ...g.hands, p1: hand }, ...over }
}

beforeEach(() => resetAchTracker())

describe('achTracker — 對局中追蹤', () => {
  it('偷天換日:發動後換到好牌 → swapLuck;沒發動的換牌不算', () => {
    const g0 = game([c('S', 9), c('H', 9), c('D', 3), c('C', 6)])
    expect(observeEngine(g0, 'p1')).toEqual([])
    noteSpecial('swap')
    const g1 = { ...g0, hands: { ...g0.hands, p1: [c('S', 9), c('H', 9), c('D', 3), c('C', 3)] } }
    expect(observeEngine(g1, 'p1')).toEqual(['swapLuck'])
    // 同一個 engine 再餵 → 不重算
    expect(observeEngine(g1, 'p1')).toEqual([])
    // 沒 noteSpecial 的換牌(例:對手的花色卡不會動我)→ 不算
    const g2 = { ...g1, hands: { ...g1.hands, p1: [c('S', 9), c('H', 9), c('D', 9), c('C', 3)] } }
    expect(observeEngine(g2, 'p1')).toEqual([])
  })

  it('偷窺:下一次補牌變好 → peekLuck,只判一次', () => {
    const g0 = game([c('S', 9), c('H', 4)])
    observeEngine(g0, 'p1')
    noteSpecial('peek')
    const g1 = { ...g0, hands: { ...g0.hands, p1: [c('S', 9), c('H', 4), c('D', 9)] } }
    expect(observeEngine(g1, 'p1')).toEqual(['peekLuck'])
    const g2 = { ...g1, hands: { ...g1.hands, p1: [...g1.hands.p1, c('C', 9)] } }
    expect(observeEngine(g2, 'p1')).toEqual([]) // 已經用掉
  })

  it('幸運777:每格對決只判一次', () => {
    const g0 = game([])
    const slots = g0.slots.map((s, i) => (i === 3 ? { ...s, p1: [c('S', 7), c('H', 7), c('D', 7)], p2: [c('S', 2)], owner: 'p1' as const } : s))
    const g1 = { ...g0, slots, phase: 'showdown' as const, lastShowdown: { slot: 3, winner: 'p1' } as Showdown }
    expect(observeEngine(g1, 'p1')).toEqual(['lucky777'])
    expect(observeEngine({ ...g1 }, 'p1')).toEqual([])
  })

  it('結算:落後 2 枚後逆轉 + 用過讓我看看;拿完就清;新的一局(seed 變)重來', () => {
    const g0 = game([])
    const own = (o: string) => g0.slots.map((s, i) => ({ ...s, owner: ({ '1': 'p1', '2': 'p2', '.': null } as const)[o[i] as '1' | '2' | '.'] }))
    observeEngine({ ...g0, slots: own('22.....') }, 'p1')
    noteSpecial('spy')
    observeEngine({ ...g0, slots: own('2211221'), phase: 'ended', winner: 'p1', winReason: 'boardFull' }, 'p1')
    expect(takeMatchEnd(true, noon).inc).toEqual({ comebackWins: 1, closeWins: 1, spyWins: 1 })
    expect(takeMatchEnd(true, noon).inc).toEqual({}) // 同一場第二次 → 不重複
    observeEngine({ ...createGame(12, 'p1'), phase: 'ended', winner: 'p1', winReason: 'line3', slots: own('111....') }, 'p1')
    expect(takeMatchEnd(true, noon).inc).toEqual({ shutoutWins: 1, line3Wins: 1 })
  })

  it('線上 guest(盤面 seed 一律 0):再玩一場 / 下一間房還是會重新算', () => {
    const g0 = { ...game([]), seed: 0 }
    const own = (o: string) => g0.slots.map((s, i) => ({ ...s, owner: ({ '1': 'p2', '2': 'p1', '.': null } as const)[o[i] as '1' | '2' | '.'] }))
    // 第一場:用讓我看看,三連線贏
    observeEngine(g0, 'p2')
    noteSpecial('spy')
    observeEngine({ ...g0, slots: own('111....'), phase: 'ended', winner: 'p2', winReason: 'line3' }, 'p2')
    expect(takeMatchEnd(true, noon).inc).toEqual({ shutoutWins: 1, line3Wins: 1, spyWins: 1 })
    // 再玩一場(seed 一樣是 0):落後 2 枚後逆轉,7 格放滿
    observeEngine(g0, 'p2')
    observeEngine({ ...g0, slots: own('22.....') }, 'p2')
    observeEngine({ ...g0, slots: own('2211221'), phase: 'ended', winner: 'p2', winReason: 'boardFull' }, 'p2')
    expect(takeMatchEnd(true, noon).inc).toEqual({ comebackWins: 1, closeWins: 1 }) // 上一場的讓我看看不會帶過來
  })

  it('桌上的牌變少 = 新的一局(上一局沒結算也不會帶到這局)', () => {
    const g0 = { ...game([]), seed: 0 }
    const placed = g0.slots.map((s, i) => (i === 0 ? { ...s, p2: [c('S', 2)], p1: [c('H', 3)] } : s))
    observeEngine({ ...g0, slots: placed }, 'p2')
    noteSpecial('spy')
    observeEngine(g0, 'p2') // 新的一局(桌上沒牌了)
    observeEngine({ ...g0, slots: g0.slots.map((s) => ({ ...s, owner: 'p2' as const })), phase: 'ended', winner: 'p2', winReason: 'coins4' }, 'p2')
    expect(takeMatchEnd(true, noon).inc.spyWins).toBeUndefined()
  })
})

describe('achStats — profile 現況算的指標 / 連續簽到', () => {
  const prof = (over: Partial<Profile>): Profile =>
    ({
      progress: { maxStageCleared: null, stageClearedAt: {}, activeSeries: null },
      unlocked: { specialCards: {}, avatars: {}, achievements: {}, emojis: {} },
      stats: {},
      diamonds: 0,
      ...over,
    }) as Profile

  it('大關數 = 三小關全過;累計鑽石至少 = 餘額', () => {
    const at = { 's1-1': 1, 's1-2': 1, 's1-3': 1, 's2-1': 1, 's2-2': 1 }
    expect(stagesClearedOf(prof({ progress: { maxStageCleared: 's2-2', stageClearedAt: at, activeSeries: null } }))).toBe(1)
    expect(achStatsOf(prof({ diamonds: 120, stats: { diamondsEarned: 80 } })).diamondsEarned).toBe(120)
  })

  it('連續簽到:昨天有簽 +1、斷一天從 1、同一天不變;最佳紀錄只增不減', () => {
    const d1 = signinStreakAfter({}, '2026-12-01')
    expect(d1).toMatchObject({ signinStreak: 1, signinBest: 1 })
    const d2 = signinStreakAfter(d1, '2026-12-02')
    expect(d2).toMatchObject({ signinStreak: 2, signinBest: 2 })
    expect(signinStreakAfter(d2, '2026-12-02')).toMatchObject({ signinStreak: 2 })
    const gap = signinStreakAfter(d2, '2026-12-04')
    expect(gap).toMatchObject({ signinStreak: 1, signinBest: 2 })
    // 跨月
    expect(signinStreakAfter(signinStreakAfter({}, '2026-11-30'), '2026-12-01').signinStreak).toBe(2)
    expect(currentSigninStreak(d2, '2026-12-03')).toBe(2)
    expect(currentSigninStreak(d2, '2026-12-04')).toBe(0)
  })
})
