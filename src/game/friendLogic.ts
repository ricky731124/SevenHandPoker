/**
 * 好友系統的純邏輯(不碰 Firebase,方便單元測試)。規格:docs/FRIENDS-SPEC.md。
 * 資料讀寫在 src/net/friends.ts。
 */

// ---- 常數(§0 拍板值) -------------------------------------------------------------
/** 好友上限預設值(D2)。之後擴充道具會在 friendMeta.cap 寫更大的數字。 */
export const FRIEND_CAP_DEFAULT = 5
/** 商城「好友名額 +1」最多買到幾人(§8.1;資料庫規則也擋 5~25)。 */
export const FRIEND_CAP_MAX = 25
/** 「好友名額 +1」一個多少鑽(§8.1)。 */
export const FRIEND_SLOT_PRICE = 50
/** 加好友申請有效期(3 天,過期自動消失)。 */
export const FRIEND_REQ_TTL_MS = 3 * 24 * 60 * 60 * 1000
/** 對戰邀請有效期(D3:2 分鐘,雙方用伺服器時間同步倒數)。 */
export const INVITE_TTL_MS = 2 * 60 * 1000
/** 最近對手最多記幾人(Q4)。 */
export const RECENT_FOES_MAX = 10

// ---- 好友代碼(A5:5 碼英數、不分大小寫、去掉 0/O/1/I) ------------------------------
/** 32 個字:A~Z 去掉 I、O,加上 2~9。 */
export const FRIEND_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const FRIEND_CODE_LEN = 5

export function genFriendCode(rand: () => number = Math.random): string {
  let s = ''
  for (let i = 0; i < FRIEND_CODE_LEN; i++) {
    s += FRIEND_CODE_ALPHABET[Math.floor(rand() * FRIEND_CODE_ALPHABET.length) % FRIEND_CODE_ALPHABET.length]
  }
  return s
}

/** 玩家輸入的代碼 → 標準格式(大寫、去空白和 -);不合法回 null。 */
export function normalizeFriendCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, '')
  if (s.length !== FRIEND_CODE_LEN) return null
  for (const ch of s) if (!FRIEND_CODE_ALPHABET.includes(ch)) return null
  return s
}

// ---- 名額(N1、Q2) ---------------------------------------------------------------
export interface FriendMeta {
  /** 目前好友數 */
  n: number
  /** 上限;沒有就是預設 5 */
  cap?: number
}

export const capOf = (m: FriendMeta | null | undefined): number =>
  typeof m?.cap === 'number' && m.cap > 0 ? m.cap : FRIEND_CAP_DEFAULT
export const countOf = (m: FriendMeta | null | undefined): number =>
  typeof m?.n === 'number' && m.n > 0 ? m.n : 0
export const isFull = (m: FriendMeta | null | undefined): boolean => countOf(m) >= capOf(m)

/** 送出申請前檢查(Q2:自己滿了不能送;已送出的不佔名額,送出數量不限)。 */
export function checkSend(mine: FriendMeta | null): 'ok' | 'self-full' {
  return isFull(mine) ? 'self-full' : 'ok'
}

/** 按「同意」時檢查雙方名額(N1)。self-full = 申請保留;peer-full = 申請刪掉。 */
export function checkAccept(mine: FriendMeta | null, theirs: FriendMeta | null): 'ok' | 'self-full' | 'peer-full' {
  if (isFull(mine)) return 'self-full'
  if (isFull(theirs)) return 'peer-full'
  return 'ok'
}

// ---- 申請 ---------------------------------------------------------------------------
export const isReqAlive = (ts: number | null | undefined, now: number): boolean =>
  typeof ts === 'number' && now - ts < FRIEND_REQ_TTL_MS

/** 申請還剩幾天(顯示「剩 N 天」,不足 1 天算 1 天)。 */
export function reqDaysLeft(ts: number, now: number): number {
  const left = ts + FRIEND_REQ_TTL_MS - now
  return Math.max(1, Math.ceil(left / (24 * 60 * 60 * 1000)))
}

// ---- 資訊卡上的關係狀態(§2.3) ------------------------------------------------------
export type Relation =
  | 'self' // 看自己 → 不顯示按鈕
  | 'guest' // 我是訪客 → 〔登入 / 註冊〕
  | 'friend' // 已是好友
  | 'sent' // 我送過、還沒過期 → 已送出(灰)
  | 'incoming' // 他送過給我 → 同意好友
  | 'self-full' // 我滿了 → 加好友會跳「你的好友已滿」
  | 'add' // 加好友

export function relationOf(o: {
  isSelf: boolean
  isGuest: boolean
  isFriend: boolean
  sentAlive: boolean
  incomingAlive: boolean
  myMeta: FriendMeta | null
}): Relation {
  if (o.isSelf) return 'self'
  if (o.isGuest) return 'guest'
  if (o.isFriend) return 'friend'
  if (o.incomingAlive) return 'incoming'
  if (o.sentAlive) return 'sent'
  if (isFull(o.myMeta)) return 'self-full'
  return 'add'
}

// ---- 好友列表狀態(§2.2、E4、E9) ----------------------------------------------------
/**
 * - online:在線,而且正在看遊戲畫面
 * - playing:對戰中(E9:能觀戰、不能觀戰的對局合併成一個狀態,差在有沒有〔觀戰〕鈕)
 * - away:暫離(App 還開著但切到背景 / 鎖屏 / 切走分頁,E4)
 * - offline:離線
 */
export type FriendStatus = 'online' | 'playing' | 'away' | 'offline'

export interface FriendRowState {
  status: FriendStatus
  /** 顯示「觀戰」(在可觀戰的對局裡才有) */
  canWatch: boolean
  /** 邀請鈕是否可按(灰的時候點了顯示「對方正在對戰中」) */
  canInvite: boolean
  /** 邀請鈕要不要出現(能觀戰時改顯示觀戰) */
  showInvite: boolean
}

/**
 * 一個好友在列表上的狀態。
 * - 在可觀戰的對局(liveIndex)→ 對戰中 + 觀戰,不給邀請
 * - 在不能觀戰的對局(主線、跟電腦練習,presence.busy)→ 對戰中,邀請灰
 * - 在線 / 暫離 / 離線 → 可邀請(暫離 / 離線走手機推播)
 */
export function friendRowState(o: { inLive: boolean; online: boolean; busy: boolean; away: boolean }): FriendRowState {
  if (o.inLive) return { status: 'playing', canWatch: true, canInvite: false, showInvite: false }
  if (o.online && o.busy) return { status: 'playing', canWatch: false, canInvite: false, showInvite: true }
  const status: FriendStatus = !o.online ? 'offline' : o.away ? 'away' : 'online'
  return { status, canWatch: false, canInvite: true, showInvite: true }
}

/**
 * E5:按邀請時要不要先提醒「對方沒開手機通知,可能收不到邀請」。
 * 對方正在看遊戲畫面 → 不用(他會看到橫幅);暫離 / 離線又收不到手機通知 → 提醒。
 */
export const inviteNeedsWarn = (status: FriendStatus, pushReachable: boolean): boolean =>
  (status === 'away' || status === 'offline') && !pushReachable

const STATUS_RANK: Record<FriendStatus, number> = { online: 0, playing: 1, away: 2, offline: 3 }

/** 排序:在線 → 對戰中 → 暫離 → 離線(離線依最後上線新到舊),同組依名字。 */
export function sortFriendRows<T extends { status: FriendStatus; lastOnline: number; name: string }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      (a.status === 'offline' ? (b.lastOnline || 0) - (a.lastOnline || 0) : 0) ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  )
}

/** 「3 小時前 / 2 天前」;沒有紀錄回「很久以前」。 */
export function agoText(ts: number | null | undefined, now: number): string {
  if (!ts) return '很久以前'
  const m = Math.max(0, Math.floor((now - ts) / 60000))
  if (m < 1) return '剛剛'
  if (m < 60) return `${m} 分鐘前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小時前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  return '很久以前'
}

// ---- 對戰邀請(D3) ------------------------------------------------------------------
export type InviteStatus = 'pending' | 'accepted' | 'declined' | 'expired'

export interface Invite {
  /** 房號 */
  code: string
  roomType: string
  timeLimit: number
  /** 建立時間(伺服器時間) */
  ts: number
  status: InviteStatus
  name: string
  avatarId: string
}

/** 剩幾毫秒(用伺服器時間算,雙方一致);≤0 = 過期。 */
export const inviteMsLeft = (inv: Pick<Invite, 'ts'>, serverNow: number): number => inv.ts + INVITE_TTL_MS - serverNow

/** 邀請還能不能接受:還在 pending 且沒過期。 */
export const isInviteLive = (inv: Pick<Invite, 'ts' | 'status'> | null | undefined, serverNow: number): boolean =>
  !!inv && inv.status === 'pending' && typeof inv.ts === 'number' && inviteMsLeft(inv, serverNow) > 0

/** 倒數顯示 1:45 */
export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * 接受 / 拒絕(被邀的人按)要套在資料庫「先到先算」的交易裡:只有 pending 且沒過期才改得動。
 * 回傳新的狀態;改不動回 null(交易放棄)。
 */
export function respondTx(cur: Invite | null, answer: 'accepted' | 'declined', serverNow: number): Invite | null {
  if (!isInviteLive(cur, serverNow)) return null
  return { ...(cur as Invite), status: answer }
}

/** 倒數歸零(發邀請的人)也走同一個交易:還在 pending 且時間到了才標成 expired。 */
export function expireTx(cur: Invite | null, serverNow: number): Invite | null {
  if (!cur || cur.status !== 'pending' || inviteMsLeft(cur, serverNow) > 0) return null
  return { ...cur, status: 'expired' }
}

// ---- 好友上線推播(E7) --------------------------------------------------------------
/** 離線超過這麼久再打開 App,才算「上線」(關掉馬上又開不算)。 */
export const ONLINE_NOTICE_AFTER_OFFLINE_MS = 30 * 60 * 1000
/** 同一個人的上線通知,3 小時內最多送一次。 */
export const ONLINE_NOTICE_COOLDOWN_MS = 3 * 60 * 60 * 1000

/**
 * 打開 App 時要不要通知好友「我上線了」。
 * lastOnline = 這次上線前最後一次在線的時間(沒有紀錄 = 第一次,算);lastNoticeAt = 上次送上線通知的時間。
 */
export function onlineNoticeDue(lastOnline: number | null | undefined, lastNoticeAt: number | null | undefined, now: number): boolean {
  if (typeof lastOnline === 'number' && now - lastOnline < ONLINE_NOTICE_AFTER_OFFLINE_MS) return false
  if (typeof lastNoticeAt === 'number' && now - lastNoticeAt < ONLINE_NOTICE_COOLDOWN_MS) return false
  return true
}

/**
 * 遊戲內「X 上線了」小提示(12-08 使用者定案:規則跟上線推播一樣)。由看的人自己的 App 偵測:
 * 好友從「離線」變成「不是離線」,而且他離線了 ≥ 30 分鐘 → 算「上線」。
 * 第一次看到的狀態只當基準(本來就在線的人不算剛上線)。3 小時冷卻由呼叫端用 onlineNoticeDue 判斷。
 */
export interface ArrivalWatch {
  prev: Record<string, FriendStatus>
  /** 這個好友從什麼時候開始離線(第一次看到就離線 → 用他名片上的最後上線時間) */
  offlineSince: Record<string, number>
}
export function friendArrivals(
  w: ArrivalWatch,
  rows: { uid: string; status: FriendStatus; lastOnline: number }[],
  now: number,
): { next: ArrivalWatch; arrived: { uid: string; offlineSince: number }[] } {
  const prev: Record<string, FriendStatus> = {}
  const offlineSince: Record<string, number> = {}
  const arrived: { uid: string; offlineSince: number }[] = []
  for (const r of rows) {
    const was = w.prev[r.uid]
    prev[r.uid] = r.status
    if (r.status === 'offline') {
      offlineSince[r.uid] = was === undefined ? r.lastOnline || 0 : was === 'offline' ? w.offlineSince[r.uid] ?? 0 : now
      continue
    }
    if (was === 'offline') {
      const since = w.offlineSince[r.uid] ?? 0
      if (now - since >= ONLINE_NOTICE_AFTER_OFFLINE_MS) arrived.push({ uid: r.uid, offlineSince: since })
    }
  }
  return { next: { prev, offlineSince }, arrived }
}

// ---- 最近對手(Q4) ------------------------------------------------------------------
export interface RecentFoe {
  name: string
  avatarId: string
  ts: number
}

/** 超過上限時要刪掉的 id(最舊的先刪)。 */
export function recentFoesToPrune(foes: Record<string, RecentFoe>, max = RECENT_FOES_MAX): string[] {
  const ids = Object.keys(foes)
  if (ids.length <= max) return []
  return ids.sort((a, b) => (foes[b]?.ts ?? 0) - (foes[a]?.ts ?? 0)).slice(max)
}

/** 新到舊排列 */
export function sortRecentFoes(foes: Record<string, RecentFoe>): (RecentFoe & { id: string })[] {
  return Object.entries(foes)
    .map(([id, f]) => ({ ...f, id }))
    .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
}
