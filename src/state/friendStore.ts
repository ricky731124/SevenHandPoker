import { create } from 'zustand'
import { useMemo } from 'react'
import { onValue, ref } from 'firebase/database'
import { getDb } from '../net/firebase'
import {
  ensureFriendCode,
  subscribeFriends,
  subscribeIncoming,
  subscribeSent,
  watchSentRequest,
  subscribeMeta,
  subscribeRecentFoes,
  subscribeIncomingInvites,
  clearIncomingInvite,
  serverNow,
  type FriendsMap,
  type FriendReq,
  type SentEntry,
  type Me,
} from '../net/friends'
import { subscribePresenceStates, type PresenceState } from '../net/presence'
import { subscribeLiveIndex } from '../net/liveIndex'
import {
  friendRowState,
  sortFriendRows,
  inviteMsLeft,
  INVITE_TTL_MS,
  type FriendMeta,
  type FriendRowState,
  type Invite,
  type RecentFoe,
} from '../game/friendLogic'
import { usePlatformStore } from './platformStore'
import { subscribeConv, subscribeDmRead } from '../net/dms'
import { dmPreview, dmUnread, freshIncoming, type DmMsg } from '../game/dmLogic'
import { getSticker } from '../game/stickers'

/**
 * 好友系統的畫面狀態(docs/FRIENDS-SPEC.md §2)。登入(非訪客)後自動訂閱:
 * 好友清單、收到 / 送出的申請、名額、最近對手、收到的邀請,加上全站 presence 和 liveIndex
 * (在線人數 / 即時戰況本來就訂著,Firebase 共用同一條監聽,不多花流量)。
 * 好友的名字 / 頭像 / 最後上線讀公開名片 cards/{fid}(最多 5 人,各訂一條)。
 */

export interface FriendCardLite {
  name: string
  avatarId: string
  lastOnline: number
}

/** 好友列表的一列(畫面直接用) */
export interface FriendRow extends FriendRowState {
  uid: string
  name: string
  avatarId: string
  lastOnline: number
  /** 對戰中(可觀戰)時的 liveIndex code */
  liveCode: string | null
}

/** 跳出來的私訊小條 */
export interface DmFlash {
  id: string
  from: string
  name: string
  text: string
  /** 貼圖私訊:貼圖 id(彈幕區畫貼圖本體,§8.6) */
  s?: string
}

/** 發邀請的目標(好友列按「邀請對戰」→ 建房選單 → 等房畫面) */
export interface InviteTarget {
  uid: string
  name: string
  avatarId: string
}

interface FriendState {
  uid: string | null
  code: string | null
  friends: FriendsMap
  incoming: Record<string, FriendReq>
  sent: Record<string, SentEntry>
  meta: FriendMeta
  foes: Record<string, RecentFoe>
  presence: Record<string, PresenceState>
  /** uid → 正在進行的 liveIndex code(可觀戰的對局) */
  liveByUid: Record<string, string>
  cards: Record<string, FriendCardLite>
  /** 我收到的邀請(含已處理 / 過期,畫面自己過濾) */
  invites: Record<string, Invite>
  /** 好友畫面開著 + 停在哪個頁籤 */
  screenOpen: boolean
  screenTab: 'friends' | 'requests' | 'find'
  /** 要開的玩家資訊卡(?addfriend= 連結、找朋友搜尋結果) */
  infoTarget: { uid: string; name?: string; avatarId?: string } | null
  /** 建房選單要用「邀請 X 對戰」模式開(Menu 看到就開) */
  inviteTarget: InviteTarget | null
  /** 已建房、要在等房畫面送出 / 盯著的邀請 */
  outInvite: InviteTarget | null
  /** 好友清單 / 收到的邀請第一次讀回來了沒(判斷「真的沒有」vs「還沒載入」) */
  friendsLoaded: boolean
  invitesLoaded: boolean
  presenceLoaded: boolean
  /** 點手機邀戰通知 / ?invite= 進來:是誰邀的(FriendsLayer 看邀請還在不在) */
  pushInviteFrom: string | null
  /** 訪客點了好友功能 → 先跳「好友功能要先註冊」說明(FriendsLayer 畫) */
  guestAsk: boolean
  /** 自己好友滿了還想加 → 跳「好友已滿」視窗(有〔去購買〕,FRIENDS-SPEC §8.1) */
  fullAsk: boolean
  /** 從 ?addfriend= 連結打開的資訊卡:加好友鈕淺淺呼吸(按下或關卡就停) */
  linkCardUid: string | null
  /** 私訊(§8.4):每個好友一段對話(舊→新)、我讀到哪 */
  dms: Record<string, DmMsg[]>
  dmRead: Record<string, number>
  /** 畫面上正開著的對話(那段新訊息直接算已讀、不跳小條) */
  dmViewing: string | null
  /** 看著畫面時收到的私訊(黑底小條;只往後加,顯示端自己記看過哪些) */
  dmFlashes: DmFlash[]
  /** 對局畫面(彈幕區)正在接私訊小條的層數;> 0 時主畫面那條不跳 */
  dmGameLayers: number

  start: (uid: string) => void
  stop: () => void
  openScreen: (tab?: FriendState['screenTab']) => void
  closeScreen: () => void
  openInfo: (t: FriendState['infoTarget']) => void
  closeInfo: () => void
}

let _unsubs: (() => void)[] = []
let _cardUnsubs: Record<string, () => void> = {}

function syncCardSubs(ids: string[], set: (fn: (s: FriendState) => Partial<FriendState>) => void): void {
  const want = new Set(ids)
  for (const [id, un] of Object.entries(_cardUnsubs)) {
    if (!want.has(id)) {
      un()
      delete _cardUnsubs[id]
      set((s) => {
        const cards = { ...s.cards }
        delete cards[id]
        return { cards }
      })
    }
  }
  for (const id of ids) {
    if (_cardUnsubs[id]) continue
    _cardUnsubs[id] = onValue(
      ref(getDb(), `cards/${id}`),
      (snap) => {
        const v = (snap.val() ?? {}) as { displayName?: string; avatarId?: string; lastOnline?: number }
        set((s) => ({
          cards: { ...s.cards, [id]: { name: v.displayName || '玩家', avatarId: v.avatarId || 'cat', lastOnline: v.lastOnline ?? 0 } },
        }))
      },
      () => {},
    )
  }
}

/** 每個好友訂一段私訊對話;第一次載入當基準(離線時收到的不補跳小條)。 */
let _convUnsubs: Record<string, () => void> = {}
const _convSeen: Record<string, Set<string>> = {}
function syncConvSubs(
  uid: string | null,
  ids: string[],
  set: (fn: (s: FriendState) => Partial<FriendState>) => void,
  get: () => FriendState,
): void {
  const want = new Set(uid ? ids : [])
  for (const [id, un] of Object.entries(_convUnsubs)) {
    if (want.has(id)) continue
    un()
    delete _convUnsubs[id]
    delete _convSeen[id]
    set((s) => {
      const dms = { ...s.dms }
      delete dms[id]
      return { dms }
    })
  }
  if (!uid) return
  for (const id of want) {
    if (_convUnsubs[id]) continue
    _convUnsubs[id] = subscribeConv(uid, id, (msgs) => {
      if (get().uid !== uid) return
      const fresh = freshIncoming(_convSeen[id] ?? null, msgs, id)
      _convSeen[id] = new Set(msgs.map((m) => m.id))
      set((s) => ({ dms: { ...s.dms, [id]: msgs } }))
      // 看著畫面才跳(暫離 / 背景收到的只留紅點,不補跳);正開著這段對話就不用跳
      if (!fresh.length || get().dmViewing === id) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      const name = get().cards[id]?.name ?? '好友'
      const add: DmFlash[] = fresh.map((m) => ({ id: m.id, from: id, name, text: dmPreview(m, m.s ? getSticker(m.s)?.name : undefined), ...(m.s ? { s: m.s } : null) }))
      set((s) => ({ dmFlashes: [...s.dmFlashes, ...add].slice(-20) }))
    })
  }
}

/** 送出的申請被拒絕 → 自動清「已送出」(net/friends.ts watchSentRequest)。每筆真人申請盯一個。 */
let _sentWatch: Record<string, () => void> = {}
function syncSentWatch(uid: string | null, ids: string[]): void {
  const want = new Set(uid ? ids : [])
  for (const [id, un] of Object.entries(_sentWatch)) {
    if (!want.has(id)) {
      un()
      delete _sentWatch[id]
    }
  }
  if (!uid) return
  for (const id of want) if (!_sentWatch[id]) _sentWatch[id] = watchSentRequest(uid, id)
}

export const useFriendStore = create<FriendState>((set, get) => ({
  uid: null,
  code: null,
  friends: {},
  incoming: {},
  sent: {},
  meta: { n: 0 },
  foes: {},
  presence: {},
  liveByUid: {},
  cards: {},
  invites: {},
  screenOpen: false,
  screenTab: 'friends',
  infoTarget: null,
  inviteTarget: null,
  outInvite: null,
  friendsLoaded: false,
  invitesLoaded: false,
  presenceLoaded: false,
  pushInviteFrom: null,
  guestAsk: false,
  fullAsk: false,
  linkCardUid: null,
  dms: {},
  dmRead: {},
  dmViewing: null,
  dmFlashes: [],
  dmGameLayers: 0,

  start: (uid) => {
    if (get().uid === uid) return
    get().stop()
    set({ uid })
    void ensureFriendCode(uid)
      .then((code) => { if (get().uid === uid) set({ code }) })
      .catch(() => {})
    _unsubs = [
      subscribeFriends(uid, (friends) => {
        set({ friends, friendsLoaded: true })
        syncCardSubs(Object.keys(friends), set)
        syncConvSubs(uid, Object.keys(friends), set, get)
      }),
      subscribeDmRead(uid, (dmRead) => set({ dmRead })),
      subscribeIncoming(uid, (incoming) => set({ incoming })),
      subscribeSent(uid, (sent) => {
        set({ sent })
        syncSentWatch(uid, Object.entries(sent).filter(([, e]) => !e?.bot).map(([to]) => to))
      }),
      subscribeMeta(uid, (meta) => set({ meta })),
      subscribeRecentFoes(uid, (foes) => set({ foes })),
      subscribeIncomingInvites(uid, (invites) => {
        set({ invites, invitesLoaded: true })
        // 早就過期的邀請(發起人當機沒收掉)順手清;剛過期 / 剛拒絕的留著,發起人才看得到結果
        const now = serverNow()
        for (const [from, inv] of Object.entries(invites)) {
          if (!inv || typeof inv.ts !== 'number' || inviteMsLeft(inv, now) < -INVITE_TTL_MS) void clearIncomingInvite(uid, from).catch(() => {})
        }
      }),
      subscribePresenceStates((presence) => set({ presence, presenceLoaded: true })),
      subscribeLiveIndex((entries) => {
        const m: Record<string, string> = {}
        for (const e of entries) {
          if (e.status !== 'live') continue
          if (e.p1?.uid) m[e.p1.uid] = e.code
          if (e.p2?.uid) m[e.p2.uid] = e.code
        }
        set({ liveByUid: m })
      }, 999),
    ]
  },

  stop: () => {
    for (const u of _unsubs) u()
    _unsubs = []
    for (const u of Object.values(_cardUnsubs)) u()
    _cardUnsubs = {}
    syncSentWatch(null, [])
    syncConvSubs(null, [], set, get)
    set({
      dms: {}, dmRead: {}, dmViewing: null, dmFlashes: [],
      uid: null, code: null, friends: {}, incoming: {}, sent: {}, meta: { n: 0 }, foes: {}, presence: {}, liveByUid: {}, cards: {}, invites: {},
      friendsLoaded: false, invitesLoaded: false, presenceLoaded: false, linkCardUid: null,
      screenOpen: false, infoTarget: null, inviteTarget: null, outInvite: null,
    })
  },

  openScreen: (tab) => set((s) => ({ screenOpen: true, screenTab: tab ?? s.screenTab })),
  closeScreen: () => set({ screenOpen: false }),
  openInfo: (t) => set({ infoTarget: t }),
  closeInfo: () => set({ infoTarget: null }),
}))

/** 自己的身分(送申請 / 邀請時帶名字頭像) */
export function currentMe(): Me | null {
  const p = usePlatformStore.getState()
  if (!p.uid || p.isAnonymous) return null
  return { uid: p.uid, name: p.displayName || '玩家', avatarId: p.profile?.equipped.avatar ?? 'cat' }
}

/** 好友列表(已排序)。 */
export function selectFriendRows(s: FriendState): FriendRow[] {
  const rows = Object.keys(s.friends).map((id) => {
    const card = s.cards[id]
    const pres = s.presence[id]
    const liveCode = s.liveByUid[id] ?? null
    const st = friendRowState({ inLive: !!liveCode, online: !!pres?.online, busy: !!pres?.busy, away: !!pres?.away })
    return {
      ...st,
      uid: id,
      name: card?.name ?? '…',
      avatarId: card?.avatarId ?? 'cat',
      lastOnline: card?.lastOnline ?? 0,
      liveCode,
    }
  })
  return sortFriendRows(rows)
}

/** 每個好友的私訊未讀數 */
export function useDmUnreadMap(): Record<string, number> {
  const dms = useFriendStore((s) => s.dms)
  const dmRead = useFriendStore((s) => s.dmRead)
  const uid = useFriendStore((s) => s.uid)
  return useMemo(() => {
    const m: Record<string, number> = {}
    if (!uid) return m
    for (const [peer, msgs] of Object.entries(dms)) {
      const n = dmUnread(msgs, peer, dmRead[peer])
      if (n) m[peer] = n
    }
    return m
  }, [dms, dmRead, uid])
}

/** 私訊未讀總數(聊天鈕、好友卡紅點) */
export function useDmUnreadTotal(): number {
  const m = useDmUnreadMap()
  return Object.values(m).reduce((a, b) => a + b, 0)
}

/** 好友列表 hook(只在相關欄位變動時重算) */
export function useFriendRows(): FriendRow[] {
  const friends = useFriendStore((s) => s.friends)
  const cards = useFriendStore((s) => s.cards)
  const presence = useFriendStore((s) => s.presence)
  const liveByUid = useFriendStore((s) => s.liveByUid)
  return useMemo(
    () => selectFriendRows({ friends, cards, presence, liveByUid } as FriendState),
    [friends, cards, presence, liveByUid],
  )
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __friends: typeof useFriendStore }).__friends = useFriendStore
}
