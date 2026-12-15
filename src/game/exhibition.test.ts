import { describe, expect, it, vi } from 'vitest'

// exhibition.ts 會 import 大廳 / 回放等網路模組(DEV 下掛除錯函式到 window)→ 測試只用純函式,給個假 window
vi.hoisted(() => {
  const g = globalThis as unknown as { window?: unknown }
  if (!g.window) g.window = globalThis
})
vi.mock('../net/lobby', () => ({ CONN_ID: 'test-conn' }))
import {
  applySpecialMove, exhibitionPick, exhibitionSpecial, rebuildExhibition, rollExhibitionRoom,
} from './exhibition'
import { aiPlace } from './ai'
import { BOTS } from './bots'
import { limitedModeAt, LIMITED_MODES, type LimitedMode } from './limited'
import { buildFrames, type Move } from './replay'
import { applyDraw, applyPick, applyPlace, otherPlayer, resolveShowdown, type PlayerId } from './state'
import { FIRE_LOADOUT, SPECIAL_CARD_LIST } from './specialCards'

/**
 * 大廳表演賽加特殊房 / 限定房(2026-12-15)。driveLoop 本身要連 Firebase,這裡照它的步驟用同一批
 * 純函式(exhibitionSpecial / applySpecialMove / exhibitionPick / aiPlace)無頭跑整場,檢查:
 *  - 房型比例、帶卡數量、限定房 = 當下輪值
 *  - 每種房型都打得完、不卡住
 *  - 棋譜重建(接手 / 回放)跟直播算出來的牌桌一模一樣,人機記憶(讓我看看 / 偷窺)也一樣
 */

const DAY = 24 * 60 * 60 * 1000
const BASE = Date.UTC(2026, 11, 14, 4) // 台灣 2026-12-14(一)中午
/** 一週七天裡,每種限定玩法找一天 */
const dayOf = (m: LimitedMode): number => {
  for (let d = 0; d < 7; d++) if (limitedModeAt(BASE + d * DAY) === m) return BASE + d * DAY
  throw new Error('輪值表找不到 ' + m)
}
/** 第一個值固定(決定房型),之後照 Math.random */
const rngWith = (first: number) => {
  let used = false
  return () => (used ? Math.random() : ((used = true), first))
}
const A = BOTS[0]
const B = BOTS[1]

type Room = ReturnType<typeof rollExhibitionRoom>

function simulate(room: Room, takeoverAt: number | null = null) {
  const seed = Math.floor(Math.random() * 1e9)
  const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
  const base = { seed, firstPicker, mode: room.mode ?? undefined, p1: room.p1, p2: room.p2 }
  let { engine, brains } = rebuildExhibition({ ...base, moves: [] })
  const loadouts = { p1: room.p1.loadout ?? [], p2: room.p2.loadout ?? [] }
  const moves: Move[] = []
  let forced: string[] | null = null
  let specials = 0
  let tookOver = false
  for (let step = 0; engine.phase !== 'ended'; step++) {
    if (step > 400) throw new Error('打不完(卡住)')
    if (!tookOver && takeoverAt !== null && moves.length >= takeoverAt && engine.phase === 'pick') {
      // 換人接手:只拿棋譜重建 → 牌桌、人機記憶都要跟原驅動者一樣
      const r = rebuildExhibition({ ...base, moves })
      expect(r.engine).toEqual(engine)
      for (const p of ['p1', 'p2'] as const) {
        expect(!!r.brains[p].spySeen).toBe(!!brains[p].spySeen)
        expect(r.brains[p].spyHand ?? null).toEqual(brains[p].spyHand ?? null)
        expect(r.brains[p].peekDraw ?? null).toEqual(brains[p].peekDraw ?? null)
      }
      engine = r.engine
      brains = { p1: { ...r.brains.p1, eyeHold: brains.p1.eyeHold }, p2: { ...r.brains.p2, eyeHold: brains.p2.eyeHold } }
      forced = null // 接手後花色卡決定好的牌會忘掉 → 重算(可接受)
      tookOver = true
    }
    if (engine.phase === 'pick') {
      const picker = engine.turn
      const sp = room.special ? exhibitionSpecial(engine, picker, loadouts[picker], brains[picker]) : null
      if (sp) {
        ;({ g: engine, brains } = applySpecialMove(engine, brains, sp.move))
        moves.push(sp.move)
        forced = sp.thenPick
        specials++
      }
      const ids = exhibitionPick(engine, picker, brains[picker], forced)
      forced = null
      engine = applyPick(engine, picker, ids)
      moves.push({ t: 'pick', by: picker, ids })
    } else if (engine.phase === 'place') {
      const placer = otherPlayer(engine.pendingPick!.by)
      const slot = aiPlace(engine, placer, brains[placer])
      engine = applyPlace(engine, placer, slot)
      moves.push({ t: 'place', by: placer, slot })
      if (engine.phase === 'showdown') engine = resolveShowdown(engine)
      if (engine.phase === 'draw') engine = applyDraw(engine)
    } else throw new Error('奇怪的 phase ' + engine.phase)
  }
  // 結束:重建 = 直播;回放(buildFrames)最後一幀也是同一個贏家
  const rebuilt = rebuildExhibition({ ...base, moves })
  expect(rebuilt.engine.winner).toBe(engine.winner)
  expect(rebuilt.engine.slots).toEqual(engine.slots)
  const frames = buildFrames({ seed, firstPicker, mode: room.mode ?? undefined, moves })
  expect(frames.some((f) => f.outdated)).toBe(false)
  expect(frames[frames.length - 1].state.winner).toBe(engine.winner)
  return { winner: engine.winner!, specials, moves }
}

describe('表演賽房型', () => {
  it('比例 一般 30 / 特殊 30 / 限定 40,限定房 = 當下輪值', () => {
    const n = 3000
    const count = { normal: 0, special: 0, limited: 0 }
    const now = dayOf('blank')
    for (let i = 0; i < n; i++) {
      const r = rollExhibitionRoom(Math.random, now, A, B)
      if (r.mode) {
        count.limited++
        expect(r.mode).toBe('blank')
        expect(r.special).toBe(false)
      } else if (r.special) count.special++
      else count.normal++
    }
    expect(count.normal / n).toBeGreaterThan(0.26)
    expect(count.normal / n).toBeLessThan(0.34)
    expect(count.special / n).toBeGreaterThan(0.26)
    expect(count.special / n).toBeLessThan(0.34)
    expect(count.limited / n).toBeGreaterThan(0.36)
    expect(count.limited / n).toBeLessThan(0.44)
  })

  it('帶卡:一般房沒有、特殊房各 3 張(從全部卡)、火力全開各 5 張', () => {
    const normal = rollExhibitionRoom(rngWith(0.1), BASE, A, B)
    expect(normal.special).toBe(false)
    expect(normal.p1.loadout).toBeUndefined()
    const seen = new Set<string>()
    for (let i = 0; i < 300; i++) {
      const sp = rollExhibitionRoom(rngWith(0.45), BASE, A, B)
      expect(sp.special).toBe(true)
      expect(sp.mode).toBeNull()
      expect(sp.p1.loadout).toHaveLength(3)
      expect(sp.p2.loadout).toHaveLength(3)
      sp.p1.loadout!.forEach((c) => seen.add(c))
    }
    expect(seen.size).toBe(SPECIAL_CARD_LIST.length) // 全卡池都抽得到,不是只有前幾張
    const fire = rollExhibitionRoom(rngWith(0.9), dayOf('fire'), A, B)
    expect(fire.mode).toBe('fire')
    expect(fire.special).toBe(true)
    expect(fire.p1.loadout).toHaveLength(FIRE_LOADOUT)
    expect(new Set(fire.p1.loadout).size).toBe(FIRE_LOADOUT)
    expect(fire.p1.brain).toContain('卡:')
  })
})

describe('表演賽無頭模擬(每種房型都打得完、重建一致)', () => {
  const cases: [string, () => Room][] = [
    ['一般房', () => rollExhibitionRoom(rngWith(0.1), BASE, A, B)],
    ['特殊房', () => rollExhibitionRoom(rngWith(0.45), BASE, A, B)],
    ...LIMITED_MODES.map((m): [string, () => Room] => [`限定房 ${m}`, () => rollExhibitionRoom(rngWith(0.9), dayOf(m), A, B)]),
  ]
  for (const [name, mk] of cases) {
    it(name, () => {
      const N = 40
      let specials = 0
      const wins = { p1: 0, p2: 0 }
      const cards = new Map<string, number>()
      for (let i = 0; i < N; i++) {
        // 一半的場次中途換人接手(第 3~20 步之間)
        const r = simulate(mk(), i % 2 ? 3 + Math.floor(Math.random() * 18) : null)
        specials += r.specials
        wins[r.winner]++
        for (const m of r.moves) if (m.t === 'special') cards.set(m.card, (cards.get(m.card) ?? 0) + 1)
      }
      console.log(`[exhibition sim] ${name}: ${N} 場,平均用卡 ${(specials / N).toFixed(2)},p1/p2 勝 ${wins.p1}/${wins.p2}`, cards.size ? Object.fromEntries(cards) : '')
      if (name === '特殊房' || name === '限定房 fire') expect(specials).toBeGreaterThan(0)
      else expect(specials).toBe(0)
    }, 120000)
  }
})
