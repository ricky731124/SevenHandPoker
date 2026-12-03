/**
 * 成就總表(docs/ACHIEVEMENTS.md)自動區塊的產生器。純函式,不碰檔案。
 * achCatalog.test.ts 會拿它跟 docs/ACHIEVEMENTS.md 兩個標記之間的內容比對 → 文件跟程式(= 畫面)
 * 對不上就測試失敗。改成就:先改文件給使用者看,再改程式,最後 `npm run ach:doc` 重新產生並確認一致。
 */
import { ACHIEVEMENTS, ACH_BADGE, ACH_CATEGORIES, HIDDEN_REWARD, PROFILE_METRICS, TIER_NAME_ZH, TIER_REWARD, type AchFamily } from './achievements'

export const CATALOG_START = '<!-- AUTO:成就總表 開始(下面由程式產生,改了會被測試抓到,請改程式後重新產生) -->'
export const CATALOG_END = '<!-- AUTO:成就總表 結束 -->'

const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ')
const SCOPE_ZH: Record<AchFamily['scope'], string> = { pvp: '真人', solo: '電腦', all: '都算' }
const KIND_ZH: Record<AchFamily['kind'], string> = { count: '計次', best: '單場最佳', streak: '連續', collect: '收集', state: '現況' }

/** 每階那句話:用一個不會出現的數字代入再換成 N(例:「逆轉獲勝 N 場」)。 */
function tierLine(a: AchFamily): string {
  const probe = 987654
  return a.desc(probe).replace(String(probe), 'N')
}

function rewards(a: AchFamily): string {
  if (a.hidden) return `+${HIDDEN_REWARD}`
  return a.thresholds.map((_, i) => TIER_REWARD[i + 1]).join(' / ')
}

function thresholds(a: AchFamily): string {
  if (a.thresholds.length === 1) return String(a.thresholds[0])
  return a.thresholds.join(' / ')
}

function row(a: AchFamily): string {
  const name = a.hidden ? `${a.name} 🔒` : a.name
  const short = a.hidden ? `${a.short}<br>（未解鎖：？？？・提示「${a.hidden.hint}」）` : a.short
  return [
    name,
    short,
    a.detail,
    thresholds(a),
    rewards(a),
    tierLine(a),
    `${SCOPE_ZH[a.scope]}・${KIND_ZH[a.kind]}`,
    PROFILE_METRICS.has(a.metric) ? '—（看帳號現況）' : a.limitedOk ? '算' : '不算',
    ACH_BADGE[a.id] ?? '（沒填）',
  ]
    .map(cell)
    .join(' | ')
}

/** 總表自動區塊(不含開始 / 結束標記)。 */
export function achCatalogMarkdown(): string {
  const tiers = ACHIEVEMENTS.reduce((n, a) => n + a.thresholds.length, 0)
  const diamonds = ACHIEVEMENTS.reduce(
    (n, a) => n + (a.hidden ? HIDDEN_REWARD : a.thresholds.reduce((m, _, i) => m + TIER_REWARD[i + 1], 0)),
    0,
  )
  const lines: string[] = []
  lines.push(`共 **${ACHIEVEMENTS.length}** 個成就、滿分 **${tiers}** 階（成就頁「已解鎖 X / ${tiers}」）、全部領完 **${diamonds} 💎**。`)
  lines.push('')
  lines.push(
    `階級獎勵：${[1, 2, 3, 4, 5].map((t) => `${TIER_NAME_ZH[t]} +${TIER_REWARD[t]}`).join('、')} 💎；隱藏成就只有 1 階 +${HIDDEN_REWARD} 💎。`,
  )
  for (const cat of ACH_CATEGORIES) {
    const fams = ACHIEVEMENTS.filter((a) => a.category === cat.id)
    if (!fams.length) continue
    lines.push('')
    lines.push(`## ${cat.label}（${fams.length} 個）`)
    lines.push('')
    lines.push('| 名稱 | 卡片描述 | 判定說明（詳情彈窗） | 門檻 | 💎 | 每階文字 | 對象・算法 | 限定房 | 徽章 |')
    lines.push('|---|---|---|---|---|---|---|---|---|')
    for (const a of fams) lines.push(`| ${row(a)} |`)
  }
  return lines.join('\n')
}

/** 把整份文件的自動區塊換成最新內容(找不到標記 → null)。 */
export function replaceCatalog(doc: string): string | null {
  const s = doc.indexOf(CATALOG_START)
  const e = doc.indexOf(CATALOG_END)
  if (s < 0 || e < s) return null
  return `${doc.slice(0, s + CATALOG_START.length)}\n\n${achCatalogMarkdown()}\n\n${doc.slice(e)}`
}
