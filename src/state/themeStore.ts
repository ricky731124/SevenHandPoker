import { create } from 'zustand'
import { usePlatformStore } from './platformStore'
import type { Profile } from '../platform/profile'
import { DEFAULT_THEME, getTheme, THEMES, type Theme } from '../ui/theme/themes'
import { canUseTheme, nextTrialExpiry } from './themeTrial'

/**
 * 現在用哪個主畫面主題。
 * - 帳號裡記的是 equipped.theme(換裝置也跟著走);沒買過的主題一律當預設。
 * - 開場頁一打開就要畫背景,那時帳號資料還沒回來 → 也存一份在這台裝置(localStorage),
 *   開場頁先用這份,帳號資料到了再對一次(兩邊一樣就不會閃)。
 * - 帳號資料還沒載入 / 登出時不動,沿用裝置上的那份。
 */
const KEY = 'shp.theme'

function readCache(): string {
  try {
    const v = localStorage.getItem(KEY)
    return v && THEMES[v] ? v : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

/** 這個帳號實際能用的主題:設了、存在、而且是免費的、買過的或試用中的(state/themeTrial.ts) */
export function themeIdOf(p: Profile, now = Date.now()): string {
  const id = p.equipped.theme
  if (!id || !THEMES[id]) return DEFAULT_THEME
  return canUseTheme(p, id, now) ? id : DEFAULT_THEME
}

/** tick:試用到期時變一下,讓「試用中・剩 N 天」/ 試用結束提示跟著重畫 */
export const useThemeStore = create<{ id: string; tick: number }>(() => ({ id: readCache(), tick: 0 }))

function apply(id: string): void {
  if (useThemeStore.getState().id === id) return
  useThemeStore.setState({ id })
  try {
    localStorage.setItem(KEY, id)
  } catch {
    /* 無痕模式等:只是下次開場頁會先閃預設圖 */
  }
}

// 試用到期那一刻重算一次(開著遊戲跨過到期時間 → 自動換回原本的主題)
let expiryTimer: ReturnType<typeof setTimeout> | undefined
function refresh(): void {
  const p = usePlatformStore.getState().profile
  if (!p) return
  apply(themeIdOf(p))
  clearTimeout(expiryTimer)
  const next = nextTrialExpiry(p)
  // setTimeout 上限約 24.8 天;試用最多 3 天,不會超過
  if (next !== null) expiryTimer = setTimeout(() => { refresh(); useThemeStore.setState({ tick: Date.now() }) }, next - Date.now() + 500)
}

usePlatformStore.subscribe((s, prev) => {
  if (s.profile && s.profile !== prev.profile) refresh()
})
refresh()

/** 目前的主題(非 React 場合用) */
export function currentTheme(): Theme {
  return getTheme(useThemeStore.getState().id)
}

/** 目前的主題(React:主題一換就重畫) */
export function useTheme(): Theme {
  return getTheme(useThemeStore((s) => s.id))
}
