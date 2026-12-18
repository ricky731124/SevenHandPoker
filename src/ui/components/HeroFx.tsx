import { useEffect, useState, useSyncExternalStore } from 'react'
import { getCanvas, subscribeCanvas } from '../../platform/canvas'
import { artRect, type CafeTheme, type Theme } from '../theme/themes'
import { useTheme } from '../../state/themeStore'
import { DrawSpot, LogoShine, placer, Symbol, table, type Sym } from './heroShared'
import XmasFx from './XmasFx'
import './HeroFx.css'

/**
 * 主圖特效層,開場頁和大廳共用,疊在 HeroArt 上面;照主題的 fx 換一套(聖誕街頭 → XmasFx)。
 * 咖啡廳(fx = 'cafe'):
 *   1. 貓鳥互動(只有開場頁):貓冒 😊 → 麻雀冒 💢 / 貓冒 💡 → 麻雀冒 ❗ / 貓冒 🎉 → 麻雀冒 😭;每 2 秒冒一個
 *   2. 蓋著的牌堆:光粒子往上飄;點一下彈出一張牌(heroShared DrawSpot)
 *   3. Logo:火焰忽明忽暗 + 火星;每 12 秒一道白光掃過字和籌碼
 *   4. 吊燈的光暈慢慢、輕輕地晃
 *   5. 空中細小光點慢慢飄
 * 位置一律以「圖」為準(themes.ts 的原圖座標 → artRect 換算;網頁版寬畫面換寬版圖時用寬版圖那一套座標)。
 * 只用 transform / opacity 的 CSS 動畫;系統設定「減少動態效果」時整層不顯示(HeroFx.css)。
 */
/** bubbles = 角色頭上冒符號(大廳不要,開場頁才有);preview = 主題預覽指定的主題(沒給 = 目前的主題) */
export default function HeroFx({ bubbles = true, preview }: { bubbles?: boolean; preview?: Theme }) {
  const current = useTheme()
  const theme = preview ?? current
  if (theme.fx === 'xmas') return <XmasFx key={theme.id} theme={theme} bubbles={bubbles} />
  return <CafeFx key={theme.id} theme={theme} bubbles={bubbles} />
}

const PAIRS: [cat: Sym, bird: Sym][] = [
  ['smile', 'anger'],
  ['idea', 'shock'],
  ['party', 'cry'],
]
/** 每隔多久冒一個符號(貓、麻雀輪流) */
const BUBBLE_GAP = 2000

function CafeFx({ theme, bubbles }: { theme: CafeTheme; bubbles: boolean }) {
  const c = useSyncExternalStore(subscribeCanvas, getCanvas)
  const [cat, setCat] = useState<{ sym: Sym; n: number } | null>(null)
  const [bird, setBird] = useState<{ sym: Sym; n: number } | null>(null)

  // 貓先、麻雀接著,一對演完換下一對(不跟上一對重複);n 遞增讓同一個符號再冒一次時動畫重播
  useEffect(() => {
    if (!bubbles) return
    let n = 0
    let t = 0
    let last = -1
    const next = () => {
      let p = Math.floor(Math.random() * (PAIRS.length - 1))
      if (p >= last) p++
      if (last < 0) p = Math.floor(Math.random() * PAIRS.length)
      last = p
      const [a, b] = PAIRS[p]
      t = window.setTimeout(() => {
        setCat({ sym: a, n: ++n })
        t = window.setTimeout(() => {
          setBird({ sym: b, n: ++n })
          next()
        }, BUBBLE_GAP)
      }, BUBBLE_GAP)
    }
    next()
    return () => window.clearTimeout(t)
  }, [bubbles])

  const r = artRect(c.w, c.h, theme) // 用哪張圖(一般 / 寬版)、畫在哪裡
  const art = r.art
  const a = art.anchors
  const { at } = placer(art.w, art.h)

  return (
    <div className="sfx" style={{ left: r.x, top: r.y, width: r.w, height: r.h, ['--ah' as string]: `${r.h}px` }} aria-hidden>
      {a.lamps.map((p, i) => (
        <span key={i} className="sfx-lamp" style={{ ...at(p), animationDelay: `${-i * 2.3}s` }} />
      ))}
      {SPECKS.map((s, i) => (
        <span key={i} className="sfx-speck" style={{ left: `${s.x}%`, top: `${s.y}%`, animationDelay: `${s.d}s`, animationDuration: `${s.t}s` }} />
      ))}
      <div className="sfx-fire" style={at(a.fire)}>
        <span className="sfx-fire__glow" />
        {EMBERS.map((e, i) => (
          <span key={i} className="sfx-ember" style={{ ['--dx' as string]: e.dx, animationDelay: `${e.d}s`, animationDuration: `${e.t}s`, left: e.x }} />
        ))}
      </div>
      <LogoShine logo={a.logo} artW={art.w} artH={art.h} />
      <DrawSpot deck={a.deck} deckBox={a.deckBox} artW={art.w} artH={art.h} cardH={r.h} />
      {bubbles && cat && (
        <span key={cat.n} className="sfx-bub" style={at(a.cat)}>
          <Symbol sym={cat.sym} />
        </span>
      )}
      {bubbles && bird && (
        <span key={bird.n} className="sfx-bub" style={at(a.bird)}>
          <Symbol sym={bird.sym} />
        </span>
      )}
    </div>
  )
}

const SPECKS = table(16, 7, (r) => ({ x: 4 + r() * 92, y: 6 + r() * 70, d: -r() * 9, t: 7 + r() * 5 }))
// x = 在火焰那一塊裡的橫向位置;dx = 往上飄時左右偏多少(粒子自己寬度的百分比)
const EMBERS = table(8, 11, (r) => ({ x: `${15 + r() * 70}%`, dx: `${(r() - 0.5) * 600}%`, d: -r() * 3, t: 2 + r() * 1.6 }))
