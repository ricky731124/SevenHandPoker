/**
 * 主題:開場頁和大廳共用的背景圖 + 特效(docs/MOBILE-LANDSCAPE-SPEC.md 改動 B)。
 * 預設主題 = 咖啡廳(免費);其他主題在商城「主畫面」用鑽石買(永久),個人化設定 → 設定 → 主畫面 切換。
 * 現在用哪個主題由 state/themeStore.ts 決定(帳號裡的 equipped.theme + 裝置快取)。
 * 加新主題:Gemini 原圖丟 _art_src/{id}/ → node scripts/theme-art.mjs 產 webp + Logo 遮罩 → 在 THEMES 加一筆、量特效座標。
 */

/** 圖上的一個點(原圖的像素座標)。特效以圖為準定位,畫面拉寬、縮放都不會跑掉。 */
export type ArtPoint = readonly [x: number, y: number]
export type ArtBox = readonly [x: number, y: number, w: number, h: number]

/** 咖啡廳特效要用的位置:貓、麻雀頭上冒符號的地方;蓋著的牌堆(可以點來抽牌);Logo 火焰中心;吊燈燈泡 */
export interface CafeAnchors {
  cat: ArtPoint
  bird: ArtPoint
  deck: ArtPoint
  /** 牌堆本體的框(x, y, 寬, 高):外圍發亮 + 點了抽牌的範圍 */
  deckBox: ArtBox
  fire: ArtPoint
  lamps: readonly ArtPoint[]
  /** Logo 掃光:Logo 所在的框(原圖座標 x, y, 寬, 高)+ 跟框一樣大的遮罩圖(public/ 底下;白光只掃過字和籌碼) */
  logo: { box: ArtBox; mask: string }
}

/** 聖誕街頭:冒符號的角色(頭上那一點)、可以抽的牌、鹿鼻子、彩燈、路燈、Logo */
export type XmasActor = 'orange' | 'british' | 'owl' | 'sparrow' | 'shiba' | 'poodle' | 'persian' | 'bear' | 'deer'
export interface XmasAnchors {
  actors: Record<XmasActor, ArtPoint>
  /** 橘貓手上的牌:光粒子從這裡往上飄 */
  deck: ArtPoint
  deckBox: ArtBox
  nose: ArtPoint
  /** 彩燈燈泡(一閃一閃) */
  bulbs: readonly ArtPoint[]
  /** 路燈燈罩(暖光慢慢呼吸) */
  lamps: readonly ArtPoint[]
  /** Logo 後面扇形撲克牌的金光 */
  glow: ArtPoint
  logo: { box: ArtBox; mask: string }
}

export interface Art<A> {
  /** public/ 底下的檔名(標題已經畫在圖上) */
  src: string
  /** 原始寬高 */
  w: number
  h: number
  /** object-position 的垂直位置(0~1) */
  posY: number
  anchors: A
}

interface ThemeBase<F extends string, A> {
  id: string
  /** 商城 / 設定裡顯示的名稱 */
  name: string
  /** 鑽石價格;0 = 免費(預設) */
  price: number
  /** 一般畫面用的圖(手機全螢幕、電腦) */
  art: Art<A>
  /** 畫面寬於 WIDE_ASPECT 時(只有手機網頁版會)改用的寬版圖;沒有就用 art 置中 + 兩側模糊補 */
  wide?: Art<A>
  /** 開場頁 + 大廳的特效(ui/components/HeroFx.tsx) */
  fx: F
  /** 主題音樂:取代主畫面那首(audio/musicLoops.ts 的曲名);對決、主線不換。沒有就用原本的 lobby。
   *  玩家可在設定的主畫面彈窗關掉(settings.themeMusic)。 */
  music?: string
  /** 商城上架日(YYYY-MM-DD):之後 14 天卡片掛 NEW 緞帶(state/shopCatalog.ts);newDays 改天數,0 = 不掛 */
  addedAt?: string
  newDays?: number
}
export type CafeTheme = ThemeBase<'cafe', CafeAnchors>
export type XmasTheme = ThemeBase<'xmas', XmasAnchors>
export type Theme = CafeTheme | XmasTheme

/** 比這個寬(只有手機網頁版橫拿會)就換寬版圖 */
export const WIDE_ASPECT = 2.25

export const DEFAULT_THEME = 'default'

export const THEMES: Record<string, Theme> = {
  default: {
    id: 'default',
    name: '貓咪Club',
    price: 0,
    art: {
      src: 'title.webp',
      w: 1315,
      h: 628,
      posY: 0.42,
      anchors: {
        cat: [250, 200],
        bird: [1045, 205],
        deck: [280, 462],
        deckBox: [234, 440, 88, 64],
        fire: [665, 48],
        lamps: [[1040, 100]],
        logo: { box: [390, 70, 555, 222], mask: 'fx/logo-mask.webp' },
      },
    },
    // 用 Gemini 往兩側延伸的版本(art/lobby/title-wide2.png 放大到 Logo 跟原圖一樣大)。
    // 中間是重畫的,貓、麻雀、牌桌的位置跟原圖不完全一樣 → 特效位置另外一套。
    wide: {
      src: 'title-wide.webp',
      w: 1760,
      h: 628,
      posY: 0.5,
      anchors: {
        cat: [530, 268],
        bird: [1228, 262],
        deck: [555, 535],
        deckBox: [514, 510, 81, 62],
        fire: [890, 45],
        lamps: [[218, 108], [1238, 152], [1745, 100]],
        logo: { box: [612, 78, 558, 220], mask: 'fx/logo-mask-wide.webp' },
      },
    },
    fx: 'cafe',
  },
  // 2026-12 聖誕街頭(_art_src/xmas/,scripts/theme-art.mjs)。寬版是 Gemini 往兩側補的,中間重畫過 → 座標另一套。
  xmas: {
    id: 'xmas',
    name: '聖誕街頭',
    price: 250,
    music: 'lobby-xmas',
    addedAt: '2026-12-18', // 上架日 = 正式上版日(商城 NEW / 聊天宣傳 14 天從這天算)

    art: {
      src: 'themes/xmas.webp',
      w: 1493,
      h: 640,
      posY: 0.5,
      anchors: {
        actors: {
          orange: [335, 400],
          british: [508, 398],
          owl: [655, 398],
          sparrow: [805, 290],
          shiba: [990, 440],
          poodle: [1074, 452],
          persian: [1222, 446],
          bear: [1228, 62],
          deer: [1030, 58],
        },
        deck: [356, 520],
        deckBox: [337, 505, 38, 46],
        nose: [1061, 114],
        bulbs: [[27, 112], [80, 100], [112, 125], [165, 133], [228, 160], [258, 175], [285, 183], [25, 240], [48, 252], [1291, 283], [1324, 283], [1356, 290], [1386, 290], [1436, 275], [1461, 265]],
        lamps: [[495, 335], [590, 365], [1276, 405], [1406, 385]],
        glow: [745, 75],
        logo: { box: [470, 30, 560, 250], mask: 'fx/logo-mask-xmas.webp' },
      },
    },
    wide: {
      src: 'themes/xmas-wide.webp',
      w: 1696,
      h: 605,
      posY: 0.5,
      anchors: {
        actors: {
          orange: [452, 382],
          british: [640, 380],
          owl: [748, 384],
          sparrow: [898, 272],
          shiba: [1068, 410],
          poodle: [1152, 428],
          persian: [1297, 424],
          bear: [1300, 58],
          deer: [1110, 58],
        },
        deck: [501, 492],
        deckBox: [483, 478, 38, 40],
        nose: [1145, 107],
        bulbs: [[32, 22], [68, 38], [100, 50], [130, 65], [165, 78], [195, 88], [245, 118], [298, 128], [330, 145], [385, 170], [435, 188], [1478, 75], [1560, 60], [1618, 40], [1416, 262], [1476, 272], [1538, 240], [1598, 228], [1663, 218]],
        lamps: [[88, 200], [610, 318], [953, 367], [1348, 377], [1473, 372]],
        glow: [835, 75],
        logo: { box: [582, 30, 530, 240], mask: 'fx/logo-mask-xmas-wide.webp' },
      },
    },
    fx: 'xmas',
  },
}

/** 商城賣的主題(有價格的),照上架順序 */
export const PAID_THEMES: Theme[] = Object.values(THEMES).filter((t) => t.price > 0)

export function getTheme(id: string | null | undefined): Theme {
  return (id && THEMES[id]) || THEMES[DEFAULT_THEME]
}

export type HeroMode = 'normal' | 'wide' | 'boxed'

/** 這個畫面大小要用哪張圖、怎麼放:normal = 一般;wide = 寬版圖;boxed = 沒有寬版圖,原圖置中 + 兩側模糊。 */
export function heroMode(w: number, h: number, t: Theme): HeroMode {
  if (w / h < WIDE_ASPECT) return 'normal'
  return t.wide ? 'wide' : 'boxed'
}

export const artUrl = (a: { src: string }): string => `${import.meta.env.BASE_URL}${a.src}`

/**
 * 背景圖實際畫在哪裡(畫布座標) + 用的是哪張圖。規則要跟 HeroArt.css 一致:
 * object-fit: cover;boxed 時圖框只有 WIDE_ASPECT 倍高、置中。
 */
export function artRect<T extends Theme>(w: number, h: number, t: T): { art: NonNullable<T['wide']> | T['art']; x: number; y: number; w: number; h: number } {
  const mode = heroMode(w, h, t)
  const art = (mode === 'wide' && t.wide ? t.wide : t.art) as T['art']
  const boxW = mode === 'boxed' ? WIDE_ASPECT * h : w
  const boxX = (w - boxW) / 2
  const s = Math.max(boxW / art.w, h / art.h)
  const dw = art.w * s
  const dh = art.h * s
  return { art, x: boxX + (boxW - dw) / 2, y: (h - dh) * art.posY, w: dw, h: dh }
}
