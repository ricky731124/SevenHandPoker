import { describe, expect, it } from 'vitest'
import type { Card, Rank, Suit } from './cards'
import { CATEGORY } from './evaluate'
import { createGame, type GameState, type Showdown, type SlotOwner } from './state'
import { bestHandCategory, drawImproved, isRoyalFlush, lucky777, matchEndIncrements, swapImproved, timeOfDayKey } from './achRules'

const c = (suit: Suit, rank: Rank): Card => ({ id: `${suit}${rank}`, suit, rank })
const joker = (n = 1): Card => ({ id: `JOKER${n}`, suit: 'S', rank: 14, kind: 'joker' })

/** 依 owners 擺一個盤面('1' = p1、'2' = p2、'b' = 平手、'.' = 空) */
function board(owners: string, over: Partial<GameState> = {}): GameState {
  const g = createGame(7, 'p1')
  const map: Record<string, SlotOwner> = { '1': 'p1', '2': 'p2', b: 'both', '.': null }
  const slots = g.slots.map((s, i) => ({ ...s, owner: map[owners[i] ?? '.'] }))
  return { ...g, slots, ...over }
}

describe('bestHandCategory — 整手牌能湊出的最大牌型(只看真牌)', () => {
  it('各牌型', () => {
    expect(bestHandCategory([c('S', 2), c('H', 9)])).toBe(CATEGORY.HIGH_CARD)
    expect(bestHandCategory([c('S', 9), c('H', 9), c('D', 4)])).toBe(CATEGORY.PAIR)
    expect(bestHandCategory([c('S', 9), c('H', 9), c('D', 4), c('C', 4)])).toBe(CATEGORY.TWO_PAIR)
    expect(bestHandCategory([c('S', 9), c('H', 9), c('D', 9)])).toBe(CATEGORY.THREE_KIND)
    expect(bestHandCategory([c('S', 2), c('H', 3), c('D', 4), c('C', 5), c('S', 14)])).toBe(CATEGORY.STRAIGHT) // A2345
    expect(bestHandCategory([c('S', 2), c('S', 5), c('S', 7), c('S', 9), c('S', 13)])).toBe(CATEGORY.FLUSH)
    expect(bestHandCategory([c('S', 9), c('H', 9), c('D', 9), c('C', 4), c('S', 4)])).toBe(CATEGORY.FULL_HOUSE)
    expect(bestHandCategory([c('S', 9), c('H', 9), c('D', 9), c('C', 9)])).toBe(CATEGORY.FOUR_KIND)
    expect(bestHandCategory([c('H', 6), c('H', 7), c('H', 8), c('H', 9), c('H', 10), c('S', 2)])).toBe(CATEGORY.STRAIGHT_FLUSH)
  })
  it('同花 + 順子但不同一組 → 只算同花', () => {
    const hand = [c('S', 2), c('S', 5), c('S', 7), c('S', 9), c('S', 13), c('H', 3), c('D', 4), c('C', 6)]
    expect(bestHandCategory(hand)).toBe(CATEGORY.FLUSH)
  })
  it('鬼牌不算', () => {
    expect(bestHandCategory([c('S', 9), joker()])).toBe(CATEGORY.HIGH_CARD)
    expect(bestHandCategory([joker()])).toBe(CATEGORY.EMPTY)
  })
})

describe('天降甘霖 swapImproved', () => {
  const base = [c('S', 12), c('H', 12), c('D', 12), c('S', 4), c('H', 4), c('C', 8)] // QQQ44 + 8 = 葫蘆
  it('換進來的牌湊成三條(QQQ44 換進 4 → 444),牌型沒變也算', () => {
    const after = [c('S', 12), c('H', 12), c('D', 12), c('S', 4), c('H', 4), c('C', 4)]
    expect(bestHandCategory(after)).toBe(CATEGORY.FULL_HOUSE)
    expect(swapImproved(base, after)).toBe(true)
  })
  it('牌型等級變高(一對 → 兩對)算', () => {
    const before = [c('S', 9), c('H', 9), c('D', 3), c('C', 6)]
    const after = [c('S', 9), c('H', 9), c('D', 3), c('C', 3)]
    expect(swapImproved(before, after)).toBe(true)
  })
  it('同牌型變大(一對 5 → 一對 K)不算', () => {
    const before = [c('S', 5), c('H', 5), c('D', 3), c('C', 13)]
    const after = [c('S', 5), c('H', 5), c('D', 7), c('C', 13)]
    expect(swapImproved(before, after)).toBe(false)
  })
  it('換到鬼牌不算', () => {
    const before = [c('S', 9), c('H', 9), c('D', 3)]
    const after = [c('S', 9), c('H', 9), joker()]
    expect(swapImproved(before, after)).toBe(false)
  })
})

describe('洞燭先機 drawImproved', () => {
  it('補牌後牌型變大才算', () => {
    const before = [c('S', 9), c('H', 3)]
    expect(drawImproved(before, [...before, c('D', 9)])).toBe(true)
    expect(drawImproved(before, [...before, c('D', 10)])).toBe(false)
  })
})

describe('皇家禮炮 isRoyalFlush', () => {
  it('同花 10JQKA 才算;鬼牌湊的不算', () => {
    expect(isRoyalFlush([c('H', 10), c('H', 11), c('H', 12), c('H', 13), c('H', 14)])).toBe(true)
    expect(isRoyalFlush([c('H', 9), c('H', 10), c('H', 11), c('H', 12), c('H', 13)])).toBe(false)
    expect(isRoyalFlush([c('H', 10), c('H', 11), c('H', 12), c('H', 13), joker()])).toBe(false)
    expect(isRoyalFlush([c('H', 10), c('H', 11), c('H', 12), c('S', 13), c('H', 14)])).toBe(false)
  })
})

describe('幸運 777', () => {
  const sd = (slot: number, winner: Showdown['winner']) => ({ slot, winner }) as Showdown
  it('我那疊三張真 7、我贏 → 算;平手 / 輸 / 鬼牌湊的不算', () => {
    const g = board('.......')
    g.slots[2] = { ...g.slots[2], p1: [c('S', 7), c('H', 7), c('D', 7), c('C', 2)], p2: [c('S', 3)] }
    expect(lucky777({ ...g, lastShowdown: sd(2, 'p1') }, 'p1')).toBe(true)
    expect(lucky777({ ...g, lastShowdown: sd(2, 'both') }, 'p1')).toBe(false)
    expect(lucky777({ ...g, lastShowdown: sd(2, 'p2') }, 'p1')).toBe(false)
    const g2 = board('.......')
    g2.slots[2] = { ...g2.slots[2], p1: [c('S', 7), c('H', 7), joker()], p2: [c('S', 3)] }
    expect(lucky777({ ...g2, lastShowdown: sd(2, 'p1') }, 'p1')).toBe(false)
  })
})

describe('結算計數 matchEndIncrements', () => {
  const noon = new Date(2026, 11, 2, 12, 0)
  const base = { me: 'p1' as const, won: true, maxDeficit: 0, usedSpy: false, now: noon }

  it('完封 + 三連線(自然結束)', () => {
    const e = board('111....', { phase: 'ended', winner: 'p1', winReason: 'line3' })
    expect(matchEndIncrements({ ...base, engine: e })).toEqual({ shutoutWins: 1, line3Wins: 1 })
  })
  it('平手格 = 對手也得幣 → 不算完封;4 枚勝 → 不算巧取', () => {
    const e = board('11b1...', { phase: 'ended', winner: 'p1', winReason: 'coins4' })
    expect(matchEndIncrements({ ...base, engine: e })).toEqual({})
  })
  it('險勝 = 7 格都有主;絕地反攻 = 曾落後 2 枚;知己知彼', () => {
    const e = board('2211221', { phase: 'ended', winner: 'p1', winReason: 'boardFull' })
    expect(matchEndIncrements({ ...base, engine: e, maxDeficit: 2, usedSpy: true })).toEqual({ closeWins: 1, comebackWins: 1, spyWins: 1 })
  })
  it('對手中離判我贏(engine 沒結束):只算限定房勝場', () => {
    const e = board('22.....', { phase: 'pick', winner: null, mode: 'ghost' })
    expect(matchEndIncrements({ ...base, engine: e, maxDeficit: 2, usedSpy: true })).toEqual({ ghostWins: 1 })
  })
  it('輸了:什麼都不算(時間類除外)', () => {
    const e = board('222....', { phase: 'ended', winner: 'p2', winReason: 'line3', mode: 'fire' })
    expect(matchEndIncrements({ ...base, won: false, engine: e })).toEqual({})
    expect(matchEndIncrements({ ...base, won: false, engine: e, now: new Date(2026, 11, 2, 3, 30) })).toEqual({ nightOwl: 1 })
  })
  it('夜貓子 2:00~4:59、早起鳥兒 5:00~7:59', () => {
    expect(timeOfDayKey(new Date(2026, 0, 1, 1, 59))).toBe(null)
    expect(timeOfDayKey(new Date(2026, 0, 1, 2, 0))).toBe('nightOwl')
    expect(timeOfDayKey(new Date(2026, 0, 1, 4, 59))).toBe('nightOwl')
    expect(timeOfDayKey(new Date(2026, 0, 1, 5, 0))).toBe('earlyBird')
    expect(timeOfDayKey(new Date(2026, 0, 1, 7, 59))).toBe('earlyBird')
    expect(timeOfDayKey(new Date(2026, 0, 1, 8, 0))).toBe(null)
  })
})
