import { STICKERS } from '../game/stickers'
import { PAID_THEMES } from '../ui/theme/themes'
import type { ShopTab } from './appStore'

/**
 * 商城商品清單(紅點 / NEW 共用),2026-12-18。
 *  - 紅點 = 這一頁有你還沒看過的商品:每個頁籤一個「商品簽名」,跟 profile.seen.shopTabs[頁籤] 比,切到那頁才消。
 *  - NEW  = 新上架:商品寫 addedAt(上架日),之後 NEW_DAYS 天卡片掛斜角緞帶、頁籤掛 NEW;看過也不消,到期自己拿掉。
 *    想提早拿掉 / 延長 → 那個商品寫 newDays(0 = 不掛)。
 * 道具頁(好友名額)沒有上架日、也不算紅點(它一直都在;以後有新道具再加進 ITEM_KEYS)。
 */

export const NEW_DAYS = 14
export const SHOP_TABS: ShopTab[] = ['sticker', 'item', 'home']

interface Product {
  key: string
  tab: ShopTab
  addedAt?: string
  newDays?: number
}

const ITEM_KEYS: string[] = ['friendSlot']

export const SHOP_PRODUCTS: Product[] = [
  ...STICKERS.filter((s) => !s.free).map((s) => ({ key: s.id, tab: 'sticker' as const, addedAt: s.addedAt, newDays: s.newDays })),
  ...ITEM_KEYS.map((key) => ({ key, tab: 'item' as const })),
  ...PAID_THEMES.map((t) => ({ key: `theme:${t.id}`, tab: 'home' as const, addedAt: t.addedAt, newDays: t.newDays })),
]

/** 商品 id 清單 → 簽名。貼圖頁的寫法跟 12/18 以前的整個商城簽名(只有貼圖)一樣,舊玩家看過的貼圖不會重亮。 */
export function sigOf(keys: string[]): string {
  let h = 5381
  for (const ch of keys.join(',')) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0
  return `${keys.length}-${h.toString(36)}`
}

export const SHOP_TAB_SIGS: Record<ShopTab, string> = {
  sticker: sigOf(SHOP_PRODUCTS.filter((p) => p.tab === 'sticker').map((p) => p.key)),
  item: sigOf(SHOP_PRODUCTS.filter((p) => p.tab === 'item').map((p) => p.key)),
  home: sigOf(SHOP_PRODUCTS.filter((p) => p.tab === 'home').map((p) => p.key)),
}

if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __shopSigs: () => typeof SHOP_TAB_SIGS }).__shopSigs = () => SHOP_TAB_SIGS

/** YYYY-MM-DD 加 n 天 */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(y, m - 1, d + n)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`
}

/** 上架日起算 days 天內(含上架當天,第 days 天起就不是)算新品;上架日還沒到也不算 */
export function isNewProduct(addedAt: string | undefined, today: string, days = NEW_DAYS): boolean {
  if (!addedAt || days <= 0) return false
  return today >= addedAt && today < addDays(addedAt, days)
}

/** 這個頁籤裡有沒有新品(頁籤掛 NEW) */
export function tabHasNew(tab: ShopTab, today: string): boolean {
  return SHOP_PRODUCTS.some((p) => p.tab === tab && isNewProduct(p.addedAt, today, p.newDays ?? NEW_DAYS))
}

/**
 * 某個頁籤看過的簽名。還沒有 shopTabs 紀錄的舊帳號:貼圖頁沿用舊的 seen.shop(以前只有貼圖)、
 * 道具頁當看過(以前就有,不算新東西)、主畫面頁沒看過。
 */
export function seenTabSig(seen: { shop: string; shopTabs?: Partial<Record<ShopTab, string>> }, tab: ShopTab): string {
  const v = seen.shopTabs?.[tab]
  if (v) return v
  if (tab === 'sticker') return seen.shop
  if (tab === 'item') return SHOP_TAB_SIGS.item
  return ''
}

/** 看過某頁 → 要寫進 seen 的東西(貼圖頁順便寫舊的 shop,舊版 app 的紅點也跟著消) */
export function seenTabPatch(tab: ShopTab): Record<string, unknown> {
  const sig = SHOP_TAB_SIGS[tab]
  return tab === 'sticker' ? { [`shopTabs/${tab}`]: sig, shop: sig } : { [`shopTabs/${tab}`]: sig }
}
