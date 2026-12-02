import { describe, it, expect } from 'vitest'
import { campaignDot, computeDots, seenInitPatch, seenAchPatch, SHOP_SIG, CAMPAIGN_RELEASED } from './dots'
import { LATEST_ANNOUNCE } from '../ui/announcements'
import type { Profile } from '../platform/profile'

const TODAY = '2026-12-02'

function mk(over: Partial<Profile> = {}): Profile {
  return {
    username: null,
    displayName: null,
    isAnonymous: true,
    createdAt: 0,
    lastActive: 0,
    progress: { maxStageCleared: null, stageClearedAt: {}, activeSeries: null },
    tutorialSeen: true,
    diamonds: 0,
    daily: { date: '' },
    seen: { init: true, cards: { swap: true }, avatars: {}, ach: {}, announce: LATEST_ANNOUNCE, shop: SHOP_SIG, daily: '', campaign: CAMPAIGN_RELEASED },
    unlocked: { specialCards: { swap: true }, avatars: {}, achievements: {}, emojis: {} },
    equipped: { avatar: 'cat', achievements: [], specialCards: ['swap'] },
    stats: {},
    achAt: {},
    achClaimed: {},
    ...over,
  }
}

describe('紅點 computeDots', () => {
  it('seen 還沒初始化 → 全部不亮', () => {
    const d = computeDots(mk({ seen: { ...mk().seen, init: false, announce: '' } }), TODAY)
    expect(d.personalize || d.daily || d.announce || d.shop).toBe(false)
  })

  it('新特殊卡 / 新頭像 → 個人化亮,點過就消失', () => {
    const p = mk({ unlocked: { ...mk().unlocked, specialCards: { swap: true, peek: true }, avatars: { dog: true } } })
    const d = computeDots(p, TODAY)
    expect(d.cards).toEqual(['peek'])
    expect(d.avatars).toEqual(['dog'])
    expect(d.personalize).toBe(true)
    const seen = computeDots({ ...p, seen: { ...p.seen, cards: { swap: true, peek: true }, avatars: { dog: true } } }, TODAY)
    expect(seen.personalize).toBe(false)
  })

  it('初始化:現有的全當看過(訪客每日任務除外)', () => {
    const base = mk({ unlocked: { ...mk().unlocked, specialCards: { swap: true, peek: true }, avatars: { dog: true } }, stats: { pvpGames: 3 } })
    const patch = seenInitPatch(base) as Profile['seen']
    const p = { ...base, seen: { ...patch, daily: '' } }
    const d = computeDots(p, TODAY)
    expect(d.cards.length + d.avatars.length + d.achNew.length).toBe(0)
    expect(d.announce || d.shop).toBe(false)
    expect(d.daily).toBe(true) // 訪客今天還沒打開過每日任務
  })

  it('訪客成就:有新階數沒看過 → 亮;看過 → 消失', () => {
    const p = mk({ stats: { pvpGames: 3 } }) // 初出茅廬 銅
    const d = computeDots(p, TODAY)
    expect(d.achNew).toContain('rookie')
    expect(d.ach && d.personalize).toBe(true)
    const after = { ...p, seen: { ...p.seen, ...(seenAchPatch(p) as Partial<Profile['seen']>) } }
    expect(computeDots(after, TODAY).ach).toBe(false)
  })

  it('註冊玩家的成就紅點 = 有獎勵可領(不看 seen.ach)', () => {
    const p = mk({ isAnonymous: false, stats: { pvpGames: 3 }, daily: { date: TODAY, signin: true } })
    expect(computeDots(p, TODAY).ach).toBe(true)
    const claimed = { ...p, achClaimed: { rookie: 1 } }
    expect(computeDots(claimed, TODAY).ach).toBe(false)
  })

  it('每日任務:註冊 = 還沒簽到;訪客 = 今天沒看過或又完成新任務', () => {
    expect(computeDots(mk({ isAnonymous: false, daily: { date: TODAY } }), TODAY).daily).toBe(true)
    expect(computeDots(mk({ isAnonymous: false, daily: { date: TODAY, signin: true } }), TODAY).daily).toBe(false)
    const g = mk({ daily: { date: TODAY, signin: true }, seen: { ...mk().seen, daily: `${TODAY}:1` } })
    expect(computeDots(g, TODAY).daily).toBe(false)
    const g2 = { ...g, daily: { date: TODAY, signin: true, match: true } }
    expect(computeDots(g2, TODAY).daily).toBe(true)
    expect(computeDots({ ...g, seen: { ...g.seen, daily: '2026-12-01:4' } }, TODAY).daily).toBe(true) // 隔天
  })

  it('主線:開新關且之前開放的全過完才亮;卡在前面的不亮', () => {
    const ids = ['s1-1', 's1-2', 's1-3', 's2-1', 's2-2', 's2-3']
    const done = (n: number) => Object.fromEntries(ids.slice(0, n).map((id) => [id, 1]))
    const at = (cleared: number, seen: number) =>
      campaignDot(mk({ progress: { maxStageCleared: null, stageClearedAt: done(cleared), activeSeries: null }, seen: { ...mk().seen, campaign: seen } }), 6, ids)
    expect(at(3, 3)).toBe(true) // 上次開放 3 關、全過 → 第 2 關開放 → 亮
    expect(at(2, 3)).toBe(false) // 卡在 1-3 → 不亮
    expect(at(3, 6)).toBe(false) // 已經看過新開放的
    expect(at(3, 0)).toBe(false) // 還沒記 → 不亮
  })

  it('公告 / 商城:沒看過最新的 → 亮', () => {
    const d = computeDots(mk({ seen: { ...mk().seen, announce: '1 / 1', shop: 'old' } }), TODAY)
    expect(d.announce && d.shop).toBe(true)
  })
})
