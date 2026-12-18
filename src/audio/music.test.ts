import { describe, expect, it } from 'vitest'
import { duelTrackFor, lobbyTrackFor, sceneFor, setMusicPreview, setThemeMusic, trackForScene } from './music'
import { MUSIC_LOOPS } from './musicLoops'

const at = (h: number, m = 0) => new Date(2026, 11, 4, h, m)

describe('背景音樂:時段選曲', () => {
  it('21:00 ~ 04:59 用雞尾酒,05:00 ~ 20:59 用輕快', () => {
    expect(duelTrackFor(at(20, 59))).toBe('duel-day')
    expect(duelTrackFor(at(21, 0))).toBe('duel-night')
    expect(duelTrackFor(at(0, 0))).toBe('duel-night')
    expect(duelTrackFor(at(4, 59))).toBe('duel-night')
    expect(duelTrackFor(at(5, 0))).toBe('duel-day')
    expect(duelTrackFor(at(12, 0))).toBe('duel-day')
  })
  it('場景 → 曲子', () => {
    expect(trackForScene('lobby', at(23))).toBe('lobby')
    expect(trackForScene('boss', at(23))).toBe('boss')
    expect(trackForScene('duel', at(23))).toBe('duel-night')
    expect(trackForScene('duel', at(10))).toBe('duel-day')
  })
})

describe('背景音樂:畫面 → 場景', () => {
  const base = { screen: 'menu', spectating: false, replaying: false, campaign: false }
  it('主畫面類都是 lobby', () => {
    for (const screen of ['menu', 'howto', 'settings', 'personalize', 'leaderboard', 'campaign', 'campaignStages'])
      expect(sceneFor({ ...base, screen })).toBe('lobby')
  })
  it('對局:主線 boss、其他 duel;教學 duel', () => {
    expect(sceneFor({ ...base, screen: 'game' })).toBe('duel')
    expect(sceneFor({ ...base, screen: 'game', campaign: true })).toBe('boss')
    expect(sceneFor({ ...base, screen: 'tutorial' })).toBe('duel')
  })
  it('觀戰、回放蓋在主畫面上 → duel', () => {
    expect(sceneFor({ ...base, spectating: true })).toBe('duel')
    expect(sceneFor({ ...base, replaying: true })).toBe('duel')
  })
})

describe('背景音樂:主題曲', () => {
  it('主題有曲子且開著才換,其他情況都是原本的 lobby', () => {
    expect(lobbyTrackFor('lobby-xmas', true)).toBe('lobby-xmas')
    expect(lobbyTrackFor('lobby-xmas', false)).toBe('lobby')
    expect(lobbyTrackFor(null, true)).toBe('lobby')
    expect(lobbyTrackFor('no-such-track', true)).toBe('lobby')
  })
  it('主題曲只換主畫面,對決 / 主線不受影響', () => {
    setThemeMusic('lobby-xmas')
    expect(trackForScene('lobby', at(23))).toBe('lobby-xmas')
    expect(trackForScene('boss', at(23))).toBe('boss')
    expect(trackForScene('duel', at(23))).toBe('duel-night')
    setThemeMusic(null)
    expect(trackForScene('lobby', at(23))).toBe('lobby')
  })
  it('主題預覽:開著時主畫面試播預覽主題的曲子,關掉換回原本的', () => {
    setThemeMusic('lobby-xmas') // 目前用聖誕街頭
    setMusicPreview('lobby') // 預覽沒有專屬曲的主題 → 原本那首
    expect(trackForScene('lobby', at(23))).toBe('lobby')
    expect(trackForScene('duel', at(23))).toBe('duel-night')
    setMusicPreview(null)
    expect(trackForScene('lobby', at(23))).toBe('lobby-xmas')
    setThemeMusic(null)
    setMusicPreview('lobby-xmas') // 預覽聖誕街頭
    expect(trackForScene('lobby', at(23))).toBe('lobby-xmas')
    setMusicPreview('no-such-track')
    expect(trackForScene('lobby', at(23))).toBe('lobby')
    setMusicPreview(null)
    expect(trackForScene('lobby', at(23))).toBe('lobby')
  })
})

describe('循環點資料', () => {
  it('每首都在,循環段長度合理', () => {
    for (const t of ['lobby', 'boss', 'duel-night', 'duel-day', 'lobby-xmas']) {
      const l = MUSIC_LOOPS[t]
      expect(l).toBeTruthy()
      expect(l.loopStart).toBeCloseTo(0.5, 3)
      expect(l.loopEnd - l.loopStart).toBeGreaterThan(30)
      expect(l.loopEnd - l.loopStart).toBeLessThan(90)
    }
  })
})
