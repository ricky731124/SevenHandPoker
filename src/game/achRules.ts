/**
 * 第三階段成就的判定規則(2026-12-02,docs/ACHIEVEMENTS-BATCH3.md)。純函式,不碰 React / Firebase;
 * 對局中怎麼觀察 engine 在 src/state/achTracker.ts,寫入在 platformStore。
 */
import type { Card } from './cards'
import { isBlank, isJoker } from './cards'
import { CATEGORY } from './evaluate'
import type { GameState, PlayerId } from './state'
import { countCoins, otherPlayer } from './state'
import type { LimitedMode } from './limited'

/** 真牌(拿掉鬼牌、空白牌)。成就判定一律只看真牌(使用者 12/02:鬼牌不算;花色卡改出來的算)。 */
export const realCards = (cards: Card[]): Card[] => cards.filter((c) => !isJoker(c) && !isBlank(c))

/** 一組點數裡有沒有 5 張連續(含 A2345)。 */
function hasStraight(ranks: Set<number>): boolean {
  const has = (r: number) => ranks.has(r) || (r === 1 && ranks.has(14))
  for (let hi = 14; hi >= 5; hi--) {
    let ok = true
    for (let r = hi; r > hi - 5; r--) if (!has(r)) ok = false
    if (ok) return true
  }
  return false
}

/**
 * 整手牌(不限 5 張)能湊出的最大牌型等級(CATEGORY),只看真牌。
 * 天降甘霖 / 洞燭先機 比「換牌前後」「補牌前後」用。
 */
export function bestHandCategory(hand: Card[]): number {
  const cards = realCards(hand)
  if (!cards.length) return CATEGORY.EMPTY
  const byRank = new Map<number, number>()
  const bySuit = new Map<string, Set<number>>()
  for (const c of cards) {
    byRank.set(c.rank, (byRank.get(c.rank) ?? 0) + 1)
    if (!bySuit.has(c.suit)) bySuit.set(c.suit, new Set())
    bySuit.get(c.suit)!.add(c.rank)
  }
  const counts = [...byRank.values()].sort((a, b) => b - a)
  const flushSuits = [...bySuit.values()].filter((s) => s.size >= 5)
  if (flushSuits.some(hasStraight)) return CATEGORY.STRAIGHT_FLUSH
  if (counts[0] >= 4) return CATEGORY.FOUR_KIND
  if (counts[0] >= 3 && (counts[1] ?? 0) >= 2) return CATEGORY.FULL_HOUSE
  if (flushSuits.length) return CATEGORY.FLUSH
  if (hasStraight(new Set(byRank.keys()))) return CATEGORY.STRAIGHT
  if (counts[0] >= 3) return CATEGORY.THREE_KIND
  if (counts[0] >= 2 && (counts[1] ?? 0) >= 2) return CATEGORY.TWO_PAIR
  if (counts[0] >= 2) return CATEGORY.PAIR
  return CATEGORY.HIGH_CARD
}

/**
 * 天降甘霖:偷天換日換到好牌。換牌前後整手最大牌型等級變高,或換進來那張跟手上同點數湊成三條以上
 * (例:手上 QQQ44 換進一張 4 → 444)。同牌型裡變大(一對 5 → 一對 K)不算。換進來的是鬼牌 → 不算。
 */
export function swapImproved(before: Card[], after: Card[]): boolean {
  const oldIds = new Set(before.map((c) => c.id))
  const incoming = after.filter((c) => !oldIds.has(c.id))
  if (incoming.length !== 1 || after.length !== before.length) return false
  const card = incoming[0]
  if (isJoker(card) || isBlank(card)) return false
  if (bestHandCategory(after) > bestHandCategory(before)) return true
  return realCards(after).filter((c) => c.rank === card.rank).length >= 3
}

/** 洞燭先機:用了偷窺之後的那次補牌,補完整手最大牌型等級變高。 */
export function drawImproved(before: Card[], after: Card[]): boolean {
  return after.length > before.length && bestHandCategory(after) > bestHandCategory(before)
}

/** 皇家禮炮:一疊 5 張真牌 = 同一花色的 10 J Q K A(鬼牌不算)。 */
export function isRoyalFlush(pile: Card[]): boolean {
  if (pile.length !== 5 || realCards(pile).length !== 5) return false
  const suit = pile[0].suit
  const ranks = new Set<number>(pile.map((c) => c.rank))
  return pile.every((c) => c.suit === suit) && [10, 11, 12, 13, 14].every((r) => ranks.has(r))
}

/** 幸運 777:我這一疊有三張以上的真 7,而且我贏下這次對決(平手不算)。 */
export function lucky777(state: GameState, me: PlayerId): boolean {
  const sd = state.lastShowdown
  if (!sd || sd.winner !== me) return false
  const pile = state.slots[sd.slot]?.[me] ?? []
  return realCards(pile).filter((c) => c.rank === 7).length >= 3
}

/** 目前我落後幾枚金幣(平手格雙方各算一枚;沒落後 = 0 或負數)。 */
export const coinDeficit = (state: GameState, me: PlayerId): number => countCoins(state, otherPlayer(me)) - countCoins(state, me)

/** 限定房勝場要記在哪個 stats key。 */
export const LIMITED_WIN_KEY: Record<LimitedMode, string> = {
  ghost: 'ghostWins',
  blank: 'blankWins',
  mixed: 'mixedWins',
  fire: 'fireWins',
}

/** 這一刻手機時間是不是夜貓子(2:00~4:59)/ 早起鳥兒(5:00~7:59)。 */
export function timeOfDayKey(d: Date): 'nightOwl' | 'earlyBird' | null {
  const h = d.getHours()
  if (h >= 2 && h < 5) return 'nightOwl'
  if (h >= 5 && h < 8) return 'earlyBird'
  return null
}

export interface MatchFacts {
  /** 這場最後看到的 engine(沒有 = 不知道 → 只算時間類) */
  engine: GameState | null
  me: PlayerId
  won: boolean
  /** 這場金幣曾經落後的最大枚數 */
  maxDeficit: number
  /** 這場用過「讓我看看」 */
  usedSpy: boolean
  now: Date
}

/**
 * 一場結束時要加的成就計數(stats key → +1)。
 * 中離 / 斷線判勝(engine 還沒到 ended)只算限定房勝場;比分類、知己知彼不算(使用者 12/02 決定 3)。
 */
export function matchEndIncrements(f: MatchFacts): Record<string, number> {
  const inc: Record<string, number> = {}
  const add = (k: string) => (inc[k] = (inc[k] ?? 0) + 1)
  const e = f.engine
  if (f.won && e?.mode) add(LIMITED_WIN_KEY[e.mode])
  const natural = !!e && e.phase === 'ended' && e.winner === f.me
  if (f.won && natural && e) {
    const foe = otherPlayer(f.me)
    if (f.maxDeficit >= 2) add('comebackWins')
    if (countCoins(e, foe) === 0) add('shutoutWins')
    if (e.winReason === 'line3') add('line3Wins')
    if (e.slots.every((s) => s.owner !== null)) add('closeWins')
    if (f.usedSpy) add('spyWins')
  }
  const t = timeOfDayKey(f.now)
  if (t) add(t)
  return inc
}
