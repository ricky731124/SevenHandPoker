import { ref, get, set, update, remove, onValue, runTransaction, serverTimestamp, increment } from 'firebase/database'
import { getDb } from './firebase'
import { isBotId } from './bots'
import {
  FRIEND_CODE_LEN,
  FRIEND_CAP_DEFAULT,
  FRIEND_CAP_MAX,
  FRIEND_SLOT_PRICE,
  genFriendCode,
  normalizeFriendCode,
  checkSend,
  checkAccept,
  countOf,
  isReqAlive,
  isInviteLive,
  expireTx,
  recentFoesToPrune,
  type FriendMeta,
  type Invite,
  type RecentFoe,
} from '../game/friendLogic'
import type { NotifyKindId, PushPrefs } from '../game/notifyKinds'
import { pushReachable } from '../game/notifyKinds'
import { dmWipePaths } from './dms'

/**
 * 好友系統資料層(Firebase RTDB)。規格:docs/FRIENDS-SPEC.md §3。
 * 純邏輯(名額、過期、交易判定)在 src/game/friendLogic.ts,這裡只負責讀寫。
 *
 * 節點:
 *   friendCodes/{code}            = uid(知道代碼才讀得到,不能列出全部)
 *   users/{uid}/friendCode        = 自己的代碼
 *   users/{uid}/recentFoes/{id}   = { name, avatarId, ts }
 *   friendMeta/{uid}              = { n, cap? }
 *   friends/{uid}/{fid}           = { since }
 *   friendReqs/{to}/{from}        = { ts, name, avatarId }
 *   friendSent/{uid}/{to}         = { ts, bot? }
 *   invites/{to}/{from}           = Invite
 *   pushPrefs/{uid}               = PushPrefs
 * 規則見 database.rules.json(訪客一律擋)。
 */

const db = () => getDb()
const r = (path: string) => ref(db(), path)
/** 資料庫根節點(多路徑一次寫入用;ref(db, '') 是不合法路徑) */
const root = () => ref(db())

// ---- 伺服器時間 -------------------------------------------------------------------------
let _offset = 0
let _offsetSubbed = false
function ensureOffset(): void {
  if (_offsetSubbed) return
  _offsetSubbed = true
  onValue(r('.info/serverTimeOffset'), (s) => { _offset = (s.val() as number) ?? 0 })
}
/** 伺服器時間(本機時鐘 + 校正);邀請倒數、申請過期都用這個。 */
export function serverNow(): number {
  ensureOffset()
  return Date.now() + _offset
}

export interface Me {
  uid: string
  name: string
  avatarId: string
}

// ---- 好友代碼 ----------------------------------------------------------------------------
/** 讀自己的代碼;沒有就產生一組(撞號重抽)。同時確保 friendMeta 存在(別人同意時要 +1)。 */
export async function ensureFriendCode(uid: string): Promise<string> {
  await ensureMeta(uid)
  const mine = (await get(r(`users/${uid}/friendCode`))).val() as string | null
  if (mine && normalizeFriendCode(mine)) return mine
  for (let i = 0; i < 20; i++) {
    const code = genFriendCode()
    const res = await runTransaction(r(`friendCodes/${code}`), (cur) => (cur === null ? uid : undefined))
    if (res.committed) {
      await set(r(`users/${uid}/friendCode`), code)
      return code
    }
  }
  throw new Error('好友代碼一時產生不出來,請再試一次')
}

/** 用代碼找人;找不到 / 格式不對回 null。 */
export async function lookupFriendCode(input: string): Promise<string | null> {
  const code = normalizeFriendCode(input)
  if (!code || code.length !== FRIEND_CODE_LEN) return null
  const v = (await get(r(`friendCodes/${code}`))).val()
  return typeof v === 'string' ? v : null
}

// ---- 名額 -------------------------------------------------------------------------------
async function ensureMeta(uid: string): Promise<void> {
  await runTransaction(r(`friendMeta/${uid}/n`), (cur) => (typeof cur === 'number' ? undefined : 0))
}

export async function fetchMeta(uid: string): Promise<FriendMeta> {
  const v = (await get(r(`friendMeta/${uid}`))).val() as FriendMeta | null
  return { n: countOf(v), ...(typeof v?.cap === 'number' ? { cap: v.cap } : {}) }
}

export function subscribeMeta(uid: string, cb: (m: FriendMeta) => void): () => void {
  return onValue(r(`friendMeta/${uid}`), (s) => {
    const v = s.val() as FriendMeta | null
    cb({ n: countOf(v), ...(typeof v?.cap === 'number' ? { cap: v.cap } : {}) })
  })
}

/**
 * 商城「好友名額 +1」(§8.1):重讀名額和鑽石 → 扣鑽 + cap+1 一次寫入。
 * 'max' = 已到 25 人上限;'poor' = 鑽石不足。
 */
export async function buyFriendSlot(uid: string): Promise<'ok' | 'max' | 'poor'> {
  const [metaSnap, diaSnap] = await Promise.all([get(r(`friendMeta/${uid}/cap`)), get(r(`users/${uid}/diamonds`))])
  const cap = typeof metaSnap.val() === 'number' ? (metaSnap.val() as number) : FRIEND_CAP_DEFAULT
  if (cap >= FRIEND_CAP_MAX) return 'max'
  if ((typeof diaSnap.val() === 'number' ? (diaSnap.val() as number) : 0) < FRIEND_SLOT_PRICE) return 'poor'
  await update(root(), {
    [`friendMeta/${uid}/cap`]: cap + 1,
    [`users/${uid}/diamonds`]: increment(-FRIEND_SLOT_PRICE),
  })
  return 'ok'
}

// ---- 好友清單 ----------------------------------------------------------------------------
export type FriendsMap = Record<string, { since: number }>

/**
 * 訂閱自己的好友清單。順便自我修復 friendMeta.n(以清單實際人數為準,
 * 例:對方刪好友時他那邊扣我的 n 失敗、或舊資料)。
 */
export function subscribeFriends(uid: string, cb: (f: FriendsMap) => void): () => void {
  return onValue(r(`friends/${uid}`), (s) => {
    const f = (s.val() ?? {}) as FriendsMap
    cb(f)
    const ids = Object.keys(f)
    const n = ids.length
    void get(r(`friendMeta/${uid}/n`)).then((m) => {
      if (m.val() !== n) void set(r(`friendMeta/${uid}/n`), n).catch(() => {})
    }).catch(() => {})
    // 已經變好友的人,清掉我這邊的「已送出」(對方按同意時沒權限清我的 friendSent)。
    // 不清的話,之後刪好友想再加,會卡「已送出」到 3 天過期。
    if (n) {
      void get(r(`friendSent/${uid}`)).then((s) => {
        const stale = ids.filter((id) => s.child(id).exists())
        if (stale.length) void update(r(`friendSent/${uid}`), Object.fromEntries(stale.map((id) => [id, null]))).catch(() => {})
      }).catch(() => {})
    }
  })
}

/** 刪除好友:雙方清單都拿掉,雙方好友數各 -1。 */
export async function removeFriend(uid: string, other: string): Promise<void> {
  const [mine, theirs] = await Promise.all([fetchMeta(uid), fetchMeta(other)])
  await update(root(), {
    [`friends/${uid}/${other}`]: null,
    [`friends/${other}/${uid}`]: null,
    [`friendMeta/${uid}/n`]: Math.max(0, mine.n - 1),
    [`friendMeta/${other}/n`]: Math.max(0, theirs.n - 1),
    [`friendSent/${uid}/${other}`]: null, // 刪掉後想再加,不能卡在「已送出」
    ...dmWipePaths(uid, other), // §8.4:雙方私訊一起刪
  })
}

// ---- 加好友申請 --------------------------------------------------------------------------
export interface FriendReq {
  ts: number
  name: string
  avatarId: string
}
export interface SentEntry {
  ts: number
  bot?: boolean
}

/** 收到的申請(只留沒過期的;過期的順手刪掉)。 */
export function subscribeIncoming(uid: string, cb: (reqs: Record<string, FriendReq>) => void): () => void {
  return onValue(r(`friendReqs/${uid}`), (s) => {
    const all = (s.val() ?? {}) as Record<string, FriendReq>
    const now = serverNow()
    const alive: Record<string, FriendReq> = {}
    for (const [from, q] of Object.entries(all)) {
      if (isReqAlive(q?.ts, now)) alive[from] = q
      else void remove(r(`friendReqs/${uid}/${from}`)).catch(() => {})
    }
    cb(alive)
  })
}

/** 自己送出的(只留沒過期的;過期的順手刪掉)。 */
export function subscribeSent(uid: string, cb: (sent: Record<string, SentEntry>) => void): () => void {
  return onValue(r(`friendSent/${uid}`), (s) => {
    const all = (s.val() ?? {}) as Record<string, SentEntry>
    const now = serverNow()
    const alive: Record<string, SentEntry> = {}
    for (const [to, e] of Object.entries(all)) {
      if (isReqAlive(e?.ts, now)) alive[to] = e
      else void remove(r(`friendSent/${uid}/${to}`)).catch(() => {})
    }
    cb(alive)
  })
}

/**
 * 盯著我送出的一筆申請(真人才盯;人機的只記在我這邊)。對方那邊的申請不見了 → 清掉我的「已送出」。
 * 不見的原因:對方拒絕(12-08 使用者定案:不告訴被拒絕,送出方直接變回「加好友」、想再送就再送)、
 * 對方同意(變好友,subscribeFriends 本來也會清)、過期。
 * 申請和「已送出」是同一次寫入一起建的,所以不會有「剛送出還沒寫到」的空窗。
 */
export function watchSentRequest(uid: string, to: string): () => void {
  return onValue(
    r(`friendReqs/${to}/${uid}`),
    (s) => {
      if (!s.exists()) void remove(r(`friendSent/${uid}/${to}`)).catch(() => {})
    },
    () => {},
  )
}

/** gone = 對方的申請剛好過期 / 被撤掉(極少見,畫面重試即可) */
export type SendResult = 'sent' | 'already-friend' | 'already-sent' | 'became-friends' | 'self-full' | 'peer-full' | 'gone'

/**
 * 送出加好友申請。
 * - 自己滿了不能送(Q2)。
 * - 對方是人機:只記在自己的 friendSent(顯示「已送出」,永遠不會被接受)。
 * - 對方剛好也送過給我:直接變好友(等同按同意)。
 */
export async function sendFriendRequest(me: Me, to: string): Promise<SendResult> {
  if (!to) return 'gone'
  if (to === me.uid) throw new Error('不能加自己')
  await ensureMeta(me.uid)
  const [friendSnap, sentSnap, incomingSnap, mine] = await Promise.all([
    get(r(`friends/${me.uid}/${to}`)),
    get(r(`friendSent/${me.uid}/${to}`)),
    get(r(`friendReqs/${me.uid}/${to}`)),
    fetchMeta(me.uid),
  ])
  if (friendSnap.exists()) return 'already-friend'
  const now = serverNow()
  const incoming = incomingSnap.val() as FriendReq | null
  if (incoming && isReqAlive(incoming.ts, now)) {
    const res = await acceptFriendRequest(me, to)
    return res === 'ok' ? 'became-friends' : res
  }
  if (checkSend(mine) === 'self-full') return 'self-full'
  const sent = sentSnap.val() as SentEntry | null
  if (sent && isReqAlive(sent.ts, now)) return 'already-sent'
  if (isBotId(to)) {
    await set(r(`friendSent/${me.uid}/${to}`), { ts: serverTimestamp(), bot: true })
    return 'sent'
  }
  await update(root(), {
    [`friendReqs/${to}/${me.uid}`]: { ts: serverTimestamp(), name: me.name, avatarId: me.avatarId },
    [`friendSent/${me.uid}/${to}`]: { ts: serverTimestamp() },
  })
  return 'sent'
}

export type AcceptResult = 'ok' | 'self-full' | 'peer-full' | 'gone'

/**
 * 同意申請(N1:名額在這一刻檢核)。
 * - 自己滿了:申請保留。
 * - 對方滿了:申請刪掉。
 * 寫入是一次多路徑更新;資料庫規則確保對方的好友數只能 +1 且不超過上限,
 * 兩個人同時按同意時,後到的會被規則擋下 → 重讀一次再判斷。
 */
export async function acceptFriendRequest(me: Me, from: string): Promise<AcceptResult> {
  let lastErr: unknown = null
  for (let attempt = 0; attempt < 3; attempt++) {
    const [reqSnap, mine, theirs] = await Promise.all([
      get(r(`friendReqs/${me.uid}/${from}`)),
      fetchMeta(me.uid),
      fetchMeta(from),
    ])
    const req = reqSnap.val() as FriendReq | null
    if (!req || !isReqAlive(req.ts, serverNow())) return 'gone'
    const verdict = checkAccept(mine, theirs)
    if (verdict === 'self-full') return 'self-full'
    if (verdict === 'peer-full') {
      await remove(r(`friendReqs/${me.uid}/${from}`)).catch(() => {})
      return 'peer-full'
    }
    try {
      await update(root(), {
        [`friends/${me.uid}/${from}`]: { since: serverTimestamp() },
        [`friends/${from}/${me.uid}`]: { since: serverTimestamp() },
        [`friendReqs/${me.uid}/${from}`]: null,
        [`friendSent/${me.uid}/${from}`]: null, // 我也送過給他的話一起清
        [`friendMeta/${me.uid}/n`]: mine.n + 1,
        [`friendMeta/${from}/n`]: theirs.n + 1,
      })
      return 'ok'
    } catch (e) {
      // 多半是對方的好友數剛被別人改掉(同時有人按同意)→ 重讀再判斷;重讀後真的滿了會在上面回 peer-full
      lastErr = e
    }
  }
  // 重讀三次名額都還夠、寫入卻一直被擋 → 不是名額問題(規則 / 網路),照實丟出,別誤報「對方好友已滿」
  throw lastErr ?? new Error('同意好友失敗')
}

/** 拒絕:申請消失,對方不會收到通知(他那邊維持「已送出」到過期)。 */
export async function declineFriendRequest(uid: string, from: string): Promise<void> {
  await remove(r(`friendReqs/${uid}/${from}`))
}

// ---- 最近對手(Q4:全部都記,只有主線 boss 不記 —— 由呼叫端決定要不要記) --------------------
export async function recordRecentFoe(uid: string, foeId: string, foe: { name: string; avatarId: string }): Promise<void> {
  if (!foeId || foeId === uid) return
  await set(r(`users/${uid}/recentFoes/${foeId}`), { name: foe.name, avatarId: foe.avatarId, ts: serverTimestamp() })
  const all = ((await get(r(`users/${uid}/recentFoes`))).val() ?? {}) as Record<string, RecentFoe>
  const drop = recentFoesToPrune(all)
  if (drop.length) await update(r(`users/${uid}/recentFoes`), Object.fromEntries(drop.map((id) => [id, null])))
}

export function subscribeRecentFoes(uid: string, cb: (foes: Record<string, RecentFoe>) => void): () => void {
  return onValue(r(`users/${uid}/recentFoes`), (s) => cb((s.val() ?? {}) as Record<string, RecentFoe>))
}

// ---- 通知設定 ----------------------------------------------------------------------------
export async function fetchPushPrefs(uid: string): Promise<PushPrefs | null> {
  return ((await get(r(`pushPrefs/${uid}`))).val() as PushPrefs | null) ?? null
}
export async function savePushPrefs(uid: string, prefs: PushPrefs): Promise<void> {
  await set(r(`pushPrefs/${uid}`), prefs)
}
/** 訂閱自己的細項設定(細項視窗用)。 */
export function subscribePushPrefs(uid: string, cb: (p: PushPrefs | null) => void): () => void {
  return onValue(r(`pushPrefs/${uid}`), (s) => cb((s.val() as PushPrefs | null) ?? null), () => cb(null))
}

/**
 * E5:這個好友收不收得到某種手機通知(至少一台裝置開推播 + 該種類沒關)。
 * 只有好友讀得到對方的 pushSubs / pushPrefs;讀不到一律當收不到。
 */
export async function fetchPushReachable(to: string, kind: NotifyKindId): Promise<boolean> {
  try {
    const [subs, prefs] = await Promise.all([get(r(`pushSubs/${to}`)), fetchPushPrefs(to)])
    return pushReachable(prefs, subs.size, kind)
  } catch {
    return false
  }
}

// ---- 對戰邀請(D3) -----------------------------------------------------------------------
export type InviteSendResult = 'sent' | 'not-friend'

/**
 * 發邀請(房間已建好)。同一組 A→B 只會有一筆,再邀會覆蓋。
 * E3:對方關「好友邀戰」只是不彈手機通知,遊戲內照樣收得到 → 這裡不擋。
 * 「對方可能收不到」的提醒(E5)由畫面在按下前用 inviteNeedsWarn + fetchPushReachable 判斷。
 */
export async function sendInvite(me: Me, to: string, room: { code: string; roomType: string; timeLimit: number }): Promise<InviteSendResult> {
  const fs = await get(r(`friends/${me.uid}/${to}`))
  if (!fs.exists()) return 'not-friend'
  await set(r(`invites/${to}/${me.uid}`), {
    code: room.code,
    roomType: room.roomType,
    timeLimit: room.timeLimit,
    ts: serverTimestamp(),
    status: 'pending',
    name: me.name,
    avatarId: me.avatarId,
  })
  return 'sent'
}

/** 我收到的所有邀請(含已過期的,由畫面用 isInviteLive 過濾)。 */
export function subscribeIncomingInvites(uid: string, cb: (invites: Record<string, Invite>) => void): () => void {
  return onValue(r(`invites/${uid}`), (s) => cb((s.val() ?? {}) as Record<string, Invite>))
}

/** 發邀請的人盯著自己那筆邀請(看對方接受 / 拒絕;null = 被刪了)。 */
export function subscribeSentInvite(me: string, to: string, cb: (inv: Invite | null) => void): () => void {
  return onValue(r(`invites/${to}/${me}`), (s) => cb((s.val() as Invite | null) ?? null))
}

/**
 * 被邀的人按接受 / 拒絕。走交易:pending 且沒過期才改得動(先到先算)。
 * 回傳 'ok',或改不動時的原因。
 */
export async function respondInvite(uid: string, from: string, answer: 'accepted' | 'declined'): Promise<'ok' | 'expired' | 'gone'> {
  const cur = (await get(r(`invites/${uid}/${from}`))).val() as Invite | null
  if (!cur) return 'gone'
  if (!isInviteLive(cur, serverNow())) return 'expired'
  let reason: 'expired' | 'gone' = 'gone'
  try {
    // 交易只鎖 status(被邀的人只能改這一格);時間由資料庫規則再把關一次(ts + 2 分鐘內才改得動)
    const res = await runTransaction(r(`invites/${uid}/${from}/status`), (st) => {
      if (st === null) { reason = 'gone'; return undefined }
      if (st !== 'pending') { reason = 'expired'; return undefined }
      return answer
    }, { applyLocally: false })
    return res.committed ? 'ok' : reason
  } catch {
    return 'expired' // 規則擋下 = 伺服器認定已過期(最後一瞬間的搶拍)
  }
}

/** 發邀請的人倒數歸零 → 標成過期(交易:別人已經回覆就改不動)。回傳最後的狀態。 */
export async function expireInvite(me: string, to: string): Promise<Invite | null> {
  const res = await runTransaction(r(`invites/${to}/${me}`), (cur: Invite | null) => {
    const next = expireTx(cur, serverNow())
    return next ?? undefined
  }, { applyLocally: false })
  return (res.snapshot.val() as Invite | null) ?? null
}

/** 取消邀請(發邀請的人按取消 / 離開):整筆刪掉,對方橫幅馬上消失。 */
export async function cancelInvite(me: string, to: string): Promise<void> {
  await remove(r(`invites/${to}/${me}`))
}

/** 被邀的人關掉已處理 / 過期的邀請。 */
export async function clearIncomingInvite(uid: string, from: string): Promise<void> {
  await remove(r(`invites/${uid}/${from}`))
}
