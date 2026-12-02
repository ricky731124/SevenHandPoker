import { useId, useMemo, type CSSProperties } from 'react'
import type { AchTier } from '../../game/achievements'
import './Badge.css'

/**
 * Achievement badge — a faceted octagonal "rank gem" recoloured by tier,
 * with a per-family emblem in the centre (使用者 2026-08-12): 連勝=3+/5+/10+、
 * 同花=花、葫蘆=房子(門+煙囪)、鐵支=鐵軌、同花順=大船入港、身經百戰=交叉雙劍、常勝軍=飄揚旗(勝)。
 * Outer frame + centre art both use the tier metal; `locked` greys an un-earned tier.
 *
 * 2026-12(docs/ACHIEVEMENTS-SPEC.md §1):
 *  - 4 白金 = 銀白主體 + 薄荷綠邊,斜光帶每 6 秒掃過一次。
 *  - 5 鑽石 = 冰藍切面,四角星芒輪流閃 + 很淺很慢的光暈亮暗。
 *  - hidden = 隱藏成就紫框(只有 1 階)。
 *  動畫純 CSS,每個徽章起始時間錯開;prefers-reduced-motion 時不播(Badge.css)。
 */
type Metal = { face: string; rim: string; hi: string; em?: string }
const TIER: Record<AchTier, Metal> = {
  0: { face: '#8a8578', rim: '#5f5b51', hi: '#b7b1a2' },
  1: { face: '#c67b3e', rim: '#7d4a20', hi: '#f0b877' }, // 銅
  2: { face: '#c7cdd4', rim: '#828a93', hi: '#ffffff' }, // 銀
  3: { face: '#f0c33c', rim: '#a9800f', hi: '#fff0a8' }, // 金
  4: { face: '#e3f1ec', rim: '#3f8f7c', hi: '#8fe3c9', em: '#bff3e2' }, // 白金
  5: { face: '#8fd0f2', rim: '#1f5f8f', hi: '#e8f8ff', em: '#bfe8ff' }, // 鑽石
}
const HIDDEN: Metal = { face: '#9a7fd6', rim: '#4a2a7a', hi: '#e2d6ff', em: '#d9c9ff' } // 隱藏成就紫框
const INNER = '#2f2110'
// flat-top octagon, r≈22 in a 48 box
const OCT = '44.3,32.4 32.4,44.3 15.6,44.3 3.7,32.4 3.7,15.6 15.6,3.7 32.4,3.7 44.3,15.6'
const OCT_IN = '40.6,30.4 30.4,40.6 17.6,40.6 7.4,30.4 7.4,17.6 17.6,7.4 30.4,7.4 40.6,17.6'
// 鑽石切面:內八角形每隔一條邊和中心連成的三角形(中心被內盤蓋住,只露出外圈刻面)
const FACETS = ['40.6,30.4 30.4,40.6 24,24', '17.6,40.6 7.4,30.4 24,24', '7.4,17.6 17.6,7.4 24,24', '30.4,7.4 40.6,17.6 24,24']
// 星芒位置(四角)+ 大小
const SPARKS: [number, number, number][] = [
  [41, 7, 1],
  [7, 41, 0.75],
  [41, 41, 0.6],
  [7, 7, 0.8],
]
const STAR = 'M0,-5 L1.2,-1.2 L5,0 L1.2,1.2 L0,5 L-1.2,1.2 L-5,0 L-1.2,-1.2 Z'
const STREAK = ['', '3+', '5+', '10+', '15+', '25+'] as const

/** Centre emblem for a family, drawn in colour `c` on the dark inner disc. */
function Emblem({ icon, tier, c }: { icon: string; tier: AchTier; c: string }) {
  const line = { stroke: c, strokeWidth: 2.1, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' }
  switch (icon) {
    case 'flush': // 花:六瓣花
      return (
        <g fill={c}>
          {[0, 60, 120, 180, 240, 300].map((a) => {
            const r = (a * Math.PI) / 180
            return <circle key={a} cx={24 + 6.4 * Math.cos(r)} cy={24 + 6.4 * Math.sin(r)} r="3.1" />
          })}
          <circle cx="24" cy="24" r="3.2" fill={INNER} />
        </g>
      )
    case 'fullHouse': // 葫蘆=房子(只有門、屋頂右側一根煙囪,無窗)
      return (
        <g fill={c}>
          {/* 煙囪先畫,屋頂再蓋住其底部→與屋頂無縫相接;頂端不高過屋脊(y14) */}
          <rect x="27.6" y="15.4" width="2.8" height="8.3" rx="0.5" />
          <path d="M13.5 24.5 L24 14 L34.5 24.5 Z" />
          <rect x="17" y="24" width="14" height="9.5" rx="1" />
          {/* 只留門,挖空成內盤深色 */}
          <rect x="22.2" y="27.5" width="3.6" height="6" rx="0.4" fill={INNER} />
        </g>
      )
    case 'quads': // 鐵支=火車軌道
      return (
        <g {...line}>
          <line x1="19" y1="15" x2="19" y2="33" />
          <line x1="29" y1="15" x2="29" y2="33" />
          <line x1="16" y1="18.5" x2="32" y2="18.5" />
          <line x1="16" y1="24" x2="32" y2="24" />
          <line x1="16" y1="29.5" x2="32" y2="29.5" />
        </g>
      )
    case 'straightFlush': // 同花順=大船入港:郵輪(層疊甲板+煙囪+右揚船艏,兩排甲板窗+船身舷窗)
      return (
        <g fill={c} stroke="none">
          {/* 煙囪(偏船尾) */}
          <path d="M17.5 13.6 h3.1 l-0.4 4.2 h-2.3 z" />
          {/* 上層甲板 */}
          <rect x="15.3" y="17.6" width="13.4" height="3.6" rx="0.7" />
          {/* 主船樓 */}
          <rect x="13.2" y="20.9" width="18.8" height="4.6" rx="0.8" />
          {/* 船殼:右舷上揚成船艏 */}
          <path d="M12.3 25.5 H32.2 L36 27 L34.3 30.5 Q33.3 32.2 30.9 32.2 H15 Q12.9 32.2 12.3 30.6 Z" />
          {/* 甲板窗兩排 + 船身舷窗(挖空) */}
          <g fill={INNER}>
            <rect x="16" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="18.2" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="20.4" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="22.6" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="24.8" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="27" y="18.4" width="1.5" height="1.9" rx="0.3" />
            <rect x="15" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="17" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="19" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="21" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="23" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="25" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="27" y="22" width="1.4" height="2" rx="0.3" />
            <rect x="29" y="22" width="1.4" height="2" rx="0.3" />
            <circle cx="15.5" cy="29" r="0.85" />
            <circle cx="19" cy="29" r="0.85" />
            <circle cx="22.5" cy="29" r="0.85" />
            <circle cx="26" cy="29" r="0.85" />
            <circle cx="29.5" cy="29" r="0.85" />
          </g>
        </g>
      )
    case 'soloGames': // 百戰不殆(打電腦):機器人頭
      return (
        <g fill={c} stroke={c} strokeWidth="1.4" strokeLinejoin="round">
          <line x1="24" y1="12" x2="24" y2="15.5" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="24" cy="11.5" r="1.6" stroke="none" />
          <rect x="15" y="16" width="18" height="15" rx="3" fill="none" strokeWidth="2" />
          <circle cx="20" cy="23" r="2.1" stroke="none" />
          <circle cx="28" cy="23" r="2.1" stroke="none" />
          <line x1="20.5" y1="27.5" x2="27.5" y2="27.5" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )
    case 'soloWins': // AI領主(打電腦獲勝):AI 字樣
      return (
        <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="15" fill={c}>
          AI
        </text>
      )
    case 'sfDuel': // 狹路相逢:一座橋
      return (
        <g stroke={c} strokeWidth="2" strokeLinecap="round" fill="none">
          <path d="M14 20 Q24 30 34 20" />
          <line x1="14" y1="20" x2="14" y2="31" />
          <line x1="34" y1="20" x2="34" y2="31" />
          <line x1="14" y1="31" x2="34" y2="31" />
          <line x1="20" y1="26.6" x2="20" y2="31" strokeWidth="1.5" />
          <line x1="24" y1="28" x2="24" y2="31" strokeWidth="1.5" />
          <line x1="28" y1="26.6" x2="28" y2="31" strokeWidth="1.5" />
        </g>
      )
    case 'rookie': // 初出茅廬:破土的嫩芽(兩片葉 + 莖 + 土)
      return (
        <g fill={c} stroke={c} strokeLinecap="round" strokeLinejoin="round">
          <path d="M24 32 V22.5" fill="none" strokeWidth="2.1" />
          <path d="M24 24.5 C23.6 19.4 19.6 16.4 14.6 17 C14.8 21.8 18.6 24.9 24 24.5 Z" stroke="none" />
          <path d="M24 22.4 C24.6 17.4 28.4 14.6 33.4 15.2 C33 20 29.2 22.8 24 22.4 Z" stroke="none" />
          <path d="M16 32.6 Q24 29.4 32 32.6" fill="none" strokeWidth="2.1" />
        </g>
      )
    case 'firstWin': // 首戰告捷:獎盃(杯身 + 兩耳 + 底座,杯身上一顆小星)
      return (
        <g fill={c} stroke={c} strokeLinecap="round" strokeLinejoin="round">
          <path d="M17.4 14.5 H30.6 V19.6 Q30.6 26.2 24 26.6 Q17.4 26.2 17.4 19.6 Z" stroke="none" />
          <path d="M17.6 16.4 H14.6 Q14.2 21.6 18.8 22.6" fill="none" strokeWidth="1.8" />
          <path d="M30.4 16.4 H33.4 Q33.8 21.6 29.2 22.6" fill="none" strokeWidth="1.8" />
          <rect x="22.7" y="26.2" width="2.6" height="3.6" stroke="none" />
          <rect x="18.6" y="29.6" width="10.8" height="3.2" rx="0.8" stroke="none" />
          <path transform="translate(24 19.6) scale(0.72)" d={STAR} fill={INNER} stroke="none" />
        </g>
      )
    case 'quickMatch': // 以牌會友:兩張撲克牌扇形交疊
      return (
        <g strokeLinejoin="round">
          <g transform="rotate(-14 24 25)">
            <rect x="15.2" y="15" width="10.6" height="15" rx="1.6" fill={c} />
            <text x="20.5" y="23" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="8" fill={INNER}>A</text>
          </g>
          <g transform="rotate(12 24 25)">
            <rect x="22.4" y="15.6" width="10.6" height="15" rx="1.6" fill={c} stroke={INNER} strokeWidth="1.2" />
            <path transform="translate(27.7 23.1) scale(0.95)" d="M0 3.4 C-4.6 0.4 -3.6 -3.6 -1.4 -3.4 C-0.6 -3.3 -0.2 -2.8 0 -2.2 C0.2 -2.8 0.6 -3.3 1.4 -3.4 C3.6 -3.6 4.6 0.4 0 3.4 Z" fill={INNER} />
          </g>
        </g>
      )
    case 'streak': {
      const t = STREAK[tier] || '3+'
      return (
        <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize={t.length >= 3 ? 12 : 15} fill={c}>
          {t}
        </text>
      )
    }
    case 'games': // 身經百戰:交叉雙劍(⚔)
      return (
        <g stroke={c} strokeLinecap="round" strokeLinejoin="round">
          {/* 兩把劍身交叉成 X,劍尖朝上、劍柄朝下 */}
          <line x1="15.5" y1="15" x2="30.5" y2="30" strokeWidth="2.4" />
          <line x1="32.5" y1="15" x2="17.5" y2="30" strokeWidth="2.4" />
          {/* 劍尖 */}
          <path d="M15.5 15 L19 15.4 L16.4 18 Z" fill={c} stroke="none" />
          <path d="M32.5 15 L29 15.4 L31.6 18 Z" fill={c} stroke="none" />
          {/* 護手(十字檔) */}
          <line x1="28.4" y1="32" x2="32.6" y2="27.8" strokeWidth="1.9" />
          <line x1="19.6" y1="32" x2="15.4" y2="27.8" strokeWidth="1.9" />
          {/* 握把 + 劍首 */}
          <line x1="30.5" y1="30" x2="33.1" y2="34" strokeWidth="2.2" />
          <line x1="17.5" y1="30" x2="14.9" y2="34" strokeWidth="2.2" />
          <circle cx="33.4" cy="34.6" r="1.4" fill={c} stroke="none" />
          <circle cx="14.6" cy="34.6" r="1.4" fill={c} stroke="none" />
        </g>
      )
    case 'wins': // 常勝軍=飄揚旗,旗面放大填滿內盤、裡面寫一個完整的「勝」;左側短旗桿
      return (
        <g>
          <line x1="14.6" y1="15" x2="14.6" y2="32" stroke={c} strokeWidth="2.3" strokeLinecap="round" />
          {/* 旗面(上下緣輕微波浪),放大、偏右置中 */}
          <path d="M15.1 15.5 Q20.4 14.6 25.4 15.5 Q30.4 16.4 34.4 15.5 L34.4 31 Q30.4 31.9 25.4 31 Q20.4 30.1 15.1 31 Z" fill={c} />
          {/* 完整的勝(放大置中) */}
          <text x="24.8" y="23.4" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="14.5" fill={INNER}>
            勝
          </text>
        </g>
      )
    // ── 第三階段(2026-12-02)──
    case 'ghostWins': // 鬼王降臨(百鬼夜行):戴皇冠的小鬼
      return (
        <g fill={c}>
          <path d="M20 16.8 L19.4 12.8 L22 14.6 L24 12 L26 14.6 L28.6 12.8 L28 16.8 Z" />
          <path d="M17.5 34 V24 Q17.5 16.8 24 16.8 Q30.5 16.8 30.5 24 V34 L28.3 32 L26.1 34 L24 32 L21.9 34 L19.7 32 Z" />
          <g fill={INNER}>
            <ellipse cx="21.3" cy="23.8" rx="1.4" ry="1.8" />
            <ellipse cx="26.7" cy="23.8" rx="1.4" ry="1.8" />
            <ellipse cx="24" cy="28.4" rx="1.4" ry="1.9" />
          </g>
        </g>
      )
    case 'blankWins': // 虛張聲勢(空城計):孔明的羽扇(羽毛扇面 + 中間羽軸 + 扇柄 + 穗子),往左斜
      return (
        <g fill={c} transform="translate(1.4 0.6) rotate(-22 24 25)">
          {/* 扇面:圓潤的羽毛扇,外緣一圈羽尖 */}
          <path d="M24 27.4 C18.6 26.6 15 22.6 15 18.4 L15.8 16.4 L15.6 14.8 L17.2 13.6 L17.6 12 L19.4 11.6 L20.6 10.4 L22.4 10.8 L24 9.8 L25.6 10.8 L27.4 10.4 L28.6 11.6 L30.4 12 L30.8 13.6 L32.4 14.8 L32.2 16.4 L33 18.4 C33 22.6 29.4 26.6 24 27.4 Z" />
          {/* 一根根羽毛(從扇柄放射出去) */}
          <g stroke={INNER} strokeWidth="0.8" strokeLinecap="round">
            <line x1="24" y1="26" x2="17.4" y2="15.6" />
            <line x1="24" y1="26" x2="20.4" y2="13" />
            <line x1="24" y1="26" x2="24" y2="12.2" />
            <line x1="24" y1="26" x2="27.6" y2="13" />
            <line x1="24" y1="26" x2="30.6" y2="15.6" />
          </g>
          {/* 扇面跟扇柄接頭 */}
          <rect x="21.2" y="26.4" width="5.6" height="2.4" rx="1" />
          {/* 扇柄 */}
          <rect x="23" y="28.4" width="2" height="7" rx="1" />
          {/* 穗子 */}
          <path d="M24 35.2 Q22.2 36.8 20.8 36.2" stroke={c} strokeWidth="1.2" fill="none" strokeLinecap="round" />
        </g>
      )
    case 'mixedWins': // 明察秋毫(撲朔迷離):偵探的方框眼鏡,鏡片上閃十字亮光
      return (
        <g>
          <g stroke={c} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round">
            <rect x="14.2" y="21.4" width="8.4" height="7.4" rx="1.6" />
            <rect x="25.4" y="21.4" width="8.4" height="7.4" rx="1.6" />
            <path d="M22.6 23.6 Q24 22.3 25.4 23.6" />
            <path d="M14.2 23 L12.8 21.6 M33.8 23 L35.2 21.6" strokeWidth="1.8" />
          </g>
          {/* 鏡片反光 */}
          <g stroke={c} strokeWidth="1.1" strokeLinecap="round" opacity="0.55">
            <line x1="16.4" y1="26.8" x2="19.2" y2="23.6" />
            <line x1="27.6" y1="26.8" x2="30.4" y2="23.6" />
          </g>
          {/* 鑽石那種十字亮光 */}
          <path transform="translate(30.4 19.6) scale(0.66)" d={STAR} fill={c} />
          <path transform="translate(15.6 18.2) scale(0.4)" d={STAR} fill={c} />
        </g>
      )
    case 'fireWins': // 軍火之王(火力全開):大砲 + 砲口火花
      return (
        <g fill={c}>
          <g transform="rotate(-24 22 25)">
            <rect x="12" y="21.5" width="19" height="7" rx="3" />
            <rect x="29.4" y="20.6" width="3.2" height="8.8" rx="1" />
          </g>
          <circle cx="20" cy="29.5" r="4.8" stroke={INNER} strokeWidth="1.3" />
          <circle cx="20" cy="29.5" r="1.5" fill={INNER} />
          <path transform="translate(32.4 17.4) scale(0.52)" d={STAR} />
        </g>
      )
    case 'soloStreak': // 人機殺手:被打到 X 眼的機器人
      return (
        <g stroke={c} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <line x1="24" y1="12" x2="24" y2="15.5" strokeWidth="1.6" />
          <circle cx="24" cy="11.5" r="1.6" fill={c} stroke="none" />
          <rect x="15" y="16" width="18" height="15" rx="3" strokeWidth="2" />
          <path d="M18.4 20.6 L21.8 24 M21.8 20.6 L18.4 24 M26.2 20.6 L29.6 24 M29.6 20.6 L26.2 24" strokeWidth="1.8" />
          <path d="M20.5 28.6 Q24 26.4 27.5 28.6" strokeWidth="1.7" />
        </g>
      )
    case 'bounceBack': // 谷底反彈:箭頭一路往下撞到谷底,再高高彈上去
      return (
        <g stroke={c} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <path d="M14.4 17 L20.6 29.4 L30.4 16.6" strokeWidth="2.6" />
          <path d="M26 16 L31.6 15 L31.2 20.6" strokeWidth="2.6" />
          <line x1="15.4" y1="33" x2="25.8" y2="33" strokeWidth="1.8" />
          <line x1="17.2" y1="31" x2="15.6" y2="29.8" strokeWidth="1.3" />
          <line x1="24" y1="31" x2="25.6" y2="29.8" strokeWidth="1.3" />
        </g>
      )
    case 'comebackWins': // 絕地反攻:古代戰場的牛角號(彎角 + 兩道箍),號口外三道聲響
      return (
        <g transform="translate(-1.6 2.2) translate(24 24) scale(0.88) translate(-24 -24)">
          {/* 彎角:左邊尖端往上翹,往右上越來越粗(像牛角) */}
          <path d="M13.4 21.6 C13 32 26 34 35.4 21 L29.6 15.4 C24 24.4 16 26.4 14.6 21.4 Z" fill={c} />
          {/* 號口 */}
          <line x1="29" y1="14.8" x2="36" y2="21.6" stroke={c} strokeWidth="2.6" strokeLinecap="round" />
          {/* 兩道箍 */}
          <g stroke={INNER} strokeWidth="1.2" strokeLinecap="round">
            <line x1="17.4" y1="28.8" x2="18.1" y2="24.4" />
            <line x1="24.8" y1="29.2" x2="23.2" y2="22.6" />
          </g>
          {/* 吹口 */}
          <circle cx="14" cy="21" r="1.3" fill={c} />
          {/* 聲響 */}
          <g stroke={c} strokeWidth="1.9" strokeLinecap="round">
            <line x1="33.8" y1="13.4" x2="34.6" y2="11.2" />
            <line x1="36.6" y1="16" x2="38.6" y2="14.6" />
            <line x1="38" y1="20" x2="40.4" y2="20" />
          </g>
        </g>
      )
    case 'shutoutWins': // 完封:鎖頭上寫 0
      return (
        <g fill={c}>
          <path d="M19.4 22 V18.6 Q19.4 13.6 24 13.6 Q28.6 13.6 28.6 18.6 V22" fill="none" stroke={c} strokeWidth="2.4" />
          <rect x="16" y="21.5" width="16" height="12" rx="2" />
          <text x="24" y="27.8" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="9" fill={INNER}>
            0
          </text>
        </g>
      )
    case 'line3Wins': // 巧取:三枚金幣斜連成一線
      return (
        <g>
          <line x1="15" y1="33" x2="33" y2="15" stroke={c} strokeWidth="1.6" strokeLinecap="round" />
          {[
            [17.5, 30.5],
            [24, 24],
            [30.5, 17.5],
          ].map(([x, y]) => (
            <g key={x}>
              <circle cx={x} cy={y} r="3.7" fill={c} />
              <circle cx={x} cy={y} r="1.7" fill={INNER} />
            </g>
          ))}
        </g>
      )
    case 'closeWins': // 險勝:千鈞一髮(一根快斷的細線吊著一把往下的劍,左右晃 + 一滴冷汗)
      return (
        <g>
          {/* 細線(中間快斷了) */}
          <g stroke={c} strokeWidth="0.9" strokeLinecap="round">
            <line x1="24" y1="9.4" x2="24" y2="11.2" />
            <line x1="24" y1="12.2" x2="24" y2="13.6" />
            <line x1="24" y1="11.2" x2="23.1" y2="11.9" />
            <line x1="24" y1="12.2" x2="24.9" y2="11.5" />
          </g>
          <g fill={c}>
            {/* 劍首 + 劍柄 + 護手 */}
            <circle cx="24" cy="14.8" r="1.5" />
            <rect x="23" y="15.8" width="2" height="4" rx="0.6" />
            <rect x="18.2" y="19.4" width="11.6" height="2.2" rx="1.1" />
            {/* 劍身 */}
            <path d="M21.9 21.4 H26.1 V30.6 L24 35.2 L21.9 30.6 Z" />
          </g>
          <line x1="24" y1="22.6" x2="24" y2="30.4" stroke={INNER} strokeWidth="0.9" strokeLinecap="round" />
          {/* 左右晃 */}
          <g stroke={c} strokeWidth="1.3" strokeLinecap="round" fill="none">
            <path d="M18.4 33 Q16.8 30.2 17.6 27" />
            <path d="M29.6 33 Q31.2 30.2 30.4 27" />
          </g>
          {/* 冷汗 */}
          <path transform="translate(31.4 14.4)" d="M0 -2.4 Q1.9 0.6 0 1.9 Q-1.9 0.6 0 -2.4 Z" fill={c} />
        </g>
      )
    case 'royalFlush': // 皇家禮炮:皇冠
      return (
        <g fill={c}>
          <path d="M15 30 L14 18.5 L19.6 23.2 L24 15 L28.4 23.2 L34 18.5 L33 30 Z" />
          <rect x="15" y="30.6" width="18" height="2.8" rx="1" />
          <circle cx="14" cy="17.6" r="1.5" />
          <circle cx="24" cy="14" r="1.6" />
          <circle cx="34" cy="17.6" r="1.5" />
          <g fill={INNER}>
            <circle cx="19.5" cy="27" r="1.3" />
            <circle cx="24" cy="26.4" r="1.6" />
            <circle cx="28.5" cy="27" r="1.3" />
          </g>
        </g>
      )
    case 'swapLuck': // 天降甘霖:雲 + 三滴雨
      return (
        <g fill={c}>
          <circle cx="19.6" cy="21.4" r="4.4" />
          <circle cx="25.4" cy="18.8" r="5.4" />
          <circle cx="30.4" cy="22" r="3.8" />
          <rect x="15.2" y="21" width="19" height="5.4" rx="2.7" />
          {[
            [18.6, 30.4],
            [24.2, 31.8],
            [29.8, 30.4],
          ].map(([x, y]) => (
            <path key={x} transform={`translate(${x} ${y})`} d="M0 -2.8 Q2.1 0.4 0 2 Q-2.1 0.4 0 -2.8 Z" />
          ))}
        </g>
      )
    case 'peekLuck': // 洞燭先機:點亮的蠟燭
      return (
        <g fill={c}>
          <path d="M24 12.4 Q27.6 16.8 24 20.4 Q20.4 16.8 24 12.4 Z" />
          <path d="M24 15.8 Q25.3 17.6 24 19.1 Q22.7 17.6 24 15.8 Z" fill={INNER} />
          <rect x="23.4" y="20.2" width="1.2" height="2" />
          <rect x="20" y="22" width="8" height="10.8" rx="1" />
          <rect x="17.5" y="32.4" width="13" height="2" rx="1" />
          <g stroke={c} strokeWidth="1.4" strokeLinecap="round">
            <line x1="18.6" y1="14.6" x2="17" y2="13.4" />
            <line x1="29.4" y1="14.6" x2="31" y2="13.4" />
            <line x1="18.2" y1="18.6" x2="16.2" y2="18.6" />
            <line x1="29.8" y1="18.6" x2="31.8" y2="18.6" />
          </g>
        </g>
      )
    case 'spyWins': // 知己知彼:眼睛,瞳孔是黑桃
      return (
        <g>
          <path d="M12.8 24 Q24 13.4 35.2 24 Q24 34.6 12.8 24 Z" fill={c} />
          <circle cx="24" cy="24" r="5.4" fill={INNER} />
          <path
            transform="translate(24 23.8) scale(0.95)"
            d="M0 -3.2 C1.6 -1.4 3.2 -0.4 3.2 1 C3.2 2.4 1.4 2.8 0.4 1.8 L1 3.4 H-1 L-0.4 1.8 C-1.4 2.8 -3.2 2.4 -3.2 1 C-3.2 -0.4 -1.6 -1.4 0 -3.2 Z"
            fill={c}
          />
        </g>
      )
    case 'stagesCleared': // 過關斬將:城池(城牆 + 中間城樓 + 城門),城樓上插一面方旗
      return (
        <g fill={c} transform="translate(0 0.8)">
          {/* 城牆 + 城垛 */}
          <rect x="12.6" y="25" width="22.8" height="9" />
          {[12.6, 16.2, 29.4, 33].map((x) => (
            <rect key={x} x={x} y="22.8" width="2.4" height="2.4" />
          ))}
          {/* 城樓 + 城垛 */}
          <rect x="19" y="18.2" width="10" height="15.8" />
          {[19, 22.8, 26.6].map((x) => (
            <rect key={x} x={x} y="16" width="2.4" height="2.4" />
          ))}
          {/* 城門 + 城樓小窗 */}
          <g fill={INNER}>
            <path d="M21.4 34 V30 Q24 26.6 26.6 30 V34 Z" />
            <rect x="23.2" y="20.6" width="1.6" height="2.8" rx="0.8" />
          </g>
          {/* 旗桿 + 方旗(微微飄) */}
          <line x1="24" y1="16.2" x2="24" y2="10.8" stroke={c} strokeWidth="1.6" strokeLinecap="round" />
          <path d="M24.6 11 Q27.4 10.3 30.8 11 V15.2 Q27.4 14.5 24.6 15.2 Z" />
        </g>
      )
    case 'richDiamonds': // 富甲一方:大鑽石
      return (
        <g>
          <path d="M15 20.2 L19.4 14.6 H28.6 L33 20.2 L24 33.4 Z" fill={c} />
          <g stroke={INNER} strokeWidth="1.1" fill="none" strokeLinejoin="round">
            <path d="M15.4 20.2 H32.6" />
            <path d="M19.4 14.8 L21.6 20.2 L24 33 M28.6 14.8 L26.4 20.2 L24 33 M21.6 20.2 L24 14.8 L26.4 20.2" />
          </g>
        </g>
      )
    case 'paidStickers': // 貼圖集冊:冊子上貼一張笑臉
      return (
        <g>
          <rect x="15.4" y="14.2" width="17.6" height="19.2" rx="1.8" fill={c} />
          <line x1="18.6" y1="14.6" x2="18.6" y2="33" stroke={INNER} strokeWidth="1.2" />
          <circle cx="25.8" cy="23.8" r="5" fill={INNER} />
          <circle cx="24.1" cy="22.6" r="0.9" fill={c} />
          <circle cx="27.5" cy="22.6" r="0.9" fill={c} />
          <path d="M23.4 25 Q25.8 27.4 28.2 25" stroke={c} strokeWidth="1.2" fill="none" strokeLinecap="round" />
        </g>
      )
    case 'signin': // 全勤獎:月曆打勾
      return (
        <g>
          <rect x="15" y="16" width="18" height="17" rx="2" fill={c} />
          <line x1="15.5" y1="20.6" x2="32.5" y2="20.6" stroke={INNER} strokeWidth="1.2" />
          <line x1="19.5" y1="13.4" x2="19.5" y2="17.6" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <line x1="28.5" y1="13.4" x2="28.5" y2="17.6" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <path d="M19.4 26.6 L22.6 29.6 L28.8 23.4" stroke={INNER} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )
    case 'lucky777': // 幸運 777
      return (
        <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="11" letterSpacing="-0.4" fill={c}>
          777
        </text>
      )
    case 'nightOwl': // 夜貓子:貓頭 + 彎月
      return (
        <g fill={c}>
          <path d="M16.6 23 L16.8 15.2 L21.6 19.8 Z" />
          <path d="M29.4 23 L29.2 15.2 L24.4 19.8 Z" />
          <circle cx="23" cy="26.4" r="7.2" />
          <g fill={INNER}>
            <ellipse cx="20.3" cy="25.8" rx="1.2" ry="2" />
            <ellipse cx="25.7" cy="25.8" rx="1.2" ry="2" />
            <path d="M22 29 H24 L23 30.2 Z" />
          </g>
          <circle cx="32" cy="15.6" r="3" />
          <circle cx="33.4" cy="14.4" r="2.6" fill={INNER} />
        </g>
      )
    case 'earlyBird': // 早起鳥兒:地平線上的太陽 + 一隻鳥
      return (
        <g>
          <line x1="14" y1="31" x2="34" y2="31" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <path d="M17.6 30.4 A6.4 6.4 0 0 1 30.4 30.4 Z" fill={c} />
          <g stroke={c} strokeWidth="1.5" strokeLinecap="round">
            {[150, 120, 90, 60, 30].map((a) => {
              const r = (a * Math.PI) / 180
              return <line key={a} x1={24 + 8.2 * Math.cos(r)} y1={30.4 - 8.2 * Math.sin(r)} x2={24 + 10.2 * Math.cos(r)} y2={30.4 - 10.2 * Math.sin(r)} />
            })}
          </g>
          <path d="M25.6 16 Q27.6 14 29.6 16 Q31.6 14 33.6 16" stroke={c} strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )
    default: {
      return (
        <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="16" fill={c}>
          ★
        </text>
      )
    }
  }
}

export default function Badge({
  icon,
  tier,
  size = 44,
  locked = false,
  hidden = false,
  animate = true,
}: {
  icon: string
  tier: AchTier
  size?: number
  locked?: boolean
  /** 隱藏成就:紫框(只有 1 階) */
  hidden?: boolean
  /** 白金 / 鑽石的動畫(預設開;鎖住的徽章一律不動) */
  animate?: boolean
}) {
  const t = locked ? TIER[0] : hidden ? HIDDEN : TIER[tier] ?? TIER[0]
  const uid = useId().replace(/:/g, '')
  // 每個徽章的起始時間錯開,整頁不會同時閃
  const delay = useMemo(() => Math.random() * 6, [])
  const fx = animate && !locked && !hidden ? tier : 0
  const em = t.em ?? t.hi
  return (
    <svg
      className="badge"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      style={{ display: 'block', overflow: 'visible', opacity: locked ? 0.4 : 1, filter: locked ? 'grayscale(0.75)' : 'drop-shadow(0 1px 2px rgba(0,0,0,.35))', ['--bd' as string]: `${delay.toFixed(2)}s` } as CSSProperties}
    >
      {fx === 4 && (
        <defs>
          <clipPath id={`bc${uid}`}>
            <polygon points={OCT} />
          </clipPath>
          <linearGradient id={`bg${uid}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#fffdf2" stopOpacity="0" />
            <stop offset="0.5" stopColor="#fffdf2" stopOpacity="0.85" />
            <stop offset="1" stopColor="#fffdf2" stopOpacity="0" />
          </linearGradient>
        </defs>
      )}
      {/* 鑽石:很淺很慢的外圈光暈 */}
      {fx === 5 && <polygon className="badge__halo" points={OCT} fill="none" stroke="#bfe8ff" strokeWidth="3.2" />}
      {/* faceted octagon frame */}
      <polygon points={OCT} fill={t.rim} />
      <polygon points={OCT_IN} fill={t.face} />
      {/* 鑽石切面 */}
      {tier === 5 && !locked && !hidden && (
        <g fill="#ffffff" opacity="0.45">
          {FACETS.map((p) => (
            <polygon key={p} points={p} />
          ))}
        </g>
      )}
      <polygon points={OCT_IN} fill="none" stroke={t.hi} strokeWidth="1.6" />
      {/* top-left bevel highlight for a metallic read */}
      <polygon points="17.6,7.4 30.4,7.4 24,13 " fill={t.hi} opacity="0.55" />
      {/* recessed inner disc + family emblem */}
      <circle cx="24" cy="24" r="13.5" fill={INNER} stroke={t.rim} strokeWidth="1.6" />
      {hidden && locked ? (
        <text x="24" y="25" textAnchor="middle" dominantBaseline="central" fontFamily="var(--font-display)" fontWeight="900" fontSize="16" fill={em}>
          ?
        </text>
      ) : (
        <Emblem icon={icon} tier={tier} c={em} />
      )}
      {/* 白金:斜光帶掃過(裁在八角形內) */}
      {fx === 4 && (
        <g clipPath={`url(#bc${uid})`}>
          <rect className="badge__shine" x="-14" y="-6" width="12" height="60" fill={`url(#bg${uid})`} />
        </g>
      )}
      {/* 鑽石:四角星芒輪流閃 */}
      {fx === 5 &&
        SPARKS.map(([x, y, s], i) => (
          <g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
            <path className="badge__spark" d={STAR} fill="#ffffff" style={{ ['--si' as string]: i } as CSSProperties} />
          </g>
        ))}
    </svg>
  )
}
