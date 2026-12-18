import { useEffect, useState, useSyncExternalStore } from 'react'
import { getCanvas, subscribeCanvas } from '../../platform/canvas'
import { artRect, type XmasActor, type XmasTheme } from '../theme/themes'
import { DrawSpot, LogoShine, placer, Symbol, table, type Sym } from './heroShared'
import './XmasFx.css'

/**
 * 聖誕街頭主題的特效層(HeroFx 照主題切過來),開場頁 + 大廳共用,疊在背景圖上、按鈕後面:
 *   1. 飄雪:全畫面雪花慢慢落下、左右晃
 *   2. 彩燈一顆顆閃、路燈暖光呼吸、鹿的紅鼻子一閃一閃、Logo 後面扇形牌的金光
 *   3. Logo 掃光(遮罩 public/fx/logo-mask-xmas*.webp)
 *   4. 橘貓手上的牌:光粒子 + 點了抽一張(heroShared DrawSpot,跟咖啡廳牌堆同一套)
 *   5. 小劇場(只有開場頁):一次演一段,角色頭上輪流冒符號,演完隨機等 3~7 秒再演下一段,不連演同一段
 */
interface Skit {
  /** 抽中的權重 */
  w: number
  beats: [XmasActor, Sym][]
}
const SKITS: Skit[] = [
  { w: 3, beats: [['shiba', 'heart'], ['poodle', 'blush'], ['persian', 'storm']] }, // 曬恩愛 → 去死去死團
  { w: 2, beats: [['bear', 'hoho'], ['deer', 'note'], ['orange', 'shock']] }, // 聖誕老人來了
  { w: 1.5, beats: [['british', 'gift'], ['orange', 'smile']] }, // 逛街
  { w: 1.5, beats: [['sparrow', 'note'], ['owl', 'zzz']] }, // 樹上
]
/** 同一段裡,下一個角色接話的間隔 */
const BEAT_GAP = 1500
/** 兩段之間隨機等多久 */
const SKIT_GAP: [min: number, max: number] = [3000, 7000]

function pickSkit(last: number): number {
  const pool = SKITS.map((s, i) => (i === last ? 0 : s.w))
  let r = Math.random() * pool.reduce((a, b) => a + b, 0)
  for (let i = 0; i < pool.length; i++) {
    r -= pool[i]
    if (r < 0) return i
  }
  return 0
}

type Bubbles = Partial<Record<XmasActor, { sym: Sym; n: number }>>

export default function XmasFx({ theme, bubbles }: { theme: XmasTheme; bubbles: boolean }) {
  const c = useSyncExternalStore(subscribeCanvas, getCanvas)
  const [bub, setBub] = useState<Bubbles>({})

  useEffect(() => {
    if (!bubbles) return
    let n = 0
    let t = 0
    let last = -1
    const play = (skit: number, beat: number) => {
      const [actor, sym] = SKITS[skit].beats[beat]
      setBub((b) => ({ ...b, [actor]: { sym, n: ++n } }))
      if (beat + 1 < SKITS[skit].beats.length) t = window.setTimeout(() => play(skit, beat + 1), BEAT_GAP)
      else queue(BEAT_GAP + SKIT_GAP[0] + Math.random() * (SKIT_GAP[1] - SKIT_GAP[0]))
    }
    const queue = (delay: number) => {
      t = window.setTimeout(() => {
        last = pickSkit(last)
        play(last, 0)
      }, delay)
    }
    queue(1500)
    return () => window.clearTimeout(t)
  }, [bubbles])

  const r = artRect(c.w, c.h, theme)
  const art = r.art
  const a = art.anchors
  const { at } = placer(art.w, art.h)

  return (
    <div className="sfx xfx" style={{ left: r.x, top: r.y, width: r.w, height: r.h, ['--ah' as string]: `${r.h}px` }} aria-hidden>
      {a.lamps.map((p, i) => (
        <span key={`l${i}`} className="xfx-lamp" style={{ ...at(p), animationDelay: `${-i * 1.7}s` }} />
      ))}
      {a.bulbs.map((p, i) => (
        <span key={`b${i}`} className="xfx-bulb" style={{ ...at(p), animationDelay: `${BULB_DELAY[i % BULB_DELAY.length]}s` }} />
      ))}
      <span className="xfx-glow" style={at(a.glow)} />
      <span className="xfx-nose" style={at(a.nose)} />
      <LogoShine logo={a.logo} artW={art.w} artH={art.h} />
      {SNOW.map((s, i) => (
        <span
          key={`s${i}`}
          className={`xfx-snow${s.big ? ' is-big' : ''}`}
          style={{ left: `${s.x}%`, ['--dx' as string]: `${s.dx}`, animationDelay: `${s.d}s`, animationDuration: `${s.t}s` }}
        />
      ))}
      <DrawSpot deck={a.deck} deckBox={a.deckBox} artW={art.w} artH={art.h} cardH={r.h} />
      {bubbles &&
        (Object.keys(bub) as XmasActor[]).map((actor) => {
          const b = bub[actor]!
          return (
            <span key={`${actor}${b.n}`} className={`sfx-bub${b.sym === 'hoho' ? ' sfx-bub--wide' : ''}`} data-sym={`${actor}:${b.sym}:${b.n}`} style={at(a.actors[actor])}>
              <Symbol sym={b.sym} />
            </span>
          )
        })}
    </div>
  )
}

// 雪花:x = 起點橫向 %;dx = 落下途中左右晃多少(圖高的倍數);t = 落完一趟幾秒;big = 前景大片、慢、稍糊
const SNOW = table(46, 41, (r) => {
  const big = r() < 0.18
  return { x: r() * 100, dx: `${(r() - 0.5) * 0.12}`, d: -r() * 14, t: big ? 9 + r() * 4 : 11 + r() * 7, big }
})
const BULB_DELAY = table(19, 5, (r) => -r() * 3).map((v) => +v.toFixed(2))
