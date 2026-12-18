import { describe, expect, it } from 'vitest'
import type { Profile } from '../platform/profile'
import { canStartTrial, canUseTheme, endedTrialToNotify, nextTrialExpiry, trialActive, trialLeftText, TRIAL_MS } from './themeTrial'

const NOW = new Date(2026, 11, 18, 12, 0).getTime()
const H = 3600000

function mk(over: Partial<Profile> = {}): Profile {
  return {
    username: 'u', displayName: 'u', isAnonymous: false, createdAt: 0, lastActive: 0,
    progress: { maxStageCleared: null, stageClearedAt: {}, activeSeries: null },
    tutorialSeen: true, diamonds: 0, daily: { date: '' },
    seen: { init: true, cards: {}, avatars: {}, ach: {}, announce: '', shop: '', daily: '', campaign: 0 },
    unlocked: { specialCards: {}, avatars: {}, achievements: {}, emojis: {}, themes: {} },
    equipped: { avatar: 'cat', achievements: [], specialCards: [] },
    stats: {}, achAt: {}, achClaimed: {},
    ...over,
  } as Profile
}

describe('主題免費試用', () => {
  it('沒試用過的付費主題可以試用;免費主題、買過的、試用過的不行', () => {
    expect(canStartTrial(mk(), 'xmas')).toBe(true)
    expect(canStartTrial(mk(), 'default')).toBe(false)
    expect(canStartTrial(mk({ unlocked: { ...mk().unlocked, themes: { xmas: true } } }), 'xmas')).toBe(false)
    expect(canStartTrial(mk({ themeTrials: { xmas: NOW - 1 } }), 'xmas')).toBe(false)
    expect(canStartTrial(null, 'xmas')).toBe(false)
  })

  it('試用 3 天內可以用,到期就不能用', () => {
    const p = mk({ themeTrials: { xmas: NOW + TRIAL_MS } })
    expect(trialActive(p, 'xmas', NOW)).toBe(true)
    expect(canUseTheme(p, 'xmas', NOW + TRIAL_MS - 1)).toBe(true)
    expect(canUseTheme(p, 'xmas', NOW + TRIAL_MS)).toBe(false)
    expect(canUseTheme(mk(), 'xmas', NOW)).toBe(false)
    expect(canUseTheme(mk(), 'default', NOW)).toBe(true)
  })

  it('剩餘時間文字', () => {
    expect(trialLeftText(NOW + TRIAL_MS, NOW)).toBe('剩 3 天')
    expect(trialLeftText(NOW + 49 * H, NOW)).toBe('剩 3 天') // 2 天多 → 進位
    expect(trialLeftText(NOW + 24 * H, NOW)).toBe('剩 1 天')
    expect(trialLeftText(NOW + 5.5 * H, NOW)).toBe('剩 5 小時')
    expect(trialLeftText(NOW + 0.5 * H, NOW)).toBe('剩不到 1 小時')
    expect(trialLeftText(NOW - 1, NOW)).toBe('已結束')
  })

  it('下一個到期時間(到期那一刻重算主題)', () => {
    expect(nextTrialExpiry(mk({ themeTrials: { xmas: NOW + H } }), NOW)).toBe(NOW + H)
    expect(nextTrialExpiry(mk({ themeTrials: { xmas: NOW - H } }), NOW)).toBe(null)
    expect(nextTrialExpiry(mk(), NOW)).toBe(null)
  })

  it('試用結束提示:到期、沒買、沒看過才跳;看過或買了就不跳', () => {
    const ended = mk({ themeTrials: { xmas: NOW - 1 } })
    expect(endedTrialToNotify(ended, NOW)?.id).toBe('xmas')
    expect(endedTrialToNotify(mk({ themeTrials: { xmas: NOW + H } }), NOW)).toBe(null)
    expect(endedTrialToNotify(mk({ themeTrials: { xmas: NOW - 1 }, seen: { ...ended.seen, trialEnd: { xmas: true } } }), NOW)).toBe(null)
    expect(endedTrialToNotify(mk({ themeTrials: { xmas: NOW - 1 }, unlocked: { ...ended.unlocked, themes: { xmas: true } } }), NOW)).toBe(null)
  })
})
