import { describe, it, expect } from 'vitest'
import { DM_KEEP, dmConvId, dmPreview, dmUnread, freshIncoming, lastDmTs, visibleDms, type DmMsg } from './dmLogic'

const msg = (id: string, f: string, ts: number, extra: Partial<DmMsg> = {}): DmMsg => ({ id, f, ts, t: 'hi', ...extra })

describe('dmLogic', () => {
  it('對話 id 跟順序無關', () => {
    expect(dmConvId('bbb', 'aaa')).toBe('aaa_bbb')
    expect(dmConvId('aaa', 'bbb')).toBe('aaa_bbb')
  })

  it('只顯示最後 50 則', () => {
    const all = Array.from({ length: DM_KEEP + 5 }, (_, i) => msg(`m${i}`, 'a', i))
    const v = visibleDms(all)
    expect(v).toHaveLength(DM_KEEP)
    expect(v[0].id).toBe('m5')
    expect(visibleDms(all.slice(0, 3))).toHaveLength(3)
  })

  it('未讀只算對方傳的、比讀到的新的', () => {
    const msgs = [msg('1', 'peer', 10), msg('2', 'me', 20), msg('3', 'peer', 30), msg('4', 'peer', 40)]
    expect(dmUnread(msgs, 'peer', undefined)).toBe(3)
    expect(dmUnread(msgs, 'peer', 30)).toBe(1)
    expect(dmUnread(msgs, 'peer', 40)).toBe(0)
  })

  it('緩衝區(超過 50 則的舊訊息)不算未讀', () => {
    const all = Array.from({ length: DM_KEEP + 3 }, (_, i) => msg(`m${i}`, 'peer', i + 1))
    expect(dmUnread(all, 'peer', 0)).toBe(DM_KEEP)
  })

  it('第一次載入不算新訊息(離線收到的不補跳)', () => {
    const msgs = [msg('1', 'peer', 10)]
    expect(freshIncoming(null, msgs, 'peer')).toEqual([])
  })

  it('之後新來的、對方傳的才算', () => {
    const seen = new Set(['1'])
    const msgs = [msg('1', 'peer', 10), msg('2', 'me', 20), msg('3', 'peer', 30)]
    expect(freshIncoming(seen, msgs, 'peer').map((m) => m.id)).toEqual(['3'])
  })

  it('最後一則時間 / 預覽文字', () => {
    expect(lastDmTs([])).toBe(0)
    expect(lastDmTs([msg('1', 'a', 5), msg('2', 'a', 9)])).toBe(9)
    expect(dmPreview({ t: '今晚打一場?' })).toBe('今晚打一場?')
    expect(dmPreview({ s: 'smile' }, '笑臉')).toBe('[笑臉]')
    expect(dmPreview({ s: 'x' })).toBe('[貼圖]')
  })
})
