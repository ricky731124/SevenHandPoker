import { ref, onValue, get, set as dbSet, update, remove, runTransaction, serverTimestamp } from 'firebase/database'
import { getDb } from '../net/firebase'
import { currentUser } from '../platform/auth'
import { CONN_ID } from '../net/lobby'
import {
  createGame, applyPick, applyPlace, applyDraw, applySpecial, resolveShowdown, otherPlayer,
  type GameState, type PlayerId,
} from './state'
import type { BossRuntime } from './bossAI'
import { aiPick, aiPlace } from './ai'
import { aiLearn, decideAiSpecial } from './aiSpecial'
import { fireLoadout } from './fireAI'
import { limitedModeAt, usesSpecials, type LimitedMode } from './limited'
import { SPECIAL_CARD_LIST, type SpecialCardId } from './specialCards'
import { rollCasualBot } from './casualBots'
import { BOTS } from './bots'
import { leaseBotsById, releaseBotsById } from '../net/bots'
import { serializeForSpectator, type SpecExtras } from '../net/sync'
import {
  writeLiveEntry, flipLiveEnded, removeLiveEntry, writeSpectatorCount, fetchBotRecord,
  patchLivePlayerRecord, subscribeLiveIndex, type LivePlayer, type LiveEntry,
} from '../net/liveIndex'
import { brainTag, pushHighlight, type ReplayRecord } from '../net/replays'
import { recordingRng, replayRng, suitMove, type Move } from './replay'

/**
 * 大廳 LiveBoard「人機 vs 人機 表演賽」(見 docs/LOBBY-AI-SPEC.md §4)。
 *
 * 由「唯一 host」在偵測到新玩家上線且 liveIndex 沒有 live 時開一場,**無頭驅動**(host 待在主畫面、
 * 不進遊戲畫面)——純用 state.ts 的 pure reducer 逐步跑一局 bot vs bot,把每步廣播到
 * `spectate/{code}`(和真人局長得一模一樣),打完存全域 `replays`。
 *
 * 🔒 紅線(§4.4):**不呼叫 recordBotResult、不寫 bots/{botId}、不進排行榜、回放只進全域 replays
 * (不掛任何玩家帳號 userReplays)、永不揭露是人機**(呈現如兩個真人,同既有 casual 人機做法)。
 *
 * 續播(§4.3):整場狀態(seed / firstPicker / 兩隻大腦 / 走到現在的 moves)存在單一 Firebase 節點
 * `lobbyExhibition`;驅動權用「driverConn + driverAt 心跳」鎖住,心跳 stale > 10 秒 → 任何活人可
 * transaction 搶走、從斷點續跑(spectators 只會停頓約 10 秒然後繼續、不會斷掉)。5 分鐘硬上限。
 *
 * 房型(2026-12-15):開場照 ROOM_ODDS 抽一般 / 特殊 / 限定房(限定房 = 開場當下的星期輪值,跨日照開場玩法打完)。
 * 特殊房兩隻人機各從「全部卡」帶 3 張(同快配人機);火力全開照 fireLoadout 依打法帶 5 張。
 * 用卡走 decideAiSpecial(跟遊戲畫面同一套);用完把 fx 推給觀眾、等演出播完才出牌。
 * 人機用卡學到的東西(讓我看看 / 偷窺)只在驅動者記憶體 → 接手時 rebuild 從棋譜重算回來。
 */

// ---- 時間常數 ---------------------------------------------------------------
const PICK_MIN = 6000, PICK_MAX = 9000   // 選牌思考 6–9s(2026-09-21 微調快一點)
const PLACE_MIN = 3000, PLACE_MAX = 4000 // 放牌 3–4s(2026-09-21 微調快一點)
const SHOWDOWN_MS = 6000                 // 開牌看勝負固定 6s
const DRAW_MS = 800                      // 補牌
const STALE_MS = 10000                   // 驅動心跳 stale > 10s → 可被(別的活人)接手續跑
const HEARTBEAT_MS = 4000                // 驅動者每 4s 更新 driverAt
const ABANDON_MS = 3 * 60 * 1000         // 驅動者消失 > 3 分且沒人接手 = 真的被遺棄 → 收掉(不存回放)。
                                         // 取代舊的「開局 5 分硬上限(連暫停都算)」——那會讓觀眾分心一下就被砍;
                                         // 改成「有人驅動就一直跑到完、存回放」,只清真的沒人跑的。
const TICK_MS = 2500                     // 控制迴圈節奏
const OPEN_REQ_TTL = 8000                // 「開場請求」有效期:8s 內沒 live 才開;過期就算了(有 live 就看、不排隊)
/** 房型比例(使用者 2026-12-15):一般 30% / 特殊 30% / 限定 40%。 */
const ROOM_ODDS = { normal: 0.3, special: 0.3 } // 剩下的 = 限定房
/** 用完特殊卡後等多久才出牌(觀眾看完演出):爆破 / 死神之眼照動畫長度(同遊戲畫面 EXPLODE_FX_MS / DEATH_EYE_FX_MS)+0.4s,其他卡 2.8s。 */
const FX_WAIT_MS: Partial<Record<SpecialCardId, number>> = { explode: 3400 + 400, deathEye: 3200 + 400 }
const FX_WAIT_DEFAULT = 2800
/** 有隨機的卡 → 要錄 rng 進棋譜(回放 / 接手才重現得出來)。 */
const RANDOM_CARDS: SpecialCardId[] = ['swap', 'refresh', 'explode']

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const rand = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1))
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

// ---- Firebase 節點 ----------------------------------------------------------
// 2026-12-15 加特殊房 / 限定房 → 搬到子節點 v2:舊版程式只認得根節點 lobbyExhibition 的欄位,
//   看不到 v2 → 不會去接手(舊程式不懂特殊卡 / 限定牌組,接手會重建錯、整場卡死);
//   舊版 host 開場的 transaction 看到根節點有東西(v2)又不是 ended → 放棄開場 → 不會兩邊各開一場。
//   寫入規則 lobbyExhibition 本來就涵蓋子節點 → 不用重新發布規則。
const EX_ROOT = 'lobbyExhibition'
const EX_PATH = `${EX_ROOT}/v2`
const exRef = () => ref(getDb(), EX_PATH)
const specRef = (code: string) => ref(getDb(), `spectate/${code}/spec`)

interface ExSide {
  botId: string; name: string; avatarId: string; boss: BossRuntime
  /** 特殊房 / 火力全開帶的卡(一般房、其他限定房沒有)。 */
  loadout?: SpecialCardId[]
  /** 回放存的人機打法字串(開場就算好:大腦存進 DB 再讀回來,profile 物件對不上 CAMPAIGN 就查不到關卡)。 */
  brain?: string
}
/** 大家平常只需要知道的那幾格(誰在驅動、心跳、是不是還活著)。棋譜/大腦只有驅動者要,開跑時讀一次。 */
interface ExMeta { code: string; status: ExState['status']; driverConn: string; driverAt: number }
interface ExState {
  code: string
  seed: number
  firstPicker: PlayerId
  special: boolean
  /** 限定房玩法(沒有 = 一般 / 特殊房)。 */
  mode?: LimitedMode
  p1: ExSide
  p2: ExSide
  moves: Move[]
  startedAt: number
  driverConn: string
  driverAt: number
  status: 'live' | 'ended'
}

// ---- 模組單例狀態(整個分頁一份;比照聊天引擎,避免 StrictMode/HMR 多迴圈)-----------
let mOffset = 0
let mActive = false
let mIsHost = false
let mUid: string | null = null
let mOpenReqAt = 0 // 「開場請求」時間戳(由 useLobby 在新到訪/剛接手 host 時設);8s 內沒 live 才開,不排隊
let mOpenReqReason = '' // 這次請求的原因(冷啟動/新到訪…),給 log 用
let mReqLoggedAt = 0 // 已對「這個請求(以 mOpenReqAt 為 id)」印過略過原因 → 不每個 tick 洗版
let mState: ExMeta | null = null
let mLive: LiveEntry[] = []
let mUnsubEx: (() => void) | null = null
let mUnsubLive: (() => void) | null = null
let mUnsubOffset: (() => void) | null = null
let mTick: ReturnType<typeof setInterval> | null = null
let mDriving = false
let mDriveGen = 0
let mHeartbeat: ReturnType<typeof setInterval> | null = null
let mWatchUnsub: (() => void) | null = null
let mOpening = false

const serverNow = () => Date.now() + mOffset

/** DEV 測試用:指定下一場的房型(limited = 照今天輪值;也可直接給玩法)。正式版不理它。 */
type ExForce = 'normal' | 'special' | 'limited' | LimitedMode
let mForce: ExForce | null = null
if (import.meta.env.DEV && typeof window !== 'undefined') {
  // F12:__exhibition.force('special') → __exhibition.open() 開一場;__exhibition.close() 收掉現在這場
  ;(window as unknown as { __exhibition: object }).__exhibition = {
    force: (k: ExForce | null) => { mForce = k; return k },
    open: () => openExhibition(), // 直接開(不必是 host;已有一場就不開)
    close: () => closeExhibition(),
    peek: async () => ({ root: (await get(ref(getDb(), EX_ROOT))).val(), uid: mUid, active: mActive, host: mIsHost, meta: mState, driving: mDriving, opening: mOpening }),
  }
}
const movesOf = (s: ExState): Move[] => (Array.isArray(s.moves) ? s.moves : Object.values((s.moves ?? {}) as Record<string, Move>))

// ---- 共用的「表演賽摘要」訂閱(2026-10-14)------------------------------------------
// 以前大廳每個人都訂整個 lobbyExhibition 節點 → 驅動者每走一步,整份棋譜(+兩隻大腦)就推給大廳每個人。
// 其實大家只需要 code/status/driverConn/driverAt(判斷誰在跑、要不要接手、LiveBoard 濾死卡);
// 棋譜只有驅動者開跑/接手時讀一次。所以改成只訂這 4 格子節點,整個分頁共用一份。
type MetaSub = (m: ExMeta | null) => void
const _metaSubs = new Set<MetaSub>()
let _metaUnsubs: (() => void)[] = []
let _metaVals: Partial<ExMeta> = {}
let _metaReady = false
// 4 格分開到 → 建立/刪除節點的瞬間可能只到一半;缺任何一格就當「沒有」,絕不拿 driverAt=0 去判 stale(會誤收場)。
const metaOf = (): ExMeta | null => {
  const v = _metaVals
  return v.code && v.status && v.driverConn && typeof v.driverAt === 'number'
    ? { code: v.code, status: v.status, driverConn: v.driverConn, driverAt: v.driverAt }
    : null
}

function subscribeExMeta(cb: MetaSub): () => void {
  _metaSubs.add(cb)
  if (_metaReady) cb(metaOf())
  if (!_metaUnsubs.length) {
    const fields = ['code', 'status', 'driverConn', 'driverAt'] as const
    const seen = new Set<string>()
    const emit = () => { if (_metaReady) for (const s of [..._metaSubs]) s(metaOf()) }
    _metaUnsubs = fields.map((f) =>
      onValue(
        ref(getDb(), `${EX_PATH}/${f}`),
        (snap) => {
          ;(_metaVals as Record<string, unknown>)[f] = snap.val() ?? undefined
          seen.add(f)
          if (!_metaReady && seen.size === fields.length) _metaReady = true // 4 格都到齊才開始發(不發半套)
          emit()
        },
        () => { _metaVals = {}; _metaReady = true; emit() }, // 規則未發布 → 當作沒有表演賽
      ),
    )
  }
  return () => {
    _metaSubs.delete(cb)
    if (!_metaSubs.size) {
      _metaUnsubs.forEach((u) => u())
      _metaUnsubs = []
      _metaVals = {}
      _metaReady = false
    }
  }
}

/** 讀一次完整的表演賽狀態(含棋譜/大腦),只有驅動者開跑/接手、或收場時才用。 */
async function fetchExState(): Promise<ExState | null> {
  try { return ((await get(exRef())).val() as ExState | null) ?? null } catch { return null }
}

// ---- 對外 API(由 useLobby 呼叫)-------------------------------------------
export function exhibitionStart(): void {
  if (mTick) return
  mUnsubOffset = onValue(ref(getDb(), '.info/serverTimeOffset'), (s) => { mOffset = (s.val() as number) ?? 0 })
  mUnsubEx = subscribeExMeta((m) => { mState = m }) // 只訂摘要(4 格),不收整份棋譜
  mUnsubLive = subscribeLiveIndex((entries) => { mLive = entries }, 50)
  mTick = setInterval(() => void tick(), TICK_MS)
  void tick()
  void pruneDeadExhibition() // 進大廳「立刻」清掉上個 session 留下、驅動者早死的孤兒場(免得被人點進去卡在讀取中,Bug 1)
}

/**
 * 一次性清「孤兒表演賽」:上個 session 全關時 lobbyExhibition/liveIndex 沒被收 → 40 分後還掛著假 live 卡。
 * 只清「已結束」或「驅動者 stale > 3 分」的(真的死透)→ 直接收節點,不動還活著/剛開的場。best-effort。
 * 由 exhibitionStart 呼叫一次;LiveBoard 也在掛載時 await 一次 → 「清完再呈現」,不讓人看到死卡(使用者定案)。
 */
export async function pruneDeadExhibition(): Promise<void> {
  if (!currentUser()) return
  try {
    const cur = (await get(exRef())).val() as ExState | null
    if (!cur) return
    const dead = cur.status === 'ended' || (typeof cur.driverAt === 'number' && serverNow() - cur.driverAt > ABANDON_MS)
    if (!dead) return
    if (import.meta.env.DEV) console.log('%c[exhibition] 🧹 進場清孤兒場(驅動者早死/殘留)', 'color:#c60', (cur.code ?? '').slice(-8), `status=${cur.status} 驅動${((serverNow() - cur.driverAt) / 1000).toFixed(0)}秒沒更新 offset=${mOffset}`)
    await remove(exRef()).catch(() => {})
    if (cur.code) {
      await removeLiveEntry(cur.code).catch(() => {})
      await remove(ref(getDb(), `spectate/${cur.code}`)).catch(() => {})
    }
    if (cur.p1?.botId && cur.p2?.botId) void releaseBotsById([cur.p1.botId, cur.p2.botId])
  } catch {
    /* best-effort */
  }
}

export function exhibitionStop(): void {
  if (mTick) { clearInterval(mTick); mTick = null }
  mUnsubEx?.(); mUnsubEx = null
  mUnsubLive?.(); mUnsubLive = null
  mUnsubOffset?.(); mUnsubOffset = null
  stopDriving()
  mState = null
  mLive = []
}

export function exhibitionSetContext(ctx: { active: boolean; isHost: boolean; uid: string | null }): void {
  mActive = ctx.active
  mIsHost = ctx.isHost
  mUid = ctx.uid
}

/** 請求開一場(由 useLobby 在「新到訪(≥10分)」或「冷啟動當上 host」時呼叫)。
 *  下個 tick 若 host 且此刻沒有任何 live 才開;有 live 就不開(讓他看現有那場、不排隊);8s 內沒開就過期。 */
/**
 * 給 LiveBoard 用:回「目前唯一真的還活著的表演賽 code」(status live 且驅動心跳 < 遺棄門檻 3 分),
 * 否則 null。LiveBoard 據此把「死掉/殘留的表演賽卡」**即時**濾掉,不必等背景清理寫回 DB → board 照樣秒開、
 * 也不會讓人看到死卡。表演賽全域只有一個節點,所以「不等於這個 code 的 spec_ex 卡」就是死卡。
 */
export function subscribeExhibitionLiveCode(cb: (liveCode: string | null) => void): () => void {
  return subscribeExMeta((s) => {
    const fresh = !!s && s.status === 'live' && typeof s.driverAt === 'number' && serverNow() - s.driverAt < ABANDON_MS
    cb(fresh ? s!.code : null)
  })
}

export function exhibitionRequestOpen(reason = ''): void {
  mOpenReqAt = serverNow()
  mOpenReqReason = reason
  mReqLoggedAt = 0 // 新請求 → 允許再印一次略過原因
  if (import.meta.env.DEV) console.log('%c[exhibition] 📨 收到開場請求:' + reason, 'color:#c90;font-weight:bold')
}

/** 有請求、但這 tick 開不成 → 印一次原因(同一請求只印一次,避免每 2.5s 洗版)。 */
function logReqSkip(reason: string): void {
  if (!import.meta.env.DEV) return
  if (mReqLoggedAt === mOpenReqAt) return
  mReqLoggedAt = mOpenReqAt
  console.log('%c[exhibition] ⏭️ 沒開表演賽:' + reason, 'color:#c60')
}

// ---- 控制迴圈 ---------------------------------------------------------------
/**
 * 目前「真的還活著、會擋著我開新表演賽」的場 code 清單。
 * ⚠️ 要和 LiveBoard 的濾鏡一致(2026-09-21 修):**死掉的表演賽卡不算**——
 *   表演賽全域只有一個節點(mState),所以「雙方都是人機、又不是當前這個 mState」的 live 卡 = 死卡 → 忽略。
 *   否則會出現「LiveBoard 顯示 0 場、底層 noOtherLive 卻說有 live 擋著不開」的打架(使用者實測回報)。
 *   真人/casual 的 live 卡(至少一方不是人機)照舊算數 → 有真人局進行中就不另開表演賽(讓新手看那場)。
 */
function liveBlockers(): string[] {
  const myCode = mState?.code
  return mLive
    .filter((e) => e.status === 'live' && e.code !== myCode && !(e.p1?.isBot && e.p2?.isBot))
    .map((e) => e.code)
}
function noOtherLive(): boolean {
  return liveBlockers().length === 0
}

async function tick(): Promise<void> {
  const now = serverNow()
  const hasReq = now - mOpenReqAt < OPEN_REQ_TTL // 目前有沒有「還沒過期的開場請求」
  if (!mActive || !mUid || !currentUser()) {
    if (hasReq) logReqSkip('我這台目前沒在大廳 active(切背景/剛登入還沒就緒/未登入)')
    stopDriving(); return
  }
  if (mState) {
    // 已經有一場表演賽在跑(自己或別台的)→ 有請求也不開,讓大家看那場、不排隊。
    if (hasReq) logReqSkip(mState.status === 'ended' ? '偵測到殘留的「已結束」表演賽節點(先清掉再說)' : '已有一場表演賽進行中(看那場、不排隊)')
    if (mState.status === 'ended') {
      // 健康結束由 finishExhibition 自己 remove(→ mState 變 null)。這裡還看得到 ended = 孤兒
      // (driver 死在結尾 / 舊 bug 殘留)→ driver stale 就清掉,讓新的能開;driver 還新鮮就別碰。
      if (now - (mState.driverAt ?? 0) > STALE_MS) await closeExhibition()
      else stopDriving()
      return
    }
    if (mState.driverConn === CONN_ID) {
      if (!mDriving) startDriving() // 我就是驅動者(即使背景節流也繼續跑到完 → 會存回放)
    } else if (now - (mState.driverAt ?? 0) > ABANDON_MS) {
      await closeExhibition() // 別人的驅動者消失 >3 分、沒人接手 = 遺棄 → 收掉(不存回放)
    } else if (now - (mState.driverAt ?? 0) > STALE_MS) {
      await claimDriver() // 別人的驅動者短暫掉線(>10s)→ 接手續跑
    } else {
      stopDriving() // 別人正新鮮驅動中
    }
  } else {
    stopDriving()
    // 沒有任何 live 場 + host + 「8 秒內有開場請求」→ 開一場;否則印清楚為什麼沒開。
    if (hasReq) {
      if (!mIsHost) logReqSkip('我這台不是 host(只有 host 能開,交給 host 那台)')
      else if (!noOtherLive()) logReqSkip('已有別的「真人/進行中」場擋著(' + liveBlockers().map((c) => c.slice(-6)).join(',') + ',看那場、不排隊)')
      else {
        if (import.meta.env.DEV) console.log('%c[exhibition] ✅ 條件成立 → 開場(因:' + mOpenReqReason + ')', 'color:#0a0;font-weight:bold')
        mOpenReqAt = 0
        await openExhibition()
      }
    }
  }
}

/**
 * 抽這場的房型 + 兩隻人機的大腦 / 帶卡(純函式,測試也用)。
 *  - 一般 30% / 特殊 30% / 限定 40%(ROOM_ODDS);限定房 = nowMs 當下的星期輪值。
 *  - 特殊房:兩隻各從全部卡抽 3 張(rollCasualBot,同快配人機)。
 *  - 火力全開:special 也是 true(引擎才會開放用卡),帶卡照 fireLoadout(打法 2 張固定 + 隨機 3 張)。
 */
export function rollExhibitionRoom(
  rng: () => number,
  nowMs: number,
  a: (typeof BOTS)[number],
  b: (typeof BOTS)[number],
  force: ExForce | null = null,
): { special: boolean; mode: LimitedMode | null; p1: ExSide; p2: ExSide } {
  const r = rng()
  const kind = force
    ? force === 'normal' || force === 'special' ? force : 'limited'
    : r < ROOM_ODDS.normal ? 'normal' : r < ROOM_ODDS.normal + ROOM_ODDS.special ? 'special' : 'limited'
  const mode = kind === 'limited' ? (force && force !== 'limited' && force !== 'normal' && force !== 'special' ? force : limitedModeAt(nowMs)) : null
  const fire = usesSpecials(mode)
  const allCards = SPECIAL_CARD_LIST.map((d) => d.id)
  const side = (persona: (typeof BOTS)[number]): ExSide => {
    const bot = rollCasualBot(kind === 'special', allCards, rng, persona, mode)
    const loadout = fire ? fireLoadout(bot.boss.main, rng, allCards) : bot.aiLoadout
    return {
      botId: bot.botId, name: bot.name, avatarId: bot.avatarId, boss: clean(bot.boss),
      ...(loadout.length ? { loadout } : {}),
      ...(() => { const t = brainTag(bot.boss, loadout); return t ? { brain: t } : {} })(),
    }
  }
  return { special: kind === 'special' || fire, mode, p1: side(a), p2: side(b) }
}

async function openExhibition(): Promise<void> {
  if (mOpening || mState || !mUid) return
  mOpening = true
  try {
    // 先讀現有租借 → 只從「沒被別桌(casual/其他表演賽)占用」的人機裡挑,才真正防同名。
    let leased: Record<string, { at?: number }> = {}
    try { leased = ((await get(ref(getDb(), 'botLease'))).val() as typeof leased) ?? {} } catch { /* best-effort */ }
    const LEASE_TTL = 15 * 60 * 1000
    const now = serverNow()
    const free = BOTS.filter((b) => { const l = leased[b.id]; return !l || typeof l.at !== 'number' || now - l.at > LEASE_TTL })
    const pool = [...(free.length >= 2 ? free : BOTS)] // 空閒不足 2 隻(極少)→ 退回全體
    const a = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
    const b = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
    if (!a || !b) return
    void leaseBotsById(mUid, [a.id, b.id])
    const room = rollExhibitionRoom(Math.random, serverNow(), a, b, import.meta.env.DEV ? mForce : null)
    const code = `spec_ex_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const seed = Math.floor(Math.random() * 1e9)
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    const [bot1, bot2] = [room.p1, room.p2]
    const payload: ExState = {
      code, seed, firstPicker, special: room.special,
      ...(room.mode ? { mode: room.mode } : {}),
      p1: room.p1, p2: room.p2,
      moves: [],
      startedAt: serverTimestamp() as unknown as number,
      driverConn: CONN_ID,
      driverAt: serverTimestamp() as unknown as number,
      status: 'live',
    }
    // 冪等守門(#6):同一時間只允許一場。DB 若已有未結束的表演賽 → 放棄開新的(改去看/接手那場),
    //   免得新分頁剛載入(mState/mLive 還沒收到快照 → noOtherLive 誤判)時開出第二場。
    // 在根節點做 transaction:①v2 已有 live → 不動 ②舊版程式在根節點開的場還活著(驅動 3 分內有心跳)→ 不動
    //   ③都沒有 → 整個根節點換成 { v2: 新場 }(順便清掉舊版留下的已結束 / 遺棄欄位)。
    const res = await runTransaction(ref(getDb(), EX_ROOT), (cur: (Partial<ExState> & { v2?: ExState }) | null) => {
      if (cur?.v2 && cur.v2.status !== 'ended') return cur // 已有 live → 不動
      const oldLive = !!cur?.status && cur.status !== 'ended' && typeof cur.driverAt === 'number' && serverNow() - cur.driverAt < ABANDON_MS
      if (oldLive) return cur
      return { v2: payload }
    })
    const opened = res.committed && (res.snapshot.val() as { v2?: ExState } | null)?.v2?.code === code
    if (!opened) {
      if (import.meta.env.DEV) console.log('%c[exhibition] ↩︎ 放棄開場:DB 已有一場進行中(改去看/接手那場)', 'color:#c60')
      void releaseBotsById([a.id, b.id]) // 把剛租的還回去
      return
    }
    if (import.meta.env.DEV) console.log('%c[exhibition] 開新一場', 'color:#0a0;font-weight:bold', code.slice(-8), a.id, 'vs', b.id, room.mode ?? (room.special ? 'special' : 'normal'), bot1.loadout ?? '', bot2.loadout ?? '')
    // Live 卡(§5):兩邊都當「人機 persona」(uid=botId → 可點頭像看戰績,同 casual 做法;不揭露)。
    const lp = (bot: ExSide): LivePlayer => ({ name: bot.name, avatar: bot.avatarId, uid: bot.botId, wins: 0, games: 0, isBot: true })
    await writeLiveEntry(code, lp(bot1), lp(bot2), room.mode ?? undefined, room.special)
    void fetchBotRecord(bot1.botId).then((r) => patchLivePlayerRecord(code, 'p1', r.wins, r.games))
    void fetchBotRecord(bot2.botId).then((r) => patchLivePlayerRecord(code, 'p2', r.wins, r.games))
    // 驅動由下一個 tick 啟動(subscription 會把 mState 更新成 driverConn=我)。
  } catch {
    /* best-effort */
  } finally {
    mOpening = false
  }
}

async function claimDriver(): Promise<void> {
  try {
    const res = await runTransaction(exRef(), (cur: ExState | null) => {
      if (!cur || cur.status === 'ended') return cur // 沒了/已結束 → 不搶
      const fresh = typeof cur.driverAt === 'number' && serverNow() - cur.driverAt <= STALE_MS
      if (cur.driverConn !== CONN_ID && fresh) return cur // 還新鮮、別人握著 → 放棄
      return { ...cur, driverConn: CONN_ID, driverAt: serverTimestamp() }
    })
    const val = res.snapshot.val() as ExState | null
    if (res.committed && val?.driverConn === CONN_ID) startDriving()
  } catch {
    /* best-effort */
  }
}

// ---- 驅動(無頭跑一局 + 廣播)-----------------------------------------------
function stopDriving(): void {
  mDriving = false
  mDriveGen++
  if (mHeartbeat) { clearInterval(mHeartbeat); mHeartbeat = null }
  if (mWatchUnsub) { mWatchUnsub(); mWatchUnsub = null }
}

function startDriving(): void {
  if (mDriving) return
  mDriving = true
  const gen = ++mDriveGen
  const code = mState?.code
  mHeartbeat = setInterval(() => {
    if (mState?.driverConn === CONN_ID && mState.status !== 'ended') void update(exRef(), { driverAt: serverTimestamp() }).catch(() => {})
  }, HEARTBEAT_MS)
  // 驅動者負責把觀戰人數(watch 節點大小)寫回 liveIndex.spectators(§4.4,眼睛計數)。
  if (code && !mWatchUnsub) {
    mWatchUnsub = onValue(ref(getDb(), `spectate/${code}/watch`), (snap) => { void writeSpectatorCount(code, snap.size) }, () => {})
  }
  void driveLoop(gen)
}

/** 把一步 place 之後的開牌/補牌推進到下一個 pick 邊界(棋譜不記,決定性)。 */
function settle(g: GameState): GameState {
  let s = g
  if (s.phase === 'showdown') s = resolveShowdown(s)
  if (s.phase === 'draw') s = applyDraw(s)
  return s
}

type Brains = Record<PlayerId, BossRuntime>

/**
 * 套一步特殊卡(棋譜那一步)+ 更新兩隻人機學到的東西。直播驅動和接手重建共用 → 兩邊算出來一定一樣。
 *  - 用卡的人:aiLearn(讓我看看 → 看過對手手牌;偷窺 → 知道下次補什麼;火力全開 fireLearn)。
 *  - 對手:被強迫更新 → 牌堆重洗,它偷窺到的下一張作廢(同遊戲畫面:玩家用強迫更新會清掉電腦的 peekDraw)。
 */
export function applySpecialMove(g: GameState, brains: Brains, m: Extract<Move, { t: 'special' }>): { g: GameState; brains: Brains } {
  const next = applySpecial(g, m.by, m.card, {
    targetId: m.targetId,
    targetIds: m.targetIds,
    self: !!m.self,
    ...(m.rng ? { rng: replayRng(m.rng) } : {}),
  })
  if (next === g) return { g, brains }
  const foe = otherPlayer(m.by)
  const out: Brains = { ...brains, [m.by]: aiLearn(brains[m.by], m.card, next, m.by) }
  if (m.card === 'refresh' && out[foe].peekDraw) out[foe] = { ...out[foe], peekDraw: null }
  return { g: next, brains: out }
}

/**
 * 這回合人機要不要用卡 → 要的話回傳棋譜那一步(有隨機的卡連 rng 一起錄好)+ 花色卡這手要出的牌。
 * 呼叫端再用 applySpecialMove 套上去。沒帶卡 / 這回合用過 / 不用 / 用了沒效果 → null。
 */
export function exhibitionSpecial(
  engine: GameState,
  picker: PlayerId,
  loadout: SpecialCardId[],
  brain: BossRuntime,
): { move: Extract<Move, { t: 'special' }>; thenPick: string[] | null } | null {
  if (!loadout.length || engine.specialUsed[picker]) return null
  const d = decideAiSpecial(engine, picker, loadout, brain)
  if (!d) return null
  const rec = RANDOM_CARDS.includes(d.card) ? recordingRng() : null
  const live = applySpecial(engine, picker, d.card, { targetId: d.targetId, targetIds: d.targetIds, rng: rec?.rng })
  if (live === engine) return null // 目標不合法之類 → 當作沒用(不卡住)
  const move = clean(
    d.targetIds
      ? suitMove(picker, d.card, d.targetIds, undefined)
      : ({ t: 'special', by: picker, card: d.card, targetId: d.targetId, rng: rec?.out } as Move),
  ) as Extract<Move, { t: 'special' }>
  return { move, thenPick: d.thenPick ?? null }
}

/** 這手出什麼:花色卡已經決定好的牌還都在手上就照出(被炸 / 重抽過就重算),不然 aiPick(限定房自動走限定層)。 */
export function exhibitionPick(engine: GameState, picker: PlayerId, brain: BossRuntime, forced: string[] | null): string[] {
  const hand = new Set(engine.hands[picker].map((c) => c.id))
  return forced && forced.every((id) => hand.has(id)) ? forced : aiPick(engine, picker, brain)
}

/** 用 moves 從 seed 重建到現在(接手續播用)。place 後自動 settle → 停在 pick/ended。特殊卡連同人機記憶一起重算。 */
export function rebuildExhibition(s: Pick<ExState, 'seed' | 'firstPicker' | 'mode' | 'p1' | 'p2'> & { moves?: Move[] }): { engine: GameState; brains: Brains } {
  let g = createGame(s.seed, s.firstPicker, 'p2', s.mode ?? null)
  let brains: Brains = { p1: s.p1.boss, p2: s.p2.boss }
  for (const m of movesOf(s as ExState)) {
    if (m.t === 'pick') g = applyPick(g, m.by, m.ids)
    else if (m.t === 'place') g = settle(applyPlace(g, m.by, m.slot))
    else if (m.t === 'special') ({ g, brains } = applySpecialMove(g, brains, m))
  }
  return { engine: g, brains }
}

/** 推一步:觀戰畫面 + 只上傳「新增的那幾步」棋譜(moves/{i},不再每步重傳整份陣列)。回傳已上傳到第幾步。
 *  extras.fx = 最近一次用卡通知(每次都帶,觀眾靠 n 去重;換人接手後沒有 = 不會補播舊的)。 */
async function commitStep(code: string, engine: GameState, moves: Move[], saved: number, extras?: SpecExtras): Promise<number> {
  try { await dbSet(specRef(code), serializeForSpectator(engine, extras)) } catch { /* best-effort */ }
  // ⚠️ 不在這裡寫 status:'ended' —— 那會讓驅動者自己的 alive() 立刻變 false、
  //   跳過 finishExhibition(翻 ended + 存回放 + 收節點)。status 只由 finish/close 改。
  const patch: Record<string, unknown> = { driverAt: serverTimestamp() }
  for (let i = saved; i < moves.length; i++) patch[`moves/${i}`] = clean(moves[i])
  try { await update(exRef(), patch); return moves.length } catch { return saved /* best-effort:下次一起補傳 */ }
}

async function driveLoop(gen: number): Promise<void> {
  // 開跑/接手:讀一次完整狀態(種子/大腦/走到現在的棋譜)。平常大家只訂摘要,不收這份。
  const s0 = await fetchExState()
  if (!s0 || s0.status === 'ended' || s0.driverConn !== CONN_ID || gen !== mDriveGen) {
    if (gen === mDriveGen) stopDriving() // 讀到的已不是我在驅動 → 收掉心跳(下個 tick 再判斷)
    return
  }
  const code = s0.code
  // 接手續播:原 driver 掉線後它的租借被 onDisconnect 放掉 → 依 id 重占,免得交接空窗被別桌撈走。
  if (mUid) void leaseBotsById(mUid, [s0.p1.botId, s0.p2.botId])
  let { engine, brains } = rebuildExhibition(s0)
  const loadouts: Record<PlayerId, SpecialCardId[]> = { p1: s0.p1.loadout ?? [], p2: s0.p2.loadout ?? [] }
  const moves: Move[] = [...movesOf(s0)]
  let saved = moves.length // 已在 DB 的步數(之後只補傳新的)
  let extras: SpecExtras = {} // 最近一次用卡通知(fx),之後每次推畫面都帶著
  let forced: string[] | null = null // 花色卡:換完這手要出的牌已經決定好了
  const alive = () =>
    mDriving && gen === mDriveGen && mActive && !!currentUser() &&
    mState?.driverConn === CONN_ID && mState?.status !== 'ended'

  // 接手/開場 → 先把當前狀態推上去(spectators 立即看到、不是空畫面)。
  try { await dbSet(specRef(code), serializeForSpectator(engine)) } catch { /* best-effort */ }

  while (alive() && engine.phase !== 'ended') {
    if (engine.phase === 'pick') {
      await sleep(rand(PICK_MIN, PICK_MAX))
      if (!alive()) return
      const picker = engine.turn
      // 特殊房 / 火力全開:出牌前先看這回合要不要用卡(跟遊戲畫面同一套 decideAiSpecial)
      const sp = s0.special ? exhibitionSpecial(engine, picker, loadouts[picker], brains[picker]) : null
      if (sp) {
        // 用棋譜那一步重套一次(錄下來的 rng 照吐)→ 跟接手 / 回放算出來保證一樣;順便更新人機記憶
        ;({ g: engine, brains } = applySpecialMove(engine, brains, sp.move))
        moves.push(sp.move)
        forced = sp.thenPick
        extras = { fx: { by: picker, card: sp.move.card, n: Date.now() } }
        saved = await commitStep(code, engine, moves, saved, extras)
        await sleep(FX_WAIT_MS[sp.move.card] ?? FX_WAIT_DEFAULT) // 等觀眾看完演出再出牌
        if (!alive()) return
      }
      const ids = exhibitionPick(engine, picker, brains[picker], forced)
      forced = null
      engine = applyPick(engine, picker, ids)
      moves.push({ t: 'pick', by: picker, ids })
      saved = await commitStep(code, engine, moves, saved, extras)
    } else if (engine.phase === 'place') {
      await sleep(rand(PLACE_MIN, PLACE_MAX))
      if (!alive()) return
      const picker = engine.pendingPick!.by
      const placer = otherPlayer(picker)
      const slot = aiPlace(engine, placer, brains[placer])
      engine = applyPlace(engine, placer, slot)
      moves.push({ t: 'place', by: placer, slot })
      saved = await commitStep(code, engine, moves, saved, extras)
      if (engine.phase === 'showdown') {
        await sleep(SHOWDOWN_MS)
        if (!alive()) return
        engine = resolveShowdown(engine)
        saved = await commitStep(code, engine, moves, saved, extras)
      }
      if (engine.phase === 'draw') {
        engine = applyDraw(engine)
        saved = await commitStep(code, engine, moves, saved, extras)
        await sleep(DRAW_MS)
      }
    } else {
      engine = settle(engine)
    }
  }

  if (alive() && engine.phase === 'ended' && engine.winner) {
    await finishExhibition(code, engine, moves, s0)
  }
  mDriving = false
  if (mHeartbeat) { clearInterval(mHeartbeat); mHeartbeat = null }
}

async function finishExhibition(code: string, engine: GameState, moves: Move[], s: ExState): Promise<void> {
  try { await dbSet(specRef(code), serializeForSpectator(engine)) } catch { /* best-effort */ }
  await update(exRef(), { status: 'ended' }).catch(() => {})
  await flipLiveEnded(code, engine.winner!)
  // 🔒 只進全域 replays(pushHighlight);不 pushUserReplay、不 recordBotResult。呈現如兩個真人。
  const rec: Omit<ReplayRecord, 'v' | 'endedAt'> = {
    seed: s.seed,
    firstPicker: s.firstPicker,
    special: !!s.special,
    ...(s.mode ? { mode: s.mode } : {}),
    matchType: 'casual',
    p1: { name: s.p1.name, avatar: s.p1.avatarId, uid: s.p1.botId, isBot: true, brain: s.p1.brain ?? brainTag(s.p1.boss, s.p1.loadout) },
    p2: { name: s.p2.name, avatar: s.p2.avatarId, uid: s.p2.botId, isBot: true, brain: s.p2.brain ?? brainTag(s.p2.boss, s.p2.loadout) },
    winner: engine.winner!,
    moves,
  }
  await pushHighlight(rec)
  void releaseBotsById([s.p1.botId, s.p2.botId]) // 放掉兩隻租借
  // 收掉表演賽節點(Live 卡已翻 ended、保留 24h)。
  await remove(exRef()).catch(() => {})
  void writeSpectatorCount(code, 0)
}

/** 逾時(>5分)/孤兒回收 → 關 live、清節點、放租借,不存回放。 */
async function closeExhibition(): Promise<void> {
  stopDriving()
  const s = await fetchExState() // 摘要沒有人機 id → 讀一次完整的(收場很少發生)
  if (s?.p1?.botId && s?.p2?.botId) void releaseBotsById([s.p1.botId, s.p2.botId])
  await remove(exRef()).catch(() => {})
  if (s?.code) {
    await removeLiveEntry(s.code).catch(() => {})
    await remove(ref(getDb(), `spectate/${s.code}`)).catch(() => {})
  }
}
