/**
 * 對局中的成就追蹤(第三階段,ACHIEVEMENTS-SPEC §4)。只活在記憶體:看 engine 變化、記這場的
 * 狀態(金幣最多落後幾枚、用過讓我看看、偷天換日/偷窺等結果),不碰 Firebase。
 *  - observeEngine:每次 engine 變了就呼叫(gameStore subscribe;guest 結算前也先呼叫一次),
 *    回傳「這一刻發生、要 +1 的 stats key」(天降甘霖 / 洞燭先機 / 幸運777)→ platformStore 即時判解鎖。
 *  - noteSpecial:我自己發動特殊卡(偷天換日 / 偷窺 / 讓我看看)時先記一筆,等 engine 變化再判定。
 *  - takeMatchEnd:結算時拿這場要加的計數(限定房勝場、比分類、知己知彼、夜貓子…),拿完就清。
 * 不 import 任何 store(避免循環相依);依賴的純規則在 game/achRules.ts。
 */
import type { GameState, PlayerId } from '../game/state'
import type { SpecialCardId } from '../game/specialCards'
import { coinDeficit, drawImproved, lucky777, matchEndIncrements, swapImproved } from '../game/achRules'

interface Track {
  seed: number | null
  me: PlayerId
  last: GameState | null
  maxDeficit: number
  /** 已經判過幸運777 的對決格(一格只對決一次) */
  shown: Set<number>
  swapPending: boolean
  peekPending: boolean
  usedSpy: boolean
  /** 這場已經 takeMatchEnd 過 */
  taken: boolean
}

const fresh = (seed: number | null, me: PlayerId): Track => ({
  seed,
  me,
  last: null,
  maxDeficit: 0,
  shown: new Set(),
  swapPending: false,
  peekPending: false,
  usedSpy: false,
  taken: false,
})

let t: Track = fresh(null, 'p1')

/** 測試 / 離開對局用。 */
export function resetAchTracker(): void {
  t = fresh(null, 'p1')
}

/** 桌上已經放了幾張牌(同一局只會變多)。 */
const placedCount = (e: GameState): number => e.slots.reduce((n, s) => n + s.p1.length + s.p2.length, 0)

/**
 * 是不是新的一局。⚠️ 不能只看 seed:線上 guest 拿到的盤面 seed 一律是 0(sync.ts 不傳),
 * 只看 seed 的話 guest 的再玩一場 / 下一間房都會被當成同一局(2026-12-03 雙分頁實測抓到)。
 *  - seed 變了(單機、房主)
 *  - 這局已經結算過,又來了一個還沒結束的盤面(再玩一場、下一間房)
 *  - 桌上的牌變少(新的一局才會)
 */
function isNewMatch(e: GameState): boolean {
  if (e.seed !== t.seed) return true
  if (t.taken && e.phase !== 'ended') return true
  return !!t.last && placedCount(e) < placedCount(t.last)
}

/** 看到一個新的 engine。回傳這一刻要 +1 的 stats key(沒有 = 空陣列)。同一個 engine 物件重複餵 → 不重算。 */
export function observeEngine(e: GameState, me: PlayerId): string[] {
  if (isNewMatch(e)) t = fresh(e.seed, me) // 新的一局(含再來一局)
  if (e === t.last) return []
  const prev = t.last
  t.last = e
  t.me = me
  const out: string[] = []
  t.maxDeficit = Math.max(t.maxDeficit, coinDeficit(e, me))
  const sd = e.lastShowdown
  if (sd && !t.shown.has(sd.slot)) {
    t.shown.add(sd.slot)
    if (lucky777(e, me)) out.push('lucky777')
  }
  if (prev) {
    const before = prev.hands[me]
    const after = e.hands[me]
    // 偷天換日:手牌張數不變、剛好換掉一張 → 判一次(不管有沒有變好都消耗掉這筆)
    if (t.swapPending && after.length === before.length) {
      const oldIds = new Set(before.map((c) => c.id))
      if (after.filter((c) => !oldIds.has(c.id)).length === 1) {
        t.swapPending = false
        if (swapImproved(before, after)) out.push('swapLuck')
      }
    }
    // 偷窺:用了之後的下一次補牌(我的手牌變多)
    if (t.peekPending && after.length > before.length) {
      t.peekPending = false
      if (drawImproved(before, after)) out.push('peekLuck')
    }
  }
  return out
}

/** 我發動了一張特殊卡(效果還沒進 engine 之前呼叫)。 */
export function noteSpecial(card: SpecialCardId): void {
  if (card === 'swap') t.swapPending = true
  else if (card === 'peek') t.peekPending = true
  else if (card === 'spy') t.usedSpy = true
}

/** 測試 / 除錯用:目前追蹤狀態的快照(特殊卡有沒有記到 → swapPending / peekPending / usedSpy)。 */
export const debugTrack = () => ({ ...t, last: !!t.last, shown: [...t.shown] })

/** 這場最後看到的 engine(限定房判定用)。 */
export const trackedEngine = (): GameState | null => t.last

/** 結算:這場要加的成就計數。拿完清掉這場的狀態(同一場不會再算第二次)。 */
export function takeMatchEnd(won: boolean, now: Date = new Date()): { inc: Record<string, number>; engine: GameState | null } {
  // 同一場已經結算過(理論上不會)→ 只算時間類,不重複加限定房 / 比分
  const engine = t.taken ? null : t.last
  const inc = matchEndIncrements({ engine, me: t.me, won, maxDeficit: t.maxDeficit, usedSpy: t.usedSpy, now })
  // 保留 seed / last / shown(同一場的 engine 再進來不會重判幸運777),其餘清掉
  t = { ...t, maxDeficit: 0, swapPending: false, peekPending: false, usedSpy: false, taken: true }
  return { inc, engine }
}
