import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { portalRoot } from '../../platform/canvas'
import { setMusicPreview } from '../../audio/music'
import HeroArt from './HeroArt'
import HeroFx from './HeroFx'
import BackButton from './BackButton'
import type { Theme } from '../theme/themes'
import './ThemePreview.css'

/**
 * 主畫面主題的全螢幕預覽(商城「主畫面」頁籤、個人化 → 主畫面〔更換〕點卡片都先進這裡)。
 * 長得跟開場頁一樣:主題圖 + 全部特效 + 角色小劇場,牌一樣可以點來抽;用這台裝置的畫面比例(寬螢幕就是寬版圖)。
 * 開著時主畫面試播這個主題的曲子(沒有專屬曲 = 原本那首),關掉換回來。
 * 左上返回、上方「預覽中」、底部放呼叫端給的按鈕(購買 / 套用 / 去商城 / 使用中)。
 * z-index 2700:蓋過開場頁(2500)、圖解彈窗(2600);預覽上面再跳的確認窗用 scrimClass="tprev__scrim"(2800)。
 */
export default function ThemePreview({ theme, onClose, children }: { theme: Theme | null; onClose: () => void; children?: ReactNode }) {
  useEffect(() => {
    if (!theme) return
    setMusicPreview(theme.music ?? 'lobby')
    return () => setMusicPreview(null)
  }, [theme])

  if (!theme) return null
  return createPortal(
    <motion.div className="tprev" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25 }} data-theme-preview={theme.id}>
      <div className="tprev__bg">
        <HeroArt key={theme.id} preview={theme} />
        <div className="tprev__shade" />
      </div>
      <HeroFx preview={theme} />
      <div className="tprev__ui">
        <BackButton className="tprev__back" onClick={onClose} />
        <div className="tprev__tag">預覽中・{theme.name}</div>
        <div className="tprev__bar">{children}</div>
      </div>
    </motion.div>,
    portalRoot(),
  )
}
