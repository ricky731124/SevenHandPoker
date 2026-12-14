import { describe, it, expect } from 'vitest'
import {
  FRIEND_CAP_DEFAULT,
  FRIEND_CODE_ALPHABET,
  FRIEND_REQ_TTL_MS,
  INVITE_TTL_MS,
  genFriendCode,
  normalizeFriendCode,
  checkSend,
  checkAccept,
  isReqAlive,
  reqDaysLeft,
  relationOf,
  friendRowState,
  sortFriendRows,
  agoText,
  isInviteLive,
  inviteMsLeft,
  fmtCountdown,
  respondTx,
  expireTx,
  recentFoesToPrune,
  sortRecentFoes,
  inviteNeedsWarn,
  onlineNoticeDue,
  friendArrivals,
  type Invite,
} from './friendLogic'
import { pushReachable, kindOn, inDnd } from './notifyKinds'

const DAY = 24 * 60 * 60 * 1000

describe('好友代碼(A5)', () => {
  it('5 碼、只用 32 個不會看錯的字', () => {
    expect(FRIEND_CODE_ALPHABET).toHaveLength(32)
    for (const bad of ['0', 'O', '1', 'I']) expect(FRIEND_CODE_ALPHABET).not.toContain(bad)
    for (let i = 0; i < 500; i++) {
      const c = genFriendCode()
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{5}$/)
    }
  })
  it('亂數邊界(0 與接近 1)不會出界', () => {
    expect(genFriendCode(() => 0)).toBe('AAAAA')
    expect(genFriendCode(() => 0.9999999)).toBe('99999')
  })
  it('輸入不分大小寫、可帶空白和 -', () => {
    expect(normalizeFriendCode('k7q9m')).toBe('K7Q9M')
    expect(normalizeFriendCode(' K7-Q9 M ')).toBe('K7Q9M')
  })
  it('長度不對或含 0/O/1/I → null', () => {
    expect(normalizeFriendCode('K7Q9')).toBeNull()
    expect(normalizeFriendCode('K7Q9MM')).toBeNull()
    expect(normalizeFriendCode('K7Q9O')).toBeNull()
    expect(normalizeFriendCode('K7Q91')).toBeNull()
    expect(normalizeFriendCode('')).toBeNull()
  })
})

describe('名額(N1、Q2)', () => {
  it('預設上限 5', () => {
    expect(FRIEND_CAP_DEFAULT).toBe(5)
    expect(checkSend({ n: 4 })).toBe('ok')
    expect(checkSend({ n: 5 })).toBe('self-full')
    expect(checkSend(null)).toBe('ok')
  })
  it('擴充後的 cap 生效', () => {
    expect(checkSend({ n: 5, cap: 8 })).toBe('ok')
    expect(checkSend({ n: 8, cap: 8 })).toBe('self-full')
  })
  it('同意時:自己滿 → self-full;對方滿 → peer-full;自己滿優先', () => {
    expect(checkAccept({ n: 2 }, { n: 3 })).toBe('ok')
    expect(checkAccept({ n: 5 }, { n: 0 })).toBe('self-full')
    expect(checkAccept({ n: 0 }, { n: 5 })).toBe('peer-full')
    expect(checkAccept({ n: 5 }, { n: 5 })).toBe('self-full')
  })
  it('使用者舉例:0 好友送 20 個,5 人同意後第 6 個人按同意 → 對方好友已滿', () => {
    const sender = { n: 0 }
    for (let i = 0; i < 5; i++) {
      expect(checkAccept({ n: 0 }, sender)).toBe('ok')
      sender.n++
    }
    expect(checkAccept({ n: 0 }, sender)).toBe('peer-full')
  })
})

describe('申請過期(3 天)', () => {
  it('3 天內有效、滿 3 天消失', () => {
    const now = 1_000_000_000_000
    expect(isReqAlive(now - FRIEND_REQ_TTL_MS + 1, now)).toBe(true)
    expect(isReqAlive(now - FRIEND_REQ_TTL_MS, now)).toBe(false)
    expect(isReqAlive(undefined, now)).toBe(false)
  })
  it('剩幾天:剛送 3 天、最後一小時 1 天', () => {
    const now = 1_000_000_000_000
    expect(reqDaysLeft(now, now)).toBe(3)
    expect(reqDaysLeft(now - 2.5 * DAY, now)).toBe(1)
    expect(reqDaysLeft(now - FRIEND_REQ_TTL_MS + 3600_000, now)).toBe(1)
  })
})

describe('資訊卡關係(§2.3)', () => {
  const base = { isSelf: false, isGuest: false, isFriend: false, sentAlive: false, incomingAlive: false, myMeta: { n: 0 } }
  it('優先順序:自己 > 訪客 > 好友 > 他送我 > 我送他 > 我滿了 > 加好友', () => {
    expect(relationOf({ ...base, isSelf: true, isGuest: true })).toBe('self')
    expect(relationOf({ ...base, isGuest: true, isFriend: true })).toBe('guest')
    expect(relationOf({ ...base, isFriend: true, incomingAlive: true })).toBe('friend')
    expect(relationOf({ ...base, incomingAlive: true, sentAlive: true, myMeta: { n: 5 } })).toBe('incoming')
    expect(relationOf({ ...base, sentAlive: true, myMeta: { n: 5 } })).toBe('sent')
    expect(relationOf({ ...base, myMeta: { n: 5 } })).toBe('self-full')
    expect(relationOf(base)).toBe('add')
  })
})

describe('好友列表狀態(§2.2、E4、E9)', () => {
  const on = { inLive: false, online: true, busy: false, away: false }
  it('能觀戰的對局:對戰中 + 觀戰,不給邀請', () => {
    expect(friendRowState({ ...on, inLive: true })).toMatchObject({ status: 'playing', canWatch: true, showInvite: false, canInvite: false })
  })
  it('不能觀戰的對局(主線、練習):也是對戰中,沒有觀戰鈕、邀請灰(E9)', () => {
    expect(friendRowState({ ...on, busy: true })).toMatchObject({ status: 'playing', canWatch: false, showInvite: true, canInvite: false })
  })
  it('在線 / 暫離 / 離線都能邀', () => {
    expect(friendRowState(on)).toMatchObject({ status: 'online', canInvite: true })
    expect(friendRowState({ ...on, away: true })).toMatchObject({ status: 'away', canInvite: true })
    expect(friendRowState({ ...on, online: false })).toMatchObject({ status: 'offline', canInvite: true })
  })
  it('離線殘留的 busy / away 不算數', () => {
    expect(friendRowState({ ...on, online: false, busy: true }).status).toBe('offline')
    expect(friendRowState({ ...on, online: false, away: true }).status).toBe('offline')
  })
  it('E5:不在畫面前又收不到手機通知才提醒', () => {
    expect(inviteNeedsWarn('online', false)).toBe(false) // 他看得到橫幅
    expect(inviteNeedsWarn('away', false)).toBe(true)
    expect(inviteNeedsWarn('offline', false)).toBe(true)
    expect(inviteNeedsWarn('away', true)).toBe(false)
    expect(inviteNeedsWarn('offline', true)).toBe(false)
  })
  it('排序:在線 → 對戰中 → 暫離 → 離線(新到舊)', () => {
    const rows = [
      { name: '離線舊', status: 'offline' as const, lastOnline: 100 },
      { name: '對戰', status: 'playing' as const, lastOnline: 0 },
      { name: '離線新', status: 'offline' as const, lastOnline: 900 },
      { name: '暫離', status: 'away' as const, lastOnline: 0 },
      { name: '在線', status: 'online' as const, lastOnline: 0 },
    ]
    expect(sortFriendRows(rows).map((r) => r.name)).toEqual(['在線', '對戰', '暫離', '離線新', '離線舊'])
  })
  it('多久前', () => {
    const now = 10 * DAY
    expect(agoText(now - 10_000, now)).toBe('剛剛')
    expect(agoText(now - 5 * 60_000, now)).toBe('5 分鐘前')
    expect(agoText(now - 3 * 3600_000, now)).toBe('3 小時前')
    expect(agoText(now - 2 * DAY, now)).toBe('2 天前')
    expect(agoText(0, now)).toBe('很久以前')
  })
})

describe('對戰邀請(D3:2 分鐘、先到先算)', () => {
  const t0 = 5_000_000
  const inv: Invite = { code: '123', roomType: 'normal', timeLimit: 50, ts: t0, status: 'pending', name: '小明', avatarId: 'cat' }
  it('2 分鐘倒數', () => {
    expect(INVITE_TTL_MS).toBe(120_000)
    expect(inviteMsLeft(inv, t0 + 15_000)).toBe(105_000)
    expect(fmtCountdown(105_000)).toBe('1:45')
    expect(fmtCountdown(120_000)).toBe('2:00')
    expect(fmtCountdown(-5)).toBe('0:00')
  })
  it('時間內可接受;歸零那一刻起不行', () => {
    expect(isInviteLive(inv, t0 + INVITE_TTL_MS - 1)).toBe(true)
    expect(isInviteLive(inv, t0 + INVITE_TTL_MS)).toBe(false)
    expect(isInviteLive({ ...inv, status: 'declined' }, t0)).toBe(false)
    expect(isInviteLive(null, t0)).toBe(false)
  })
  it('接受交易:pending 且沒過期才改得動', () => {
    expect(respondTx(inv, 'accepted', t0 + 1000)?.status).toBe('accepted')
    expect(respondTx(inv, 'declined', t0 + 1000)?.status).toBe('declined')
    expect(respondTx(inv, 'accepted', t0 + INVITE_TTL_MS)).toBeNull()
    expect(respondTx({ ...inv, status: 'expired' }, 'accepted', t0)).toBeNull()
    expect(respondTx(null, 'accepted', t0)).toBeNull()
  })
  it('過期交易:時間到且還在 pending 才標 expired', () => {
    expect(expireTx(inv, t0 + 1000)).toBeNull()
    expect(expireTx(inv, t0 + INVITE_TTL_MS)?.status).toBe('expired')
    expect(expireTx({ ...inv, status: 'accepted' }, t0 + INVITE_TTL_MS)).toBeNull()
  })
  it('搶拍:同一筆邀請,先套用的交易贏,後到的拿到 null', () => {
    const at = t0 + INVITE_TTL_MS - 1 // B 在最後 1 毫秒按接受
    const afterAccept = respondTx(inv, 'accepted', at)!
    expect(afterAccept.status).toBe('accepted')
    expect(expireTx(afterAccept, t0 + INVITE_TTL_MS)).toBeNull() // A 的歸零交易改不動 → A 看到對方已接受
    const afterExpire = expireTx(inv, t0 + INVITE_TTL_MS)!
    expect(respondTx(afterExpire, 'accepted', at)).toBeNull() // 反過來也一樣
  })
})

describe('最近對手(Q4)', () => {
  it('超過 10 人刪最舊的', () => {
    const foes: Record<string, { name: string; avatarId: string; ts: number }> = {}
    for (let i = 0; i < 13; i++) foes[`u${i}`] = { name: `p${i}`, avatarId: 'cat', ts: i }
    expect(recentFoesToPrune(foes).sort()).toEqual(['u0', 'u1', 'u2'])
    expect(recentFoesToPrune({ a: { name: 'a', avatarId: 'cat', ts: 1 } })).toEqual([])
  })
  it('新到舊', () => {
    const list = sortRecentFoes({ a: { name: 'a', avatarId: 'x', ts: 1 }, b: { name: 'b', avatarId: 'x', ts: 3 } })
    expect(list.map((f) => f.id)).toEqual(['b', 'a'])
  })
})

describe('通知種類表(A2、E1~E3)', () => {
  it('沒設定過:好友上線、好友邀戰都預設開', () => {
    expect(kindOn(null, 'online')).toBe(true)
    expect(kindOn(null, 'invite')).toBe(true)
  })
  it('沒有任何裝置開推播 → 收不到', () => {
    expect(pushReachable(null, 0, 'invite')).toBe(false)
  })
  it('有裝置開推播、種類沒關 → 收得到', () => {
    expect(pushReachable(null, 1, 'invite')).toBe(true)
    expect(pushReachable({ kinds: { online: false } }, 2, 'invite')).toBe(true)
  })
  it('關掉某種類只影響那一種', () => {
    const p = { kinds: { invite: false } }
    expect(pushReachable(p, 1, 'invite')).toBe(false)
    expect(pushReachable(p, 1, 'online')).toBe(true)
  })
})

describe('勿擾時段(§8.2)', () => {
  // 台灣時間(UTC+8)某天的 hh:mm → ms
  const tw = (h: number, m = 0) => Date.UTC(2026, 11, 9, h - 8, m)
  const night = { on: true, from: '23:00', to: '08:00', tz: 480 }
  it('沒開 = 不擋', () => {
    expect(inDnd({ ...night, on: false }, tw(2))).toBe(false)
    expect(inDnd(undefined, tw(2))).toBe(false)
  })
  it('跨午夜:23:00~08:00', () => {
    expect(inDnd(night, tw(22, 59))).toBe(false)
    expect(inDnd(night, tw(23, 0))).toBe(true)
    expect(inDnd(night, tw(3))).toBe(true)
    expect(inDnd(night, tw(7, 59))).toBe(true)
    expect(inDnd(night, tw(8, 0))).toBe(false)
    expect(inDnd(night, tw(12))).toBe(false)
  })
  it('同一天:13:00~14:00', () => {
    const noon = { on: true, from: '13:00', to: '14:00', tz: 480 }
    expect(inDnd(noon, tw(12, 59))).toBe(false)
    expect(inDnd(noon, tw(13, 30))).toBe(true)
    expect(inDnd(noon, tw(14))).toBe(false)
  })
  it('開始 = 結束 → 整天', () => {
    expect(inDnd({ on: true, from: '09:00', to: '09:00', tz: 480 }, tw(17))).toBe(true)
  })
  it('時區用玩家存的(日本 UTC+9)', () => {
    const jp = { on: true, from: '23:00', to: '08:00', tz: 540 }
    expect(inDnd(jp, tw(22, 30))).toBe(true) // 台灣 22:30 = 日本 23:30
  })
  it('勿擾中 → 收不到', () => {
    expect(pushReachable({ dnd: night }, 1, 'invite', tw(2))).toBe(false)
    expect(pushReachable({ dnd: night }, 1, 'invite', tw(12))).toBe(true)
  })
})

describe('好友上線推播(E7)', () => {
  const now = 100 * DAY
  const MIN = 60_000
  it('離線不到 30 分鐘再打開不算上線', () => {
    expect(onlineNoticeDue(now - 29 * MIN, null, now)).toBe(false)
    expect(onlineNoticeDue(now - 30 * MIN, null, now)).toBe(true)
  })
  it('第一次(沒有上線紀錄)算', () => {
    expect(onlineNoticeDue(null, null, now)).toBe(true)
  })
  it('3 小時內送過就不再送', () => {
    expect(onlineNoticeDue(now - DAY, now - 179 * MIN, now)).toBe(false)
    expect(onlineNoticeDue(now - DAY, now - 180 * MIN, now)).toBe(true)
  })
})

describe('friendArrivals(遊戲內「X 上線了」)', () => {
  const MIN = 60 * 1000
  const now = 10 * 60 * MIN
  const empty = { prev: {}, offlineSince: {} }
  it('第一次看到的狀態只當基準,本來在線的不算剛上線', () => {
    const r = friendArrivals(empty, [{ uid: 'a', status: 'online', lastOnline: now - 120 * MIN }], now)
    expect(r.arrived).toEqual([])
  })
  it('離線 ≥ 30 分鐘後上線 → 算', () => {
    const a = friendArrivals(empty, [{ uid: 'a', status: 'offline', lastOnline: now - 40 * MIN }], now)
    const b = friendArrivals(a.next, [{ uid: 'a', status: 'online', lastOnline: now }], now + MIN)
    expect(b.arrived.map((x) => x.uid)).toEqual(['a'])
  })
  it('離線不到 30 分鐘就回來 → 不算;暫離 / 對戰中也算上線', () => {
    const a = friendArrivals(empty, [{ uid: 'a', status: 'offline', lastOnline: now - 10 * MIN }, { uid: 'b', status: 'offline', lastOnline: now - 60 * MIN }], now)
    const b = friendArrivals(a.next, [{ uid: 'a', status: 'online', lastOnline: now }, { uid: 'b', status: 'away', lastOnline: now }], now)
    expect(b.arrived.map((x) => x.uid)).toEqual(['b'])
  })
  it('看著他下線 → 從那一刻起算 30 分鐘', () => {
    const a = friendArrivals(empty, [{ uid: 'a', status: 'online', lastOnline: 0 }], now)
    const b = friendArrivals(a.next, [{ uid: 'a', status: 'offline', lastOnline: now }], now)
    const c = friendArrivals(b.next, [{ uid: 'a', status: 'online', lastOnline: now }], now + 20 * MIN)
    expect(c.arrived).toEqual([])
    const d = friendArrivals(b.next, [{ uid: 'a', status: 'playing', lastOnline: now }], now + 31 * MIN)
    expect(d.arrived.map((x) => x.uid)).toEqual(['a'])
  })
})
