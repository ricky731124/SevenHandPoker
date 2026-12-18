import { useEffect, useId, useState, type CSSProperties } from 'react'
import { makeBlank, makeJoker, type Card as TCard, type Rank, type Suit } from '../../game/cards'
import type { ArtBox, ArtPoint } from '../theme/themes'
import { sfx } from '../../audio/sfx'
import Card from './Card'

/** 主圖特效(HeroFx / XmasFx)共用的零件:定位、抽牌點、Logo 掃光、冒出來的符號。 */

/** 點抽牌點抽過一張後,要等多久才能再點(光粒子回來) */
export const DRAW_COOLDOWN = 10000

/** 圖的原始寬高 → 把原圖座標換成特效層裡的百分比位置 */
export function placer(w: number, h: number) {
  return {
    at: (p: ArtPoint): CSSProperties => ({ left: `${(p[0] / w) * 100}%`, top: `${(p[1] / h) * 100}%` }),
    box: ([x, y, bw, bh]: ArtBox): CSSProperties => ({
      left: `${(x / w) * 100}%`,
      top: `${(y / h) * 100}%`,
      width: `${(bw / w) * 100}%`,
      height: `${(bh / h) * 100}%`,
    }),
  }
}

// 固定的亂數表(每次長得一樣,截圖比對才穩)
export function table<T>(n: number, seed: number, make: (r: () => number) => T): T[] {
  let s = seed
  const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  return Array.from({ length: n }, () => make(r))
}
const MOTES = table(10, 23, (r) => ({ x: `${5 + r() * 90}%`, dx: `${(r() - 0.5) * 500}%`, d: -r() * 4, t: 2.6 + r() * 1.8 }))

/** 抽到哪張:52 張一般牌 + 空白牌 + 鬼牌,機率一樣 */
function randomCard(): TCard {
  const i = Math.floor(Math.random() * 54)
  if (i === 52) return makeBlank('fx')
  if (i === 53) return makeJoker('fx')
  const suits: Suit[] = ['S', 'H', 'D', 'C']
  return { id: 'fx', suit: suits[i % 4], rank: ((i >> 2) + 2) as Rank }
}

/**
 * 可以點來抽牌的地方(咖啡廳的牌堆、聖誕街頭橘貓手上的牌):光粒子往上飄;點一下彈出一張牌(正面,含空白 / 鬼牌),
 * 彈 1 秒、停 1 秒、淡 1 秒;點過光粒子消失,DRAW_COOLDOWN 後回來才能再點。
 * 之後要改成「抽運勢 / 發鑽石」只要換 onDraw 這段。
 */
export function DrawSpot({ deck, deckBox, artW, artH, cardH }: { deck: ArtPoint; deckBox: ArtBox; artW: number; artH: number; cardH: number }) {
  const [ready, setReady] = useState(true)
  const [drawn, setDrawn] = useState<{ n: number; card: TCard } | null>(null)
  useEffect(() => {
    if (ready) return
    const t = window.setTimeout(() => setReady(true), DRAW_COOLDOWN)
    return () => window.clearTimeout(t)
  }, [ready])
  const onDraw = () => {
    if (!ready) return
    sfx.unlock()
    sfx.select() // 選牌的音效(不用發牌 / 補牌那種)
    setReady(false)
    setDrawn((d) => ({ n: (d?.n ?? 0) + 1, card: randomCard() }))
  }
  const { at, box } = placer(artW, artH)
  return (
    <>
      <div className={`sfx-deckbox${ready ? ' is-ready' : ''}`} style={box(deckBox)} onClick={onDraw}>
        {drawn && (
          <span key={drawn.n} className="sfx-draw">
            <Card card={drawn.card} w={Math.round(cardH * 0.1)} />
          </span>
        )}
      </div>
      {ready && (
        <div className="sfx-deck" style={at(deck)}>
          {MOTES.map((m, i) => (
            <span key={i} className="sfx-mote" style={{ ['--dx' as string]: m.dx, animationDelay: `${m.d}s`, animationDuration: `${m.t}s`, left: m.x }} />
          ))}
        </div>
      )}
    </>
  )
}

/** Logo 掃光:斜白光掃過,遮罩讓光只落在字和籌碼上 */
export function LogoShine({ logo, artW, artH }: { logo: { box: ArtBox; mask: string }; artW: number; artH: number }) {
  const mask = `url(${import.meta.env.BASE_URL}${logo.mask})`
  return (
    <div className="sfx-logo" style={{ ...placer(artW, artH).box(logo.box), WebkitMaskImage: mask, maskImage: mask }}>
      <span className="sfx-logo__band" />
    </div>
  )
}

export type Sym =
  | 'smile' | 'anger' | 'idea' | 'shock' | 'party' | 'cry'
  | 'heart' | 'blush' | 'storm' | 'hoho' | 'gift' | 'note' | 'zzz'

/** 大哭臉(照 😭 畫):眼睛瞇成 ∩、嘴巴張大、兩道眼淚從眼睛一路流到下巴 */
function Cry() {
  const clip = `sfx-cry-${useId().replace(/:/g, '')}`
  return (
    <svg viewBox="0 0 40 40">
      <defs>
        <clipPath id={clip}>
          <circle cx="20" cy="20" r="16" />
        </clipPath>
      </defs>
      <circle cx="20" cy="20" r="16" fill="#ffcc3d" stroke="#fff" strokeWidth="4" />
      <g clipPath={`url(#${clip})`}>
        {/* 眼淚:眼睛下緣往下變寬,流出臉的下緣 */}
        <path d="M8.6 17.6h7l1.6 20H6.4z" fill="#3ea6ee" />
        <path d="M24.4 17.6h7l2.2 20H22.8z" fill="#3ea6ee" />
        <path d="M10.4 19.5l-.9 16M26.2 19.5l-.6 16" stroke="#9ad6ff" strokeWidth="1.3" strokeLinecap="round" />
      </g>
      <circle cx="20" cy="20" r="16" fill="none" stroke="#c98a12" strokeWidth="1.8" />
      {/* 八字眉 */}
      <path d="M9.5 12.6l5-2M30.5 12.6l-5-2" stroke="#6b3a0c" strokeWidth="1.8" strokeLinecap="round" />
      {/* 閉著的眼睛 ∩ */}
      <path d="M8.8 18q3.3-4.2 6.6 0M24.6 18q3.3-4.2 6.6 0" fill="none" stroke="#6b3a0c" strokeWidth="2.3" strokeLinecap="round" />
      {/* 哇哇大哭的嘴:上緣拱起、嘴角往下(∩ 形),舌頭在下緣 */}
      <path d="M13 31.6Q12.8 23 20 22.6Q27.2 23 27 31.6Q20 29.4 13 31.6Z" fill="#6b2a0c" />
      <path d="M15.6 30.9Q20 26.8 24.4 30.9Q20 29.6 15.6 30.9Z" fill="#f2667a" />
    </svg>
  )
}

/** 漫畫風符號(自己畫,各平台長得一樣;emoji 在 iPhone / 安卓 / 電腦都不同)。外圈白邊讓它在圖上看得清楚。 */
export function Symbol({ sym }: { sym: Sym }) {
  if (sym === 'anger') {
    const d = 'M15 5 Q15 15 5 15 M25 5 Q25 15 35 15 M15 35 Q15 25 5 25 M25 35 Q25 25 35 25'
    return (
      <svg viewBox="0 0 40 40">
        <path d={d} fill="none" stroke="#fff" strokeWidth="9" strokeLinecap="round" />
        <path d={d} fill="none" stroke="#e0322b" strokeWidth="5" strokeLinecap="round" />
      </svg>
    )
  }
  if (sym === 'shock') {
    return (
      <svg viewBox="0 0 40 40">
        <path d="M20 5 L20 25" stroke="#fff" strokeWidth="12" strokeLinecap="round" />
        <circle cx="20" cy="34" r="5.5" fill="#fff" />
        <path d="M20 5 L20 25" stroke="#e0322b" strokeWidth="7" strokeLinecap="round" />
        <circle cx="20" cy="34" r="3.6" fill="#e0322b" />
      </svg>
    )
  }
  if (sym === 'idea') {
    return (
      <svg viewBox="0 0 40 40">
        <g stroke="#fff" strokeWidth="6" strokeLinecap="round">
          <path d="M20 2v3M6 8l2.5 2.5M34 8l-2.5 2.5M2 20h3M35 20h3" />
        </g>
        <g stroke="#f6b81f" strokeWidth="2.6" strokeLinecap="round">
          <path d="M20 2v3M6 8l2.5 2.5M34 8l-2.5 2.5M2 20h3M35 20h3" />
        </g>
        <path d="M20 9a10 10 0 0 0-6 18v4h12v-4a10 10 0 0 0-6-18z" fill="#ffe066" stroke="#fff" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke" />
        <path d="M20 9a10 10 0 0 0-6 18v4h12v-4a10 10 0 0 0-6-18z" fill="#ffe066" stroke="#c98a12" strokeWidth="1.8" strokeLinejoin="round" />
        <rect x="15" y="31" width="10" height="5" rx="1.5" fill="#9a8f80" stroke="#fff" strokeWidth="1.5" />
      </svg>
    )
  }
  if (sym === 'party') {
    // 拉炮:左下往右上噴,彩帶 + 紙花
    const cone = 'M4 36 L13 15 L25 27 Z'
    return (
      <svg viewBox="0 0 40 40">
        <path d={cone} fill="#fff" stroke="#fff" strokeWidth="5" strokeLinejoin="round" />
        <path d={cone} fill="#ffb43a" stroke="#c46a10" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M8.4 25.6 L16.6 18.4 M6.2 30.8 L21 24" stroke="#e8432e" strokeWidth="2.6" strokeLinecap="round" />
        <g fill="none" strokeWidth="2.6" strokeLinecap="round">
          <path d="M18 14 Q20 8 16 4" stroke="#fff" strokeWidth="5" />
          <path d="M18 14 Q20 8 16 4" stroke="#3aa0f0" />
          <path d="M26 22 Q32 21 35 15" stroke="#fff" strokeWidth="5" />
          <path d="M26 22 Q32 21 35 15" stroke="#ec4f9a" />
        </g>
        <g stroke="#fff" strokeWidth="1.4" paintOrder="stroke">
          <rect x="24" y="5" width="4.5" height="4.5" rx="1" fill="#f6c21c" transform="rotate(25 26 7)" />
          <circle cx="33" cy="8" r="2.4" fill="#e8432e" />
          <rect x="29" y="27" width="4.5" height="4.5" rx="1" fill="#4fbf5a" transform="rotate(-20 31 29)" />
          <circle cx="23" cy="13" r="2" fill="#3aa0f0" />
          <circle cx="36" cy="22" r="1.8" fill="#f6c21c" />
        </g>
      </svg>
    )
  }
  if (sym === 'cry') return <Cry />
  if (sym === 'heart') {
    // 愛心(旁邊兩顆小愛心),柴柴送禮
    const h = (x: number, y: number, s: number) =>
      `M${x} ${y + 3 * s}C${x} ${y - 1 * s} ${x - 6 * s} ${y - 3 * s} ${x - 8 * s} ${y + 1 * s}C${x - 10 * s} ${y + 5 * s} ${x - 5 * s} ${y + 9 * s} ${x} ${y + 13 * s}C${x + 5 * s} ${y + 9 * s} ${x + 10 * s} ${y + 5 * s} ${x + 8 * s} ${y + 1 * s}C${x + 6 * s} ${y - 3 * s} ${x} ${y - 1 * s} ${x} ${y + 3 * s}Z`
    return (
      <svg viewBox="0 0 40 40">
        <path d={h(19, 10, 1.55)} fill="#ff4f74" stroke="#fff" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke" />
        <path d={h(19, 10, 1.55)} fill="none" stroke="#c4234a" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M13 15q1.5-3 4-2.6" fill="none" stroke="#ffd0dc" strokeWidth="2" strokeLinecap="round" />
        <path d={h(34, 4, 0.55)} fill="#ff7c96" stroke="#fff" strokeWidth="2.4" strokeLinejoin="round" paintOrder="stroke" />
        <path d={h(6, 27, 0.45)} fill="#ff7c96" stroke="#fff" strokeWidth="2.2" strokeLinejoin="round" paintOrder="stroke" />
      </svg>
    )
  }
  if (sym === 'blush') {
    // 害羞臉:瞇眼 ^ ^、大片紅暈加斜線、小小的波浪嘴,旁邊一顆小愛心
    return (
      <svg viewBox="0 0 40 40">
        <circle cx="19" cy="22" r="15" fill="#ffd54a" stroke="#fff" strokeWidth="4" />
        <circle cx="19" cy="22" r="15" fill="none" stroke="#c98a12" strokeWidth="1.8" />
        <ellipse cx="10.5" cy="25.5" rx="5" ry="3.4" fill="#ff7f9a" opacity="0.85" />
        <ellipse cx="27.5" cy="25.5" rx="5" ry="3.4" fill="#ff7f9a" opacity="0.85" />
        <path d="M8 27l2-3.4M11 27.6l2-3.4M25 27.6l2-3.4M28 27l2-3.4" stroke="#e2456b" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M10.5 19.5l3-2.6 3 2.6M21.5 19.5l3-2.6 3 2.6" fill="none" stroke="#6b3a0c" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M16 29q1.5-1.4 3 0t3 0" fill="none" stroke="#6b3a0c" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M37 6c0-2.2-3.2-3.2-4.3-1C31.6 2.8 28.4 3.8 28.4 6c0 2.4 4.3 5.2 4.3 5.2S37 8.4 37 6z" fill="#ff5d80" stroke="#fff" strokeWidth="2.2" paintOrder="stroke" />
      </svg>
    )
  }
  if (sym === 'storm') {
    // 頭上一朵小烏雲 + 閃電(去死去死團的冷眼)
    return (
      <svg viewBox="0 0 40 40">
        <path d="M10 24a7 7 0 0 1 1-13.9A9 9 0 0 1 28 9a7.5 7.5 0 0 1 2 15z" fill="#5b6577" stroke="#fff" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke" />
        <path d="M10 24a7 7 0 0 1 1-13.9A9 9 0 0 1 28 9a7.5 7.5 0 0 1 2 15z" fill="none" stroke="#323a48" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M14 14q4-3 9-1" fill="none" stroke="#8792a6" strokeWidth="2" strokeLinecap="round" />
        <path d="M21 23l-5 8h5l-3 8 9-11h-5l3-5z" fill="#ffd43b" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" paintOrder="stroke" />
        <path d="M21 23l-5 8h5l-3 8 9-11h-5l3-5z" fill="none" stroke="#c98a12" strokeWidth="1.1" strokeLinejoin="round" />
      </svg>
    )
  }
  if (sym === 'hoho') {
    // 聖誕老人的「HO HO」:紅底字卡(比別的符號寬,外層 .sfx-bub--wide)
    return (
      <svg viewBox="0 0 80 40">
        <rect x="3" y="5" width="74" height="30" rx="15" fill="#d8323a" stroke="#fff" strokeWidth="4" />
        <rect x="3" y="5" width="74" height="30" rx="15" fill="none" stroke="#8e1a20" strokeWidth="1.4" />
        <text x="40" y="27.5" textAnchor="middle" fontFamily="Arial Black, Arial, sans-serif" fontWeight="900" fontSize="17" fill="#fff" letterSpacing="1">HO HO</text>
      </svg>
    )
  }
  if (sym === 'gift') {
    return (
      <svg viewBox="0 0 40 40">
        <g stroke="#fff" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">
          <rect x="7" y="17" width="26" height="19" rx="2" fill="#e8432e" />
          <rect x="5" y="12" width="30" height="7" rx="2" fill="#f0563f" />
        </g>
        <rect x="7" y="17" width="26" height="19" rx="2" fill="none" stroke="#9c2416" strokeWidth="1.2" />
        <rect x="17.5" y="12" width="5" height="24" fill="#ffd43b" />
        <path d="M20 12c-3-6-10-6-9-2s9 2 9 2zM20 12c3-6 10-6 9-2s-9 2-9 2z" fill="#ffd43b" stroke="#c98a12" strokeWidth="1.2" />
      </svg>
    )
  }
  if (sym === 'note') {
    // 音符(鈴鐺叮噹 / 小鳥唱歌)
    return (
      <svg viewBox="0 0 40 40">
        <g stroke="#fff" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke" fill="#3a8fe0">
          <path d="M15 8l18-4v22a5 4 0 1 1-3-3.6V11l-12 2.6V30a5 4 0 1 1-3-3.6z" />
        </g>
        <path d="M15 8l18-4v22a5 4 0 1 1-3-3.6V11l-12 2.6V30a5 4 0 1 1-3-3.6z" fill="none" stroke="#1d5a99" strokeWidth="1.1" strokeLinejoin="round" />
        <path d="M5 14l2 2M3 21h3" stroke="#ffd43b" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    )
  }
  if (sym === 'zzz') {
    return (
      <svg viewBox="0 0 40 40">
        <g fontFamily="Arial Black, Arial, sans-serif" fontWeight="900" fill="#6d8fd6" stroke="#fff" strokeWidth="3" paintOrder="stroke">
          <text x="4" y="36" fontSize="17">Z</text>
          <text x="17" y="25" fontSize="13">Z</text>
          <text x="27" y="15" fontSize="10">Z</text>
        </g>
      </svg>
    )
  }

  // smile
  return (
    <svg viewBox="0 0 40 40">
      <circle cx="20" cy="20" r="16" fill="#ffd54a" stroke="#fff" strokeWidth="4" />
      <circle cx="20" cy="20" r="16" fill="none" stroke="#c98a12" strokeWidth="1.8" />
      <path d="M12.5 17.5q2.5-3 5 0M22.5 17.5q2.5-3 5 0" fill="none" stroke="#6b3a0c" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M13 23q7 7 14 0" fill="none" stroke="#6b3a0c" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="11" cy="23.5" r="2.3" fill="#ff8a7a" opacity="0.7" />
      <circle cx="29" cy="23.5" r="2.3" fill="#ff8a7a" opacity="0.7" />
    </svg>
  )
}
