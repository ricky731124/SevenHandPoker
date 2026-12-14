import { describe, expect, it } from 'vitest'
import { topRivals } from './h2h'

describe('topRivals(你的宿敵)', () => {
  it('交手最多的排前面,只取前 n 位,沒交手的(0 場)不算', () => {
    const r = topRivals(
      {
        a: { w: 1, l: 1, t: 5 },
        b: { w: 5, l: 2, t: 1 },
        c: { w: 0, l: 0, t: 9 },
        d: { w: 3, l: 0, t: 2 },
        e: { w: 0, l: 1, t: 3 },
      },
      3,
    )
    expect(r.map((x) => x.id)).toEqual(['b', 'd', 'a'])
  })
  it('同場數 → 最近交手的在前;舊資料沒有 t 當 0', () => {
    const r = topRivals({ old: { w: 1, l: 1 }, recent: { w: 2, l: 0, t: 100 }, mid: { w: 0, l: 2, t: 50 } })
    expect(r.map((x) => x.id)).toEqual(['recent', 'mid', 'old'])
    expect(r[2].h.t).toBe(0)
  })
  it('沒資料 → 空陣列', () => {
    expect(topRivals(null)).toEqual([])
  })
})
