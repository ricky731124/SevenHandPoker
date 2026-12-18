import './NewBadge.css'

/**
 * 新品標記(state/shopCatalog.ts 決定誰算新品)。跟紅點分開:紅點 = 你還沒看過;NEW = 上架 14 天內,看過也還在。
 *   NewRibbon 商品卡右上角的斜角緞帶(紅底金邊,每幾秒一道光掃過)。卡片要 position:relative + overflow:hidden。
 *   TabNew    頁籤左上角的小金牌(紅點在右上,兩個錯開)。
 */
export function NewRibbon({ small }: { small?: boolean }) {
  return (
    <span className={`newrib${small ? ' newrib--sm' : ''}`} aria-label="新品">
      <span className="newrib__band">NEW</span>
    </span>
  )
}

export function TabNew() {
  return (
    <span className="tabnew" aria-label="有新品">
      NEW
    </span>
  )
}
