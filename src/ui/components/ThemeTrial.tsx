import { useEffect, useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import Diamond from './game/Diamond'
import { usePlatformStore } from '../../state/platformStore'
import { useThemeStore } from '../../state/themeStore'
import { useAppStore } from '../../state/appStore'
import { endedTrialToNotify, trialActive, trialEnd, trialLeftText } from '../../state/themeTrial'
import { artUrl, getTheme, type Theme } from '../theme/themes'
import { sfx } from '../../audio/sfx'
import './ThemeTrial.css'

/**
 * 主題試用(state/themeTrial.ts)在主畫面上的兩樣東西:
 *   TrialBadge       商城按鈕下面的小牌子「🎁 試用中・剩 N 天」,點了去商城主畫面頁
 *   TrialEndNotice   試用到期(沒買)回主畫面跳一次:「聖誕街頭試用結束」〔不用了〕〔去商城〕
 */
export function TrialBadge() {
  const profile = usePlatformStore((s) => s.profile)
  const id = useThemeStore((s) => s.id)
  useThemeStore((s) => s.tick)
  // 每 10 分鐘重算一次「剩 N 小時」
  const [, setNow] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 10 * 60 * 1000)
    return () => window.clearInterval(t)
  }, [])
  if (!trialActive(profile, id)) return null
  return (
    <button
      type="button"
      className="trialbadge"
      onClick={() => { sfx.click(); useAppStore.getState().openShop('home') }}
      title="試用中的主畫面,點這裡去商城"
    >
      <span aria-hidden>🎁</span> 試用中・{trialLeftText(trialEnd(profile, id)!)}
    </button>
  )
}

export function TrialEndNotice() {
  const profile = usePlatformStore((s) => s.profile)
  const markSeen = usePlatformStore((s) => s.markSeen)
  useThemeStore((s) => s.tick)
  const [theme, setTheme] = useState<Theme | null>(null)
  const ended = endedTrialToNotify(profile)
  // 有新的到期才打開;記成看過之後 profile 回來就不會再跳
  useEffect(() => {
    if (ended && !theme) setTheme(ended)
  }, [ended, theme])

  const close = (goShop: boolean) => {
    if (theme) markSeen({ [`trialEnd/${theme.id}`]: true })
    setTheme(null)
    if (goShop) useAppStore.getState().openShop('home')
  }

  return (
    <Modal open={!!theme} onClose={() => close(false)} title={theme ? `「${theme.name}」試用結束` : ''} width={420}>
      {theme && (
        <div className="trialend">
          <img src={artUrl(theme.art)} alt={theme.name} className="trialend__img" />
          <div className="trialend__msg">
            主畫面換回「{getTheme('default').name}」了
            <br />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              喜歡的話,商城 <Diamond size={15} /> {theme.price} 永久擁有
            </span>
          </div>
          <div className="trialend__btns">
            <Button variant="secondary" onClick={() => close(false)}>不用了</Button>
            <Button onClick={() => close(true)}>去商城</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
