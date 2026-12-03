import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ACHIEVEMENTS, ACH_BADGE } from './achievements'
import { CATALOG_END, CATALOG_START, replaceCatalog } from './achCatalog'

/**
 * 成就總表 docs/ACHIEVEMENTS.md 跟程式(= 畫面上的字)要一致。
 * 重新產生:`npm run ach:doc`(只改兩個標記中間的自動區塊,其他手寫段落不動)。
 */
const DOC = resolve(__dirname, '../../docs/ACHIEVEMENTS.md')

describe('成就總表跟程式同步', () => {
  it('docs/ACHIEVEMENTS.md 的自動區塊 = 程式產生的內容', () => {
    const doc = readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n')
    expect(doc.includes(CATALOG_START) && doc.includes(CATALOG_END)).toBe(true)
    const fresh = replaceCatalog(doc)!
    if (process.env.ACH_DOC_WRITE === '1') {
      writeFileSync(DOC, fresh, 'utf8')
      return
    }
    // 失敗 = 文件跟程式對不上:改完程式要跑 `npm run ach:doc`;或文件改了但程式還沒改
    expect(doc).toBe(fresh)
  })

  it('每個成就都有徽章說明、id / 名稱不重複', () => {
    for (const a of ACHIEVEMENTS) expect(ACH_BADGE[a.id], a.id).toBeTruthy()
    expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(ACHIEVEMENTS.length)
    expect(new Set(ACHIEVEMENTS.map((a) => a.name)).size).toBe(ACHIEVEMENTS.length)
    expect(Object.keys(ACH_BADGE).every((id) => ACHIEVEMENTS.some((a) => a.id === id))).toBe(true)
  })
})
