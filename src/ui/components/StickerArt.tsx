import { getSticker, stickerSrc } from '../../game/stickers'

/**
 * 聊天 / 私訊 / 彈幕共用的貼圖畫法(FRIENDS-SPEC §8.6):免費的是 emoji,買的是圖。
 * size = 外框邊長(數字 = px,也可以給 CSS 長度,例如 'var(--x)');emoji 字級取外框的 62%,看起來跟圖差不多大。
 * inline:放在一行字裡(主畫面聊天縮合框)→ 圖跟字對齊、不撐高那一行。
 */
export function StickerArt({ id, size, inline }: { id: string; size: number | string; inline?: boolean }) {
  const def = getSticker(id)
  const len = typeof size === 'number' ? `${size}px` : size
  if (def?.emoji) return <span style={{ fontSize: inline ? len : `calc(${len} * 0.62)`, lineHeight: 1 }}>{def.emoji}</span>
  if (def) {
    return (
      <img
        src={stickerSrc(def.id)}
        alt={def.name}
        decoding="async"
        style={{ width: len, height: len, objectFit: 'contain', display: inline ? 'inline-block' : 'block', verticalAlign: inline ? 'middle' : undefined }}
      />
    )
  }
  return <span style={{ fontSize: `calc(${len} * 0.4)`, lineHeight: 1 }}>🂠</span>
}
