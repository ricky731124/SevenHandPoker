import { ref, onValue, onDisconnect, set, remove, push, get, serverTimestamp, type DatabaseReference } from 'firebase/database'
import { getDb } from './firebase'
import { BOTS_ONLINE } from '../game/bots'

/**
 * 心跳式 presence（見 docs/SPECTATE-REPLAY-SPEC.md §2）。
 *
 * 每個分頁（連線）在 `presence/{uid}/{connId}` 下掛一個子節點 `{ lastActive }`，
 * 並在「分頁可見」時每 60 秒更新 lastActive（12-08 前是 4 分鐘）；`onDisconnect().remove()` 讓乾淨關分頁
 * 秒清。在線人數 = 「任一連線 lastActive 在最近 10 分鐘內」的 distinct uid 數 + BOTS_ONLINE。
 *
 * 為什麼用「每連線一個子節點」而非「每 uid 一個 lastActive」：雙開時關掉其中一個分頁，
 * 只會移除那個分頁的子節點，另一個分頁的子節點仍在 → 該 uid 不會短暫消失（無閃退）。
 *
 * 這純粹是「計數」：不登出、不斷線、不重發 uid。切背景 → 停止心跳 → 過期後自動退出計數；
 * 回到前景 → 立即補寫。cards/{uid}/lastOnline 維持（名片離線時間，#5）。
 */

/** 任一連線 lastActive 在此窗口內即算在線（也給 cards.fetchIsOnline 用）。 */
export const ONLINE_WINDOW_MS = 10 * 60 * 1000 // 10 分鐘
/** 心跳更新間隔（僅在分頁可見時觸發）。
 *  12-08 從 4 分鐘改 60 秒:推播伺服器用「90 秒內有心跳、不是暫離」判斷「正在看遊戲畫面」
 *  (iOS 凍結 App 時常來不及寫暫離,舊的 4 分鐘 / 10 分鐘會讓伺服器誤以為還在看、不推)。 */
const HEARTBEAT_MS = 60 * 1000 // 60 秒
/** 在線人數重算節奏：純本地計算（無 DB/網路），過期不觸發 DB 事件故輪詢重算。 */
const RECOUNT_MS = 60 * 1000 // 60 秒

/** The currently-running tracker's cleanup (there's only ever one — App owns it).
 *  Lets the logout flow STOP the tracker before removing presence, so it can't
 *  re-assert the entry on the signOut reconnect blip. */
let _activeCleanup: (() => void) | null = null

/**
 * Remove this uid's presence NOW. Call from the logout flow BEFORE signOut —
 * while still authenticated — so everyone sees −1 immediately (after signOut the
 * client is unauthenticated and couldn't delete its own presence, leaving it to
 * expire over ~10 min).
 *
 * ⚠️ Must STOP the live tracker first: signOut makes RTDB re-authenticate, which
 * blips `.info/connected` and would make a still-running trackPresence re-write
 * the entry (the「−1 又馬上 +1」bug). Stopping it unsubscribes that handler, so the
 * remove sticks. Best-effort.
 */
export async function clearPresence(uid: string): Promise<void> {
  _activeCleanup?.() // stop heartbeat + connected-handler so it can't re-add
  try {
    await remove(ref(getDb(), `presence/${uid}`))
  } catch {
    /* best-effort — a failed remove just falls back to window expiry */
  }
}

/** 超過這麼久沒活動的連線紀錄 = 殘留(onDisconnect 沒觸發:手機直接被殺、斷線時登入憑證剛好過期…)→ 可清。 */
const STALE_CONN_MS = 24 * 60 * 60 * 1000 // 1 天
const PRUNE_EVERY_MS = 60 * 60 * 1000 // 同一分頁最多 1 小時清一次
let _lastPruneAt = 0

/**
 * 清 presence 殘留(2026-10-14 使用者定案):刪掉「最後活動超過 1 天」或舊格式(true)的連線紀錄。
 * 規則允許任何登入者刪這種過期紀錄(線上中的刪不到,見 database.rules.json)。
 * 由大廳 host 順手呼叫(useLobby 的 poll),同一分頁 1 小時最多一次;best-effort。
 * 在線人數本來就只算 10 分鐘內有活動的,清掉殘留不影響數字,只是讓大家訂閱時少下載一點。
 */
export async function prunePresence(): Promise<number> {
  const now = Date.now()
  if (now - _lastPruneAt < PRUNE_EVERY_MS) return 0
  _lastPruneAt = now
  let n = 0
  try {
    const db = getDb()
    const all = ((await get(ref(db, 'presence'))).val() ?? {}) as Record<string, Record<string, { lastActive?: number } | true>>
    for (const [uid, conns] of Object.entries(all)) {
      for (const [conn, c] of Object.entries(conns ?? {})) {
        const stale = c === true || (typeof c?.lastActive === 'number' && now - c.lastActive > STALE_CONN_MS + 60_000) // 多留 1 分鐘,免得本機時鐘偏差被規則擋
        if (!stale) continue
        try { await remove(ref(db, `presence/${uid}/${conn}`)); n++ } catch { /* 規則還沒發布/時鐘偏差 → 略過 */ }
      }
    }
  } catch {
    /* best-effort */
  }
  if (import.meta.env.DEV && n) console.log(`%c[presence] 🧹 清掉 ${n} 筆超過 1 天的殘留連線`, 'color:#c60')
  return n
}

/** Start reporting this uid as online (heartbeat); returns a cleanup. */
export function trackPresence(uid: string): () => void {
  const db = getDb()
  const connectedRef = ref(db, '.info/connected')
  const cardLastOnline = ref(db, `cards/${uid}/lastOnline`)
  let connRef: DatabaseReference | null = null

  const visible = () =>
    typeof document === 'undefined' || document.visibilityState === 'visible'
  // busy = 在沒有觀戰的對局裡(N2);away = 分頁 / App 不在前景(好友系統 E4:暫離 → 邀請走手機推播)
  const payload = () => ({
    lastActive: serverTimestamp(),
    ...(_busy ? { busy: true } : {}),
    ...(visible() ? {} : { away: true }),
  })
  const beat = () => {
    if (!connRef || !visible()) return
    void set(connRef, payload())
  }
  _beatNow = () => { if (connRef) void set(connRef, payload()) } // 遊戲中旗標一變就立刻寫(不等心跳)

  let firstConnect = true
  const unsubConnected = onValue(connectedRef, (snap) => {
    if (snap.val() !== true) return
    // Fresh child per (re)connection; auto-removed on disconnect.
    connRef = push(ref(db, `presence/${uid}`))
    if (firstConnect) {
      // 好友上線推播(E7):這次打開前離線多久、有沒有別的分頁 / 裝置正開著。
      // 讀要在下面的寫入之前送出,才會拿到舊值。
      firstConnect = false
      const myKey = connRef.key
      void Promise.all([get(cardLastOnline), get(ref(db, `presence/${uid}`))])
        .then(([lo, pr]) => {
          const now = Date.now()
          const conns = (pr.val() ?? {}) as Record<string, { lastActive?: number } | true>
          const otherLive = Object.entries(conns).some(([k, c]) => k !== myKey && c !== true && typeof c?.lastActive === 'number' && now - c.lastActive < ONLINE_WINDOW_MS)
          resolveArrival({ uid, prevLastOnline: typeof lo.val() === 'number' ? (lo.val() as number) : null, otherLive })
        })
        .catch(() => {})
    }
    void onDisconnect(connRef).remove()
    void set(connRef, payload())
    // card lastOnline (#5): stamp now + on disconnect.
    void onDisconnect(cardLastOnline).set(serverTimestamp())
    void set(cardLastOnline, serverTimestamp())
  })

  const timer = setInterval(beat, HEARTBEAT_MS)
  // 切前景 / 背景都立刻寫:前景 → 補心跳;背景 → 標 away(E4,不等心跳過期才讓好友知道他不在畫面前)。
  // 背景之後就不再心跳,10 分鐘後照舊過期成離線(在線人數規則不變)。
  const onVis = () => { if (connRef) void set(connRef, payload()) }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)

  let stopped = false
  const cleanup = () => {
    if (stopped) return // idempotent — logout's clearPresence and the App effect may both call it
    stopped = true
    unsubConnected()
    clearInterval(timer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
    if (connRef) void remove(connRef)
    if (_activeCleanup === cleanup) _activeCleanup = null
    _beatNow = null
  }
  _activeCleanup = cleanup
  return cleanup
}

// ---- 剛上線(好友上線推播 E7)--------------------------------------------------------------
export interface Arrival {
  uid: string
  /** 這次打開前的最後上線時間(沒有紀錄 = null) */
  prevLastOnline: number | null
  /** 打開時已經有別的分頁 / 裝置在線(那就不算「上線」) */
  otherLive: boolean
}
let _arrival: Arrival | null = null
const _arrivalWaiters: ((a: Arrival) => void)[] = []
function resolveArrival(a: Arrival): void {
  _arrival = a
  for (const w of _arrivalWaiters.splice(0)) w(a)
}
/** 這個分頁第一次連上時的資訊(只算一次)。 */
export function whenArrived(): Promise<Arrival> {
  return _arrival ? Promise.resolve(_arrival) : new Promise((r) => _arrivalWaiters.push(r))
}

// ---- 遊戲中(好友系統 N2:沒有觀戰的對決都算遊戲中)------------------------------------
let _busy = false
let _beatNow: (() => void) | null = null
/**
 * 進 / 出「沒有觀戰的對局」(主線、人機練習…)時呼叫。寫在自己的 presence 連線上,
 * 好友列表看到就顯示「遊戲中」、邀請鈕變灰。關分頁 / 斷線時整筆 presence 會被刪,不會殘留。
 */
export function setPresenceBusy(busy: boolean): void {
  if (_busy === busy) return
  _busy = busy
  _beatNow?.()
}

export interface PresenceState {
  online: boolean
  busy: boolean
  /** 所有在線的連線都不在前景(切背景 / 鎖屏 / 切走分頁)= 暫離(E4) */
  away: boolean
}

/**
 * 每個 uid 的在線 / 遊戲中狀態(跟在線人數同一套判定)。給好友列表用。
 * presence 節點本來就被在線人數訂閱著,Firebase 會共用同一條監聽,不多花流量。
 */
export function subscribePresenceStates(cb: (m: Record<string, PresenceState>) => void): () => void {
  const db = getDb()
  type Conn = { lastActive?: number; busy?: boolean; away?: boolean } | true
  let entries: Record<string, Record<string, Conn>> = {}
  let offset = 0
  let last = ''
  const recompute = () => {
    const now = Date.now() + offset
    const out: Record<string, PresenceState> = {}
    for (const [uid, conns] of Object.entries(entries)) {
      const live = Object.values(conns ?? {}).filter(
        (c): c is { lastActive: number; busy?: boolean; away?: boolean } => c !== true && typeof c?.lastActive === 'number' && now - c.lastActive < ONLINE_WINDOW_MS,
      )
      if (live.length) out[uid] = { online: true, busy: live.some((c) => c.busy === true), away: live.every((c) => c.away === true) }
    }
    const key = JSON.stringify(out)
    if (key !== last) { last = key; cb(out) }
  }
  const unsubPresence = onValue(ref(db, 'presence'), (snap) => { entries = (snap.val() as typeof entries) ?? {}; recompute() }, () => cb({}))
  const unsubOffset = onValue(ref(db, '.info/serverTimeOffset'), (snap) => { offset = (snap.val() as number) ?? 0; recompute() })
  const timer = setInterval(recompute, RECOUNT_MS)
  return () => { unsubPresence(); unsubOffset(); clearInterval(timer) }
}

/**
 * 目前在線的真人 uid 清單（跟 subscribeOnlineCount 同一套判定：任一連線 lastActive 在窗口內；
 * 不含人機保底）。給 owner 專屬的「線上名單」用。presence 本來就公開可讀，這裡只是換個形式回傳。
 */
export function subscribeOnlineUids(cb: (uids: string[]) => void): () => void {
  const db = getDb()
  type Conn = { lastActive?: number } | true
  let entries: Record<string, Record<string, Conn>> = {}
  let offset = 0
  let last = ''
  const recompute = () => {
    const now = Date.now() + offset
    const uids = Object.entries(entries)
      .filter(([, conns]) => Object.values(conns ?? {}).some((c) => c !== true && typeof c?.lastActive === 'number' && now - c.lastActive < ONLINE_WINDOW_MS))
      .map(([uid]) => uid)
      .sort()
    const key = uids.join(',')
    if (key !== last) { last = key; cb(uids) } // 名單沒變就不通知（避免無謂重畫）
  }
  const unsubPresence = onValue(ref(db, 'presence'), (snap) => { entries = (snap.val() as typeof entries) ?? {}; recompute() }, () => cb([]))
  const unsubOffset = onValue(ref(db, '.info/serverTimeOffset'), (snap) => { offset = (snap.val() as number) ?? 0; recompute() })
  const timer = setInterval(recompute, RECOUNT_MS)
  return () => { unsubPresence(); unsubOffset(); clearInterval(timer) }
}

/**
 * Subscribe to the count of online people (distinct uids with ≥1 connection
 * active within the window) + BOTS_ONLINE. Recomputes on every presence change
 * AND on a timer — entries expire silently (no DB event), so a change alone isn't
 * enough. The recompute is a pure in-memory pass over the cached snapshot (no DB
 * reads), so its cost is negligible regardless of interval.
 */
export function subscribeOnlineCount(cb: (n: number) => void, onError?: () => void): () => void {
  const db = getDb()
  type Conn = { lastActive?: number } | true
  let entries: Record<string, Record<string, Conn>> = {}
  let offset = 0

  const recount = () => {
    const now = Date.now() + offset
    let live = 0
    for (const conns of Object.values(entries)) {
      let recent = false
      for (const c of Object.values(conns ?? {})) {
        // Only NEW-shape heartbeat entries count. Legacy `true` (pre-heartbeat,
        // the old「只增不減」garbage) is ignored so the count stays clean and
        // self-correcting; those entries vanish on disconnect / on reload.
        if (c === true) continue
        const t = typeof c?.lastActive === 'number' ? c.lastActive : 0
        if (t > 0 && now - t < ONLINE_WINDOW_MS) {
          recent = true
          break
        }
      }
      if (recent) live++
    }
    cb(live + BOTS_ONLINE)
  }

  // 計數天生免疫殘留:recount 只認「lastActive 在 10 分鐘內」的 uid,stale 節點不會被算到。
  // 殘留會讓每個訂閱者多下載 → 由大廳 host 順手清超過 1 天的(prunePresence)。
  const unsubPresence = onValue(
    ref(db, 'presence'),
    (snap) => {
      entries = (snap.val() as typeof entries) ?? {}
      recount()
    },
    () => onError?.(), // permission denied (logged out / presence not public) → let the caller hide
  )
  const unsubOffset = onValue(ref(db, '.info/serverTimeOffset'), (snap) => {
    offset = (snap.val() as number) ?? 0
    recount()
  })
  const timer = setInterval(recount, RECOUNT_MS)

  return () => {
    unsubPresence()
    unsubOffset()
    clearInterval(timer)
  }
}
