import { create } from 'zustand'
import { cardFaceText, isJoker, type Card } from '../game/cards'
import { evaluate } from '../game/evaluate'
import { randomSeed } from '../game/rng'
import { sortHand, type SortDir, type SortMode } from '../game/sort'
import {
  applyDraw,
  applyPick,
  applyPlace,
  applySpecial,
  canDeathEye,
  canExplode,
  deathEyeSlots,
  canRefresh,
  canRefreshSelf,
  SUIT_MAX_TARGETS,
  removedCard,
  createGame,
  emptySlotsFor,
  fireUsedOf,
  otherPlayer,
  peekNextDraw,
  resolveShowdown,
  suitTargets,
  swapTargets,
  type GameState,
  type PlayerId,
} from '../game/state'
import type { Suit } from '../game/cards'
import { hidesPushPos, jokerCapOf, usesSpecials, type LimitedMode } from '../game/limited'
import type { GameMode } from './appStore'
import type { Role } from '../net/room'
import { setOpenMatch, clearOpenMatch, isMatchSettled, markMatchSettled, unmarkMatchSettled } from '../net/room'
import type { Intent, LiveSel, SpecExtras } from '../net/sync'
import type { DanmakuMsg } from '../net/spectate'
import { ALL_SPECIAL_CARD_IDS, FIRE_LOADOUT, FIRE_PICK, LOADOUT_SIZE, firePool, firePoolSize, getSpecialCard, unlockedCount, type SpecialCardId } from '../game/specialCards'
import { recordingRng, suitMove, type Move, type ReplayFrame } from '../game/replay'
import { recordBotResult, releaseLeasedBot } from '../net/bots'
import { startBroadcast, type Broadcaster } from '../net/broadcast'
import { brainTag } from '../net/replays'
import { fetchBotRecord, patchLivePlayerRecord, type LivePlayer } from '../net/liveIndex'
import { saveLocalMatch, clearLocalMatch, newLocalMatchId, type LocalSnapshot } from '../net/localMatch'
import type { SeriesState } from '../game/campaign'
import { aiPick } from '../game/ai'
import { bossChooseSpecial, rollMain, type BossRuntime, type PickMain } from '../game/bossAI'
import { fireChooseSpecial, fireLearn, fireLoadout, suitPlayCheck, type FireDecision } from '../game/fireAI'
import { defaultLimitedBrain } from '../game/limitedAI'
import { useToastStore } from './toastStore'
import { usePlatformStore } from './platformStore'
import { useNetStore } from './netStore'
import { useAchievementStore } from './achievementStore'
import { matchHandTypeCounts, handTypeOf, isSfDuel, countsInLimited, statKeyCountsInLimited } from '../game/achievements'
import { isRoyalFlush } from '../game/achRules'
import { noteSpecial, observeEngine } from './achTracker'
import { sfx } from '../audio/sfx'

/**
 * Tally a finished match into 戰績 + 連勝/場次/勝場成就 (once per match). 線上 →
 * pvp bucket; 自由對戰電腦 + 主線 boss → solo. Fire-and-forget (never blocks UI).
 * 牌型成就在送出當下即時判定(reportHandPlayed),不在這裡。
 */
function recordMatchStat(online: boolean, won: boolean, quick = online): void {
  // online=true 在這裡只會是自由匹配的人機局(casualFoe)→ 算快速配對;自己中離傳 quick=false
  void usePlatformStore.getState().recordMatchResult(online ? 'pvp' : 'solo', won, { quick })
}

/** 這間線上房是不是「快速配對」配到的(朋友房 / 舊房 = false)→ 新手成就「以牌會友」。 */
const isQuickRoom = (): boolean => useNetStore.getState().room?.origin === 'match'

/** Settle an ONLINE match's result exactly once per room code (#8). Returns false
 *  if this session was already tallied (a flaky reconnect must never double-count).
 *  Clears the openMatch marker so a later boot won't reconcile it as a loss. */
function settleOnlineResult(code: string, won: boolean): boolean {
  if (isMatchSettled(code)) return false
  markMatchSettled(code)
  clearOpenMatch()
  void usePlatformStore.getState().recordMatchResult('pvp', won, { quick: isQuickRoom() })
  return true
}

/** Mark that a started online match is in progress (persists across a tab close),
 *  so an abandoned match can be reconciled on the next boot. */
function trackOpenMatch(code: string | undefined, engine: GameState): void {
  if (!code) return
  // 已發牌(engine 存在)且未結束 → 記為進行中,關分頁後下次開 app 補判該敗。
  // (改為「發牌就記」,對齊判定線;原本要「放過牌」會漏掉發牌後沒放牌就關的情況。)
  if (engine.phase !== 'ended') setOpenMatch(code)
}

/** Live broadcaster for the current CASUAL-BOT match (§4.2). Module-level (a
 *  non-serializable handle, like netgame's detach fns). Null for online/campaign/
 *  solo — online broadcasts from the host in netgame instead. */
let _bcast: Broadcaster | null = null

/** A just-used special-card notice for spectators (§ 特殊牌):誰、哪張、n 去重。 */
export interface SpecFx {
  by: PlayerId
  card: SpecialCardId
  n: number
  /** 強迫更新洗的是自己(觀戰播對的那一邊) */
  self?: boolean
}

/** Build the broadcaster-side spec extras (推牌選取/排序/特殊牌通知) from gameStore state.
 *  廣播端一律是 p1(casual 本機玩家 / online host),所以 selected = p1 的推牌、sort = p1 排序。
 *  casual 用 `_bcast?.onExtras`、online 由 netgame 的 subscribe 呼 `bc.onExtras`。 */
export function specExtrasOf(s: {
  selected: string[]
  sortMode: SortMode
  sortDir: SortDir
  specFx: SpecFx | null
  online: OnlineInfo | null
  onlinePause: PauseState
  localPause: boolean
  specEmote: { by: PlayerId; id: string; n: number } | null
}): SpecExtras {
  return {
    p1Sel: s.selected,
    p1Sort: { mode: s.sortMode, dir: s.sortDir },
    fx: s.specFx,
    paused: s.online ? s.onlinePause.active : s.localPause, // 暫停中 → 廣播(#6)
    emote: s.specEmote, // 貼圖 → 廣播(#6)
  }
}

/** Push the latest extras to the casual broadcaster (no-op for online — netgame handles it). */
function pushCasualExtras(): void {
  _bcast?.onExtras(specExtrasOf(useGameStore.getState()))
}

/** Begin mirroring a casual-bot match to `liveIndex`/`spectate` so it can be watched.
 *  Assembles the two Live-card identities (local player vs bot persona) and fills the
 *  bot's real win record asynchronously (a network read shouldn't delay the deal). */
function beginCasualBroadcast(
  foe: { name: string; avatarId: string; botId?: string },
  engine: GameState,
): void {
  _bcast?.stop() // drop any prior handle (ended cards are kept; live ones are cleaned)
  const ps = usePlatformStore.getState()
  const p1: LivePlayer = {
    name: ps.displayName || '玩家',
    avatar: ps.profile?.equipped?.avatar || 'cat',
    uid: ps.uid ?? null,
    wins: ps.profile?.stats?.pvpWins ?? 0,
    games: ps.profile?.stats?.pvpGames ?? 0,
  }
  // uid 存 botId(人機無真 uid)→ 觀戰者點對手頭像時 PlayerInfoCard 認得出是人機、讀 bots/{botId}(#4)。
  const p2: LivePlayer = { name: foe.name, avatar: foe.avatarId, uid: foe.botId ?? null, wins: 0, games: 0, isBot: true }
  _bcast = startBroadcast({
    p1,
    p2,
    initial: engine,
    onWatchers: (n) => useGameStore.setState({ broadcastWatchers: n }),
    buildReplay: () => ({ special: useGameStore.getState().special, matchType: 'casual' as const, moves: useGameStore.getState().moveLog, brain: brainTag(useGameStore.getState().aiBoss, useGameStore.getState().aiLoadout) }), // §6 快速配對 vs 人機
  })
  const code = _bcast.code
  useGameStore.setState({ broadcastCode: code, broadcastWatchers: 0 }) // #8:廣播端訂 danmaku/notice 用;#7:觀戰人數
  if (foe.botId) void fetchBotRecord(foe.botId).then((r) => patchLivePlayerRecord(code, 'p2', r.wins, r.games))
}

/** 爆破「炸掉了 ♠K」提示停留時間(使用者:比一般 3 秒多 2 秒)。 */
export const EXPLODE_NOTICE_MS = 5000
/** 爆破動畫總長(ms)。AI 用完爆破後會等動畫播完才出下一手(Game.tsx),讓玩家看得清楚、有時間想。 */
export const EXPLODE_FX_MS = 3400
/** 死神之眼動畫總長(ms):眼睛張開閃光 → 蓋牌依序翻開。AI 用完也等播完才出牌。 */
export const DEATH_EYE_FX_MS = 3200
/** 死神之眼提示停留時間(使用者 2026-10-16:總長 6 秒,比爆破多 1 秒——前段被動畫擋住,多留一點時間讀)。
 *  用卡方、被看方都用這個。 */
export const DEATH_EYE_NOTICE_MS = 6000
/** 強迫更新:不是第一手還點「自己」時的提示(使用者 2026-11-02;遊戲裡統一說「第一手」)。 */
export const REFRESH_SELF_LOCKED = '已經不是你的第一手，只能對對手使用'
/** 死神之眼的提示文字(使用者定)。 */
export const DEATH_EYE_VICTIM_MSG = '對手用了死神之眼，你目前決鬥區的牌被看光了'

/**
 * 舊特殊卡的演出(2026-10-27,CardFx.tsx)。原則(使用者定):動到對手手牌的 → 對手也看得到演出 + 被告知;
 * 沒動到的(花色卡、偷天換日、偷窺)→ 只有自己看得到,對手只收到「對方似乎使用了特殊牌」。
 * targets 是陣列:之後「一次改兩張花色」「偷天換日選 1~3 張」直接沿用。
 */
export interface CardFxRun {
  kind: 'suit' | 'swap' | 'peek' | 'spy'
  /** 誰用的 */
  by: PlayerId
  card: SpecialCardId
  /** 花色卡 / 偷天換日:哪幾張牌從什麼變成什麼(after 不知道 = 連線 guest 換牌,新牌等 host 同步) */
  targets?: { before: Card; after?: Card }[]
  /** 偷窺:下次補牌幾張 */
  count?: number
  /** 回放(2026-11-02):雙方牌都看得到 → 演出可以播在上方玩家身上,偷窺直接翻出看到的牌 */
  replay?: boolean
  /** 回放的偷窺:看到的那幾張 */
  cards?: Card[]
  n: number
}
export const SUIT_FX_MS = 3000
export const SWAP_FX_MS = 3200
export const PEEK_FX_MS = 2800
export const SPY_FX_MS = 3000
export const cardFxMs = (k: CardFxRun['kind']): number =>
  k === 'suit' ? SUIT_FX_MS : k === 'swap' ? SWAP_FX_MS : k === 'peek' ? PEEK_FX_MS : SPY_FX_MS

/**
 * 對手對我用了一張「會動到我」、但我自己還沒有的卡 → 上方提示跳一句介紹(5 秒,在狀態列提示之後)。
 * 2026-11-02 使用者:拿掉「你還沒有這張卡 ·」前綴(功能已經寫了,多餘);字變少,停留維持 5 秒。
 * 朋友房不受共同卡池限制(2026-10-27)後常會遇到;主線 boss 也會先用你還沒拿到的招牌卡。
 * 沒動到我的卡(偷窺、偷天換日、花色卡)本來就不告訴對手是哪張 → 不會走到這裡。
 */
export function noteFoeCard(card: SpecialCardId | undefined): void {
  const def = card ? getSpecialCard(card) : undefined
  if (!def?.foeNote) return
  const ps = usePlatformStore.getState()
  if (ps.username === 'ricky' || ps.profile?.unlocked.specialCards[def.id]) return // 測試帳號全開 / 自己有這張
  setTimeout(() => useToastStore.getState().show(def.foeNote!, 5000), 600)
}

/** §10 回放音效:前進到某幀時放對應音效(以下方 p1 角度)。只在自動播/下一步呼叫,拖拉/上一步不呼叫。 */
function playFrameSound(f: ReplayFrame | undefined): void {
  switch (f?.sound) {
    case 'deal': sfx.deal(); break
    case 'place': sfx.place(); break
    case 'special': sfx.special(); break
    case 'draw': sfx.draw(f.drawN ?? 1); break
    case 'win': sfx.win(); break
    case 'lose': sfx.lose(); break
    case 'showdown-win': sfx.showdown(); setTimeout(() => sfx.coinWin(), 400); break
    case 'showdown-lose': sfx.showdown(); setTimeout(() => sfx.coinFail(), 400); break
  }
  // 強迫更新那一步 → 回放也播重抽動畫(拖拉/上一步不呼叫這裡,所以不會亂播)
  if (f?.refreshTarget) useGameStore.setState({ refreshFx: { target: f.refreshTarget, n: Date.now() } })
  if (f?.explode) useGameStore.setState({ explodeFx: { ...f.explode, n: Date.now() } })
  if (f?.deathEye) useGameStore.setState({ deathEyeFx: { ...f.deathEye, n: Date.now() } })
  // 花色卡 / 偷天換日 / 偷窺 / 讓我看看(2026-11-02 補):回放也播演出,不然只看右邊字幕跟不上
  if (f?.cardFx) useGameStore.setState({ cardFx: { ...f.cardFx, count: f.cardFx.cards?.length, replay: true, n: Date.now() } })
}
/** Persist the current LOCAL match (§3.7): sessionStorage snapshot (reload-resume)
 *  + localStorage marker (close-reconcile). No-op for online / undealt / ended. */
function persistLocalMatch(s: GameStore): void {
  if (s.online || !s.engine || s.engine.phase === 'ended' || !s.localMatchId) return
  const mode = s.casualFoe ? 'casual' : s.campaignSubId ? 'campaign' : 'solo'
  saveLocalMatch({
    matchId: s.localMatchId,
    mode,
    botId: s.casualFoe?.botId,
    subId: s.campaignSubId ?? undefined,
    series: s.campaignSeries ?? undefined,
    engine: s.engine,
    coinFirstPicker: s.coinFirstPicker ?? 'p1',
    me: s.me,
    special: s.special,
    loadout: s.loadout,
    timeLimit: s.timeLimit,
    aiLoadout: s.aiLoadout,
    aiBoss: s.aiBoss,
    casualFoe: s.casualFoe,
    moveLog: s.moveLog, // §6:重整續玩保留棋譜
  })
}

/**
 * When I commit a pile (送出), if it's a tracked hand type, report its single-
 * match running count (already-placed of mine + this one) so a crossed 牌型
 * achievement tier pops the instant I send it (使用者:送出即彈,不等結算).
 */
function reportPickHandType(state: GameState, me: PlayerId, pileIds: string[]): void {
  const pile = state.hands[me].filter((c) => pileIds.includes(c.id))
  // 皇家禮炮(隱藏):送出同花大順當下就判。限定房不算。
  if (isRoyalFlush(pile) && (!state.mode || countsInLimited('royalFlush'))) void usePlatformStore.getState().reportAchEvents(['royalFlush'])
  const metric = handTypeOf(pile)
  if (!metric) return
  if (state.mode && !countsInLimited(metric)) return // 限定房牌型成就不算(LIMITED-ROOM-SPEC §10)
  const count = matchHandTypeCounts(state, me)[metric] + 1 // prior placed + this send
  void usePlatformStore.getState().reportHandPlayed(metric, count)
}

/**
 * 第三階段成就:看 engine 變化(回放 / 觀戰不算),有事件(天降甘霖 / 洞燭先機 / 幸運777)就回報。
 * 平常由檔尾的 subscribe 觸發;guest 結算前也先呼叫一次(applyGuestView 是先結算才 set engine)。
 * 同一個 engine 物件重複餵不會重算。
 */
function achObserve(engine: GameState | null, me: PlayerId): void {
  if (!engine) return
  const st = useGameStore.getState()
  if (st.replay || st.spectate) return
  const keys = observeEngine(engine, me).filter((k) => !engine.mode || statKeyCountsInLimited(k))
  if (keys.length) void usePlatformStore.getState().reportAchEvents(keys)
}

/** On a fresh showdown, if it's 同花順 vs 同花順 (both piles revealed), tally the
 *  狹路相逢 achievement. Fires once per showdown on each client (own tally). */
function reportShowdownDuel(engine: GameState): void {
  const sd = engine.lastShowdown
  if (!sd) return
  if (engine.mode && !countsInLimited('sfDuel')) return // 限定房不算狹路相逢
  const slot = engine.slots[sd.slot]
  if (slot && isSfDuel(slot.p1, slot.p2)) void usePlatformStore.getState().reportSfDuel()
}

/**
 * 限定房推牌位置隨機(LIMITED-ROOM-SPEC §7):對手只看得到張數。由出牌這端產生假位置再送出,
 * 同一次選牌中保持穩定 —— 多選一張就多一個隨機位置、取消一張就少一個,不整批重抽(不閃動)。
 * key 換了(換手 / 手牌張數變了)就重來。
 */
let _fakePos: { key: string; pos: Map<string, number> } = { key: '', pos: new Map() }
export function fakeSel(key: string, total: number, ids: string[]): LiveSel | null {
  if (_fakePos.key !== key) _fakePos = { key, pos: new Map() }
  const pos = _fakePos.pos
  for (const id of [...pos.keys()]) if (!ids.includes(id)) pos.delete(id)
  const used = new Set(pos.values())
  for (const id of ids) {
    if (pos.has(id)) continue
    const free = Array.from({ length: total }, (_, i) => i).filter((i) => !used.has(i))
    if (!free.length) break
    const p = free[Math.floor(Math.random() * free.length)]
    pos.set(id, p)
    used.add(p)
  }
  const idx = ids.map((id) => pos.get(id)).filter((i): i is number => i !== undefined).sort((a, b) => a - b)
  return idx.length ? { total, idx } : null
}
const pickKey = (e: GameState, me: PlayerId) => `${me}:${e.placementsDone.p1}:${e.placementsDone.p2}:${e.hands[me].length}`

export type Status = 'coinToss' | 'playing' | 'ended'

const SUIT_ZH: Record<Suit, string> = { C: '梅花', D: '方塊', H: '紅心', S: '黑桃' }

/**
 * 特殊房「對戰電腦」帶的 3 張(2026-10-31 使用者:可以隨機)。從玩家自己解鎖的卡裡隨機挑,
 * 但不帶資訊卡(偷窺 / 讓我看看 / 死神之眼)——對戰電腦的電腦不會利用看到的東西,帶了只會白用。
 * 以前固定帶偷天換日 + 兩張花色卡,而且手上 2 張同花色就換 → 換完湊不成同花,看起來像亂換。
 */
const INFO_CARDS: SpecialCardId[] = ['peek', 'spy', 'deathEye']
function vsComputerLoadout(): SpecialCardId[] {
  const unlocked = Object.keys(usePlatformStore.getState().profile?.unlocked?.specialCards ?? {}) as SpecialCardId[]
  const pool = unlocked.filter((id) => getSpecialCard(id) && !INFO_CARDS.includes(id))
  const out: SpecialCardId[] = []
  while (out.length < LOADOUT_SIZE && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
  return out
}

/** 火力全開的對戰電腦:限定房預設個性 + 隨機一種打法(打法決定帶哪幾張固定卡)。 */
function fireComputerBrain(): BossRuntime {
  const styles: PickMain[] = ['attack', 'hoard', 'balance']
  return { ...defaultLimitedBrain('fire'), main: styles[Math.floor(Math.random() * styles.length)] }
}

/** 我解鎖了幾張特殊卡(測試帳號 ricky = 全部)。 */
export function myUnlockedSpecialCount(): number {
  const ps = usePlatformStore.getState()
  if (ps.username === 'ricky') return ALL_SPECIAL_CARD_IDS.length
  const unlocked = ps.profile?.unlocked?.specialCards ?? {}
  return unlockedCount(Object.keys(unlocked).filter((id) => unlocked[id])) ?? 0
}

/** 火力全開單機(對戰電腦 / 快配人機)的卡池:前 max(10, 我解鎖幾張) 張,我跟電腦用同一池(§6)。 */
function myFirePool(): SpecialCardId[] {
  return firePool(firePoolSize(myUnlockedSpecialCount()))
}

/** Result of a peek/spy activation, shown in an info modal. */
export interface SpecialInfo {
  kind: 'peek' | 'spy'
  cards: Card[]
}

export interface HostSnapshot {
  engine: GameState
  coinFirstPicker: PlayerId | null
  foeSelForGuest: LiveSel | null
  /** room config, so a host reload keeps the special-card room + timer alive */
  special: boolean
  loadout: SpecialCardId[]
  timeLimit: number
  /** §6 賽事精華:host 重整續玩要保留棋譜(對齊 casual 的 LocalSnapshot.moveLog)。 */
  moveLog?: Move[]
}

export interface OnlineInfo {
  role: Role
  code: string
  /** guest → host intent sender (no-op for host) */
  send: (i: Intent) => void
  /** throttled live-selection writer (情報戰 preview) */
  sendLive: (s: LiveSel | null) => void
  /** signal "I agree to a rematch" */
  sendRematch: () => void
  /** signal "I've confirmed my pre-match loadout" (special-room B barrier) */
  sendReady: () => void
  /** host → guest: a foe-facing special-card notice to toast (guest = no-op) */
  /** fx:對手那端要額外演出的卡(refresh 重抽 / explode 爆炸),target = 被打的是誰,victim = 被炸的牌 */
  sendFx: (msg: string, fx?: { card: SpecialCardId; target: PlayerId; victim?: Card; index?: number; slots?: number[] }) => void
  /** write the shared pause state (both sides read it back) */
  sendPause: (p: PauseState) => void
  /** broadcast a sticker (貼圖) to the opponent — cosmetic, off the engine */
  sendEmote: (e: EmoteMsg) => void
  /** tear down listeners + presence when leaving */
  teardown: () => void
}

/** A sticker broadcast over the online side-channel (rooms/{code}/emote). `by`
 *  identifies the sender so each client shows it from the SENDER's avatar; `n`
 *  forces a change even when the same sticker is sent twice. */
export interface EmoteMsg {
  by: Role
  id: string
  n: number
}

/** Shared online pause (SPEC §15 / #14 Stage C): a single shared flag. Either
 *  player may pause or resume, unlimited times (anyone can interrupt anyone). */
export interface PauseState {
  active: boolean
}

/** 觀戰身分(§4.3):非 null = 目前 GameBoard 以「觀戰模式」渲染(全開、無操作)。
 *  由 SpectatorGame 灌入 spec 串流的 engine + 雙方顯示身分。 */
export interface SpectateInfo {
  // uid = 真人的 uid,或人機的 botId(isBotId 可辨識)→ 觀戰者點頭像開 PlayerInfoCard(#4)。null = 無卡可開。
  p1: { name: string; avatarId: string; uid: string | null }
  p2: { name: string; avatarId: string; uid: string | null }
}

interface GameStore {
  mode: GameMode
  me: PlayerId
  engine: GameState | null
  status: Status
  coinFirstPicker: PlayerId | null
  /** 觀戰中(§4.3):GameBoard 認得它就切成全開唯讀。null = 正常遊玩。 */
  spectate: SpectateInfo | null
  /** 回放中(§6.4):也走 spectate 全開唯讀,但 GameBoard 收起即時觀戰 UI、改顯回放控制(§6.4)。 */
  replay: boolean
  /** 回放:整場 frames(每幀一個牌桌 state + 誰/做什麼)。 */
  replayFrames: ReplayFrame[]
  /** 回放:目前第幾幀(0-based;顯示「第 step+1 步」)。 */
  replayStep: number
  /** 回放:是否播放中(播放時畫面乾淨;暫停時浮出中央控制+進度軸)。 */
  replayPlaying: boolean
  /** 回放:倍速。1x=1.7s/步、2x=1s/步(常駐、點了不會暫停)。 */
  replaySpeed: 1 | 2
  /** 觀戰時的即時附加狀態(§ 推牌/特殊牌):p1 推出的牌、p1 排序 → 下方手牌即時 lift + 同排序。 */
  spectateLive: SpecExtras | null
  /** 觀戰彈幕(Phase C):收到的彈幕串(append-only,DanmakuLayer 自己認得處理過的);上限裁切。 */
  spectateDanmaku: DanmakuMsg[]
  /** 觀戰彈幕送出器(由 SpectatorGame 綁到 joinSpectate handle;null = 尚未就緒)。 */
  spectateSend: ((text: string) => void) | null
  /** 本觀眾在本場的顯示名(登入=顯示名、訪客=pool 挑)→ 顯示「觀戰者姓名:XXX」(#3)。 */
  spectateMyName: string
  /** 目前觀戰人數(讀 liveIndex.spectators)→ 牌桌內左上 👁 顯示(#5)。 */
  spectateWatchers: number
  /** 廣播用:剛用出的特殊牌通知(誰/哪張/n)。玩家自己看的提示走 statusOverride;這個是給觀戰的。 */
  specFx: SpecFx | null
  /** 強迫更新動畫觸發器:誰的手牌被重抽(target)+ n 去重。RefreshFx 看到新的 n 就播一次
   *  「舊牌飛回牌堆→洗牌→新牌發回」。單機/host/guest/觀戰各自在收到效果時設。 */
  refreshFx: { target: PlayerId; n: number } | null
  /** 爆破動畫觸發器:炸了誰(target)的哪張(card,不知道時 undefined → 用牌背演)+ n 去重。
   *  index = 那張牌在被炸前手牌陣列的第幾張(對手手牌是牌背、找不到 id 時用來定位)。 */
  explodeFx: { target: PlayerId; card?: Card; index?: number; n: number } | null
  /** 死神之眼動畫觸發器:翻開了誰(target)的哪幾格(slots)+ n 去重。DeathEyeFx 看到新的 n 播一次。 */
  deathEyeFx: { target: PlayerId; slots: number[]; n: number } | null
  /** 花色卡 / 偷天換日 / 偷窺 / 讓我看看 的演出觸發器(CardFx.tsx 看到新的 n 播一次;誰看得到見 CardFxRun)。 */
  cardFx: CardFxRun | null

  // UI
  selected: string[]
  confirm: { cards: Card[]; name: string } | null
  showdownOpen: boolean
  endOpen: boolean
  magnifier: { side: PlayerId; slot: number } | null
  sortMode: SortMode
  sortDir: SortDir
  /** the opponent's picked-but-unplaced selection, shown pushed out */
  foeSelection: { total: number; idx: number[] } | null

  // ----- special cards (Phase C, single-player) -----
  /** this match is a special-card room (loadout + pre-match pick + in-game tray) */
  special: boolean
  /** 限定房玩法(LIMITED-ROOM-SPEC);null = 一般房 / 特殊房 / 主線。新局 createGame 照這個建牌組,
   *  engine.mode 也會帶著(guest / 觀戰 / 回放看 engine.mode)。 */
  limitedMode: LimitedMode | null
  /** the ≤3 cards carried into THIS match (from the pre-match pick screen) */
  loadout: SpecialCardId[]
  /** the single-player AI opponent's carried loadout (empty unless a special AI room) */
  aiLoadout: SpecialCardId[]
  /** campaign boss brain for the AI opponent (null = default AI / non-campaign) */
  aiBoss: BossRuntime | null
  /** 電腦用了花色卡、已經決定這手要出的牌(fireAI / suitPlayCheck)——下一次電腦出牌照這個出 */
  aiForcedPick: string[] | null
  /** free-match ("自由匹配") bot opponent identity (fake name + boss avatar), shown
   *  in place of the plain "電腦"; non-null also makes the match count as PvP at
   *  the end (win tally + diamond reward), per 使用者定案「bot 勝全部照算」. */
  casualFoe: { name: string; avatarId: string; botId?: string } | null
  /** campaign match context — for the local snapshot / close-reconcile of the BO series (§3.7). */
  campaignSubId: string | null
  campaignSeries: SeriesState | null
  /** id of the in-progress LOCAL match (snapshot marker + settled dedup). */
  localMatchId: string | null
  /** 賽事精華(§6):本端若是「廣播端」(casual 本機玩家 / online host)才累積這場的棋譜;
   *  guest / 純打電腦 / 主線一律不記(空陣列)。自然結束時 push 進 replays,重整會一起持久化。 */
  moveLog: Move[]
  /** campaign: called once when a match ends, with whether the human won (drives the BO series) */
  onMatchEnd: ((winnerIsMe: boolean) => void) | null
  /** the pre-match pick (B) has been confirmed → proceed to the coin toss */
  loadoutReady: boolean
  /** online: I confirmed my loadout and am waiting for the opponent (B barrier) */
  loadoutWaiting: boolean
  /** the in-game activation tray (the 3 carried cards) is open */
  specialTrayOpen: boolean
  /** a target-needing card was chosen → now picking a hand card to target */
  specialTargeting: SpecialCardId | null
  /** 花色卡指定中:已點的 1~2 張(按「確定」才生效;2026-11-02 一次改 1~2 張) */
  specialPicks: string[]
  /** 強迫更新:正在問「洗自己 / 洗對手」(自己只有第一手能選) */
  refreshChoice: boolean
  /** result of a peek/spy activation, shown in a modal */
  specialInfo: SpecialInfo | null
  /** per-turn time limit (seconds) chosen in the create-match config (#9) */
  timeLimit: number
  /** online shared pause state (Stage C) */
  onlinePause: PauseState
  /** local(單機/快配人機)暫停旗標。移出 GameBoard 本地 state → 廣播端才能把「暫停中」廣播給觀戰(#6)。 */
  localPause: boolean
  /** latest sticker the OPPONENT sent (shown from their avatar); null = none */
  incomingEmote: EmoteMsg | null
  /** 最新一張要廣播給觀戰的貼圖(誰 by + id + n)→ 觀戰也吃到貼圖效果(#6)。 */
  specEmote: { by: PlayerId; id: string; n: number } | null
  /** 本端正在廣播的觀戰 code(casual=_bcast.code、online=房號)→ 廣播端訂 danmaku/notice 用(#8)。 */
  broadcastCode: string | null
  /** 目前有幾個人在觀戰我這局(#7)→ >0 時玩家左上顯示 👁 數,防作弊提醒。 */
  broadcastWatchers: number
  /** 玩家端「觀眾彈幕」開關(#8,使用者要預設開,方便測):開 = 廣播端也看得到觀眾彈幕/進出提示。 */
  showSpectatorDanmaku: boolean
  /** transient center-status override (e.g. "你已使用了「偷天換日」"); auto-clears */
  statusOverride: string | null

  // online (Phase 2 / 3)
  online: OnlineInfo | null
  /** host's pushed-out pick, captured at pick time so the guest can render it */
  foeSelForGuest: LiveSel | null
  /** the opponent's LIVE pick preview (情報戰); takes precedence over foeSelection */
  foeLive: LiveSel | null
  /** slot of the showdown the guest already dismissed (so sync won't reopen it) */
  guestAckSlot: number | null
  /** host-side showdown acknowledgements; both must ack before advancing */
  acks: { p1: boolean; p2: boolean }
  /** I have agreed to a rematch and am waiting for the opponent */
  rematchPending: boolean
  /** the opponent has agreed to a rematch (shown on my end screen) */
  foeWantsRematch: boolean

  // lifecycle
  startSinglePlayer: (special?: boolean, loadout?: SpecialCardId[], ready?: boolean, timeLimit?: number, limitedMode?: LimitedMode | null) => void
  /** campaign: start one match vs a boss (BossRuntime), reporting the result to the series. */
  startCampaignMatch: (opts: {
    special: boolean
    timeLimit: number
    loadout: SpecialCardId[]
    aiLoadout: SpecialCardId[]
    boss: BossRuntime
    onMatchEnd: (winnerIsMe: boolean) => void
    /** the sub-stage id + pre-match series state — for the local snapshot/reconcile (§3.7) */
    subId?: string
    series?: SeriesState
  }) => void
  /** Resume a LOCAL match from a sessionStorage snapshot on boot (§3.7). Sets engine
   *  + all match fields; the caller re-wires onMatchEnd / campaign series. */
  restoreLocal: (snap: LocalSnapshot) => void
  /** 賽事精華(§6):append 一步棋譜。內部自守門 —— 只有廣播端(casual/online host)真的記,
   *  guest / 打電腦 / 主線是 no-op。由各動作點(submitPick/placeAt/特殊牌 + netgame guest special)呼叫。 */
  recordMove: (m: Move) => void
  /** free-match bot: start one LOCAL match vs a boss, dressed as a matched player.
   *  Counts as PvP (win tally + reward) via the casualFoe flag at match end. */
  startCasualBotMatch: (opts: {
    special: boolean
    timeLimit: number
    loadout: SpecialCardId[]
    aiLoadout: SpecialCardId[]
    boss: BossRuntime
    foe: { name: string; avatarId: string; botId?: string }
    /** 限定房快配人機:進配對那一刻決定的玩法 */
    limitedMode?: LimitedMode | null
  }) => void
  finishCoinToss: () => void
  finishCoinTossOnline: () => void
  reset: () => void
  /** 觀戰(§4.3):灌入串流的全開 engine + 雙方身分 + 即時附加狀態(推牌/排序/特殊牌通知)。 */
  applySpectate: (engine: GameState, info: SpectateInfo, live?: SpecExtras | null) => void
  /** 離開觀戰 → 清空,回到無對局狀態。 */
  exitSpectate: () => void
  // ---- 回放播放器(§6.4) ----
  /** 載入一場回放:灌 frames + 從第 0 幀開始自動播。 */
  startReplay: (frames: ReplayFrame[], info: SpectateInfo) => void
  /** 跳到第 step 幀(預設順便暫停);拖進度/上下步用。 */
  replaySeek: (step: number, pause?: boolean) => void
  /** 上一步/下一步(±1,暫停)。 */
  replayStepBy: (d: number) => void
  /** 播放/暫停切換(在最後一幀按=從頭重播)。 */
  replayToggle: () => void
  /** 設倍速(常駐、不影響播放狀態)。 */
  replaySetSpeed: (s: 1 | 2) => void
  /** 播放計時器每 tick 呼叫:前進一幀,到底自動停。 */
  replayAdvance: () => void
  /** Phase C:收到一則彈幕 → append(裁切上限)。 */
  feedDanmaku: (m: DanmakuMsg) => void
  /** Phase C:綁定/解除彈幕送出器(SpectatorGame 於 join/離場時呼叫)。 */
  setSpectateSend: (fn: ((text: string) => void) | null) => void
  /** Phase C:設定本觀眾顯示名(joinSpectate 解析出訪客/顯示名後回呼)。 */
  setSpectateMyName: (name: string) => void
  /** #5:更新觀戰人數(SpectatorGame 收到 liveIndex 時)。 */
  setSpectateWatchers: (n: number) => void
  nextGame: () => void
  startOnlineHost: (o: Omit<OnlineInfo, 'role'>, special?: boolean, timeLimit?: number, loadout?: SpecialCardId[], limitedMode?: LimitedMode | null) => void
  startOnlineGuest: (o: Omit<OnlineInfo, 'role'>, reconnect?: boolean, special?: boolean, timeLimit?: number, loadout?: SpecialCardId[], limitedMode?: LimitedMode | null) => void
  restoreOnlineHost: (o: Omit<OnlineInfo, 'role'>, snap: HostSnapshot) => void
  setFoeWantsRematch: (v: boolean) => void
  applyGuestView: (v: { engine: GameState; foeSel: LiveSel | null }) => void
  leaveOnline: () => void
  /** Record a 中離 result for an online match (iWon = opponent left/timed-out).
   *  No-op unless the match actually started and hasn't ended (開局前不計). Call
   *  right before leaveOnline. `silent` = I only learned I won by leaving myself
   *  (斷線提早離開)→ tally + rewards but NO 勝利音. Returns whether it tallied. */
  forfeitOnline: (iWon: boolean, opts?: { silent?: boolean }) => boolean
  /** Record a 中離 loss for a LOCAL match (casual 人機 → pvp 敗 + 人機得勝 + 釋放租借;
   *  一般 AI → solo 敗). Call right before reset()/go('menu'). No-op if not dealt. */
  forfeitLocal: () => void
  rematchStart: () => void
  agreeRematch: () => void

  // live selection (情報戰)
  emitLive: () => void
  setFoeLive: (s: LiveSel | null) => void

  // showdown ack (online)
  hostGuestContinue: () => void

  // hand / pick
  toggleCard: (id: string) => void
  clearSelection: () => void
  openConfirm: () => void
  cancelConfirm: () => void
  confirmPick: () => void

  // place
  placeAt: (slot: number) => void
  doDraw: () => void

  // showdown / magnifier
  dismissShowdown: () => void
  openMagnifier: (side: PlayerId, slot: number) => void
  closeMagnifier: () => void

  // sort
  toggleSortMode: () => void
  toggleSortDir: () => void

  // special cards (Phase C)
  confirmLoadout: (ids: SpecialCardId[]) => void
  /** online B barrier: both sides confirmed → advance to the coin toss */
  setLoadoutReady: () => void
  /** online pause (Stage C): apply synced state / toggle my pause */
  applyPause: (p: PauseState) => void
  togglePauseOnline: () => void
  /** local(單機/快配)暫停切換/設定(移出 GameBoard,供廣播給觀戰,#6)。 */
  toggleLocalPause: () => void
  setLocalPause: (p: boolean) => void
  /** sticker: broadcast mine to the opponent (online); apply one they sent */
  sendEmote: (id: string) => void
  applyEmote: (e: EmoteMsg) => void
  /** 貼圖:記一張要廣播給觀戰的(本端送出;#6)。也負責 online 的 sendEmote。 */
  broadcastMyEmote: (id: string) => void
  /** #8:設定/清除本端廣播的觀戰 code(廣播端訂 danmaku/notice 用)。 */
  setBroadcastCode: (code: string | null) => void
  /** #8:切換「觀眾彈幕」開關。 */
  toggleSpectatorDanmaku: () => void
  /** briefly show a message in the center status area (5s), then revert */
  /** 狀態列短暫提示;ms 預設 3 秒(爆破的「炸掉了 ♠K」用 EXPLODE_NOTICE_MS 多停一下) */
  flashStatus: (msg: string, ms?: number) => void
  /** guest: show a peek/spy result pushed from the host's private info channel */
  showSpecialInfo: (info: SpecialInfo) => void
  openSpecialTray: () => void
  closeSpecialTray: () => void
  /** pick one of the carried cards: target-needing → targeting; info → resolve now */
  chooseSpecial: (id: SpecialCardId) => void
  /** apply a target-needing card: 偷天換日點一張就生效;花色卡點選 / 取消 1~2 張(按確定才生效) */
  activateSpecialTarget: (cardId: string) => void
  /** 花色卡:用已點的 1~2 張生效 */
  confirmSpecialTarget: () => void
  /** 指定型特殊卡真的生效(偷天換日 1 張 / 花色卡 1~2 張) */
  applySpecialTargets: (ids: string[]) => void
  cancelSpecialTarget: () => void
  /** 強迫更新選好對象(self = 洗自己,只有第一手可以);null = 取消 */
  resolveRefresh: (self: boolean | null) => void
  closeSpecialInfo: () => void

  /** single-player: AI opponent may activate one carried special before its
   *  pick (#13). Applies the effect to the engine; returns true if it acted. */
  aiMaybeSpecial: () => boolean

  /** per-turn timer ran out on my turn → auto-play a legal move (#9, single-player) */
  timeoutAutoPlay: () => void

  // engine internals
  submitPick: (ids: string[]) => void
  applyEngine: (next: GameState) => void
}

export const useGameStore = create<GameStore>((set, get) => ({
  mode: 'ai',
  me: 'p1',
  engine: null,
  status: 'coinToss',
  coinFirstPicker: null,
  spectate: null,
  replay: false,
  replayFrames: [],
  replayStep: 0,
  replayPlaying: false,
  replaySpeed: 1,
  spectateLive: null,
  spectateDanmaku: [],
  spectateSend: null,
  spectateMyName: '',
  spectateWatchers: 0,
  specFx: null,
  refreshFx: null,
  explodeFx: null,
  deathEyeFx: null,
  cardFx: null,

  selected: [],
  confirm: null,
  showdownOpen: false,
  endOpen: false,
  magnifier: null,
  sortMode: 'rank',
  sortDir: 'asc',
  foeSelection: null,
  special: false,
  limitedMode: null,
  loadout: [],
  aiLoadout: [],
  aiBoss: null,
  aiForcedPick: null,
  casualFoe: null,
  campaignSubId: null,
  campaignSeries: null,
  localMatchId: null,
  moveLog: [],
  onMatchEnd: null,
  loadoutReady: false,
  loadoutWaiting: false,
  specialTrayOpen: false,
  specialTargeting: null, specialPicks: [], refreshChoice: false,
  specialInfo: null,
  timeLimit: 50,
  onlinePause: { active: false },
  localPause: false,
  incomingEmote: null,
  specEmote: null,
  broadcastCode: null,
  broadcastWatchers: 0,
  showSpectatorDanmaku: true, // #8:預設開(使用者要求,方便測)
  statusOverride: null,
  online: null,
  foeSelForGuest: null,
  foeLive: null,
  guestAckSlot: null,
  acks: { p1: false, p2: false },
  rematchPending: false,
  foeWantsRematch: false,

  startSinglePlayer: (special = false, loadout = [], ready = false, timeLimit = 50, limitedMode = null) => {
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    const fire = usesSpecials(limitedMode)
    if (fire) special = true // 火力全開 = 限定房裡唯一有特殊卡的玩法
    const fireBrain = fire ? fireComputerBrain() : null
    set({
      mode: 'ai',
      limitedMode,
      timeLimit,
      me: 'p1',
      engine: null,
      status: 'coinToss',
      coinFirstPicker: firstPicker,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      sortMode: 'rank',
      sortDir: 'asc',
      special,
      loadout,
      aiLoadout: fireBrain ? fireLoadout(fireBrain.main, Math.random, myFirePool()) : special ? vsComputerLoadout() : [],
      aiBoss: fireBrain,
      aiForcedPick: null,
      casualFoe: null,
      campaignSubId: null,
      campaignSeries: null,
      localMatchId: null,
      onMatchEnd: null,
      // Normal room never shows the pre-match pick; a special room shows it once
      // per fresh game (rematch passes ready=true to reuse the same loadout).
      loadoutReady: special ? ready : true,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  startCampaignMatch: ({ special, timeLimit, loadout, aiLoadout, boss, onMatchEnd, subId, series }) => {
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    set({
      mode: 'ai',
      limitedMode: null, // 主線永遠沒有限定房
      timeLimit,
      me: 'p1',
      engine: null,
      status: 'coinToss',
      coinFirstPicker: firstPicker,
      campaignSubId: subId ?? null,
      campaignSeries: series ?? null,
      localMatchId: null,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      sortMode: 'rank',
      sortDir: 'asc',
      special,
      loadout,
      aiLoadout,
      aiBoss: boss,
      casualFoe: null,
      onMatchEnd,
      // special room → show the pre-match pick (B) each match; normal → skip.
      loadoutReady: !special,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  startCasualBotMatch: ({ special, timeLimit, loadout, aiLoadout, boss, foe, limitedMode = null }) => {
    // 防重開局:已在對局中(playing、未結束)就忽略。配對 race(bot timer 重觸發 / 真人插隊與人機
    // 同時落地 / persona 忙的 3s 重試)可能二度呼叫 → 會把進行中的對局整個重開+重發牌+多開廣播
    // (使用者回報「打到一半被重發牌」+ 殘留假 live 卡)。rematch 是在對局結束(phase==='ended')後才開,故放行。
    const cur = get()
    if (cur.status === 'playing' && cur.engine && cur.engine.phase !== 'ended') return
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    // 火力全開:有特殊卡;電腦照這局抽到的打法帶 5 張(重開一局打法重抽 → 帶卡也重抽)
    const fire = usesSpecials(limitedMode)
    if (fire) {
      special = true
      aiLoadout = fireLoadout(boss.main, Math.random, myFirePool())
    }
    set({
      mode: 'ai',
      limitedMode,
      timeLimit,
      me: 'p1',
      engine: null,
      status: 'coinToss',
      coinFirstPicker: firstPicker,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      sortMode: 'rank',
      sortDir: 'asc',
      special,
      loadout,
      aiLoadout,
      aiBoss: boss,
      aiForcedPick: null,
      casualFoe: foe, // shown as the opponent + makes the match count as PvP
      campaignSubId: null,
      campaignSeries: null,
      localMatchId: null,
      onMatchEnd: null, // reward/tally handled by recordMatchStat(pvp) via casualFoe
      loadoutReady: !special,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  finishCoinToss: () => {
    // 防重發牌:已在對局中(擲硬幣→playing、已發牌)就不要再 createGame。CoinToss 的 onDone
    // 若因 re-mount/重觸發被叫第二次、或配對 race 二度進來 → 會把整局重發+多開一個廣播(殘留假
    // live 卡、觀戰看不到結束)。冪等擋掉。(rematch 走 startCasualBotMatch 會先把 status 歸 coinToss。)
    if (get().status === 'playing' && get().engine) return
    const first = get().coinFirstPicker ?? 'p1'
    const engine = createGame(randomSeed(), first, 'p2', get().limitedMode)
    set({ engine, status: 'playing', incomingEmote: null, specEmote: null, specFx: null, refreshFx: null, explodeFx: null, deathEyeFx: null, cardFx: null, localPause: false, localMatchId: newLocalMatchId(), moveLog: [] }) // 清掉上一局殘留的貼圖/特殊牌通知/暫停;§6 新局重置棋譜
    sfx.deal() // 開局發牌
    persistLocalMatch(get()) // §3.7 本地局:發牌即存快照+marker(online 為 no-op)
    const foe = get().casualFoe
    if (foe) beginCasualBroadcast(foe, engine) // §4.2 快速配對人機局 → 開始廣播(可被觀戰)
  },

  reset: () => {
    void releaseLeasedBot() // leaving a casual match → free the leased persona (§3.3)
    _bcast?.stop() // §5.4 leaving → tear down the Live/spectate nodes (unless已 ended,則留 24h)
    _bcast = null
    clearLocalMatch() // §3.7 leaving → drop the local snapshot/marker
    set({ engine: null, status: 'coinToss', selected: [], confirm: null, showdownOpen: false, endOpen: false, magnifier: null, specFx: null, refreshFx: null, explodeFx: null, deathEyeFx: null, cardFx: null, spectateLive: null, broadcastCode: null, broadcastWatchers: 0, specEmote: null, localPause: false })
  },

  applySpectate: (engine, info, live) => {
    // 觀戰:灌入串流來的全開 engine + 雙方身分 + 即時附加狀態。me='p1' → GameBoard 下=p1(廣播端/
    // host)、上=p2(對手)(使用者要 host 在下)。online/casualFoe 清空走單機分支;AI/timer/操作
    // 由 GameBoard 的 spectate gate 擋掉。不動 magnifier(觀戰開放大鏡看牌,牌局更新不該關掉)。
    set({ spectate: info, spectateLive: live ?? null, engine, me: 'p1', mode: 'ai', online: null, casualFoe: null })
  },
  exitSpectate: () => set({ spectate: null, replay: false, replayFrames: [], replayStep: 0, replayPlaying: false, replaySpeed: 1, spectateLive: null, spectateDanmaku: [], spectateSend: null, spectateMyName: '', spectateWatchers: 0, engine: null, magnifier: null, showdownOpen: false }),

  // ---- 回放播放器(§6.4) ----
  startReplay: (frames, info) => {
    const first = frames[0]?.state
    if (!first) return
    set({ replay: true, replayFrames: frames, replayStep: 0, replayPlaying: true, replaySpeed: 1 })
    get().applySpectate(first, info) // 灌第 0 幀(applySpectate 不動 replay 旗標)
    playFrameSound(frames[0]) // §10:開局發牌聲
  },
  replaySeek: (step, pause = true) => {
    const { replayFrames } = get()
    if (!replayFrames.length) return
    const s = Math.max(0, Math.min(step, replayFrames.length - 1))
    set({ replayStep: s, engine: replayFrames[s].state, ...(pause ? { replayPlaying: false } : {}) })
  },
  replayStepBy: (d) => {
    const { replayStep, replayFrames } = get()
    const target = Math.max(0, Math.min(replayStep + d, replayFrames.length - 1))
    get().replaySeek(target, true)
    if (d > 0 && target !== replayStep) playFrameSound(replayFrames[target]) // §10:只有「下一步」放聲,上一步/拖拉靜音
  },
  replayToggle: () => {
    const { replayPlaying, replayStep, replayFrames } = get()
    if (!replayPlaying && replayStep >= replayFrames.length - 1) {
      // 在最後一幀按播放 → 從頭重播
      set({ replayStep: 0, engine: replayFrames[0].state, replayPlaying: true })
    } else {
      set({ replayPlaying: !replayPlaying })
    }
  },
  replaySetSpeed: (s) => set({ replaySpeed: s }),
  replayAdvance: () => {
    const { replayFrames, replayStep, replayPlaying } = get()
    if (!replayPlaying) return
    const next = replayStep + 1
    if (next > replayFrames.length - 1) {
      set({ replayPlaying: false })
      return
    }
    set({ replayStep: next, engine: replayFrames[next].state })
    playFrameSound(replayFrames[next]) // §10:自動播前進放聲
  },
  feedDanmaku: (m) => set((s) => ({ spectateDanmaku: [...s.spectateDanmaku, m].slice(-40) })),
  setSpectateSend: (fn) => set({ spectateSend: fn }),
  setSpectateMyName: (name) => set({ spectateMyName: name }),
  setSpectateWatchers: (n) => set({ spectateWatchers: n }),

  restoreLocal: (snap) => {
    set({
      mode: 'ai',
      limitedMode: snap.engine.mode ?? null,
      timeLimit: snap.timeLimit,
      me: snap.me,
      engine: snap.engine,
      status: 'playing',
      coinFirstPicker: snap.coinFirstPicker,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: snap.engine.phase === 'ended',
      magnifier: null,
      foeSelection: null,
      sortMode: 'rank',
      sortDir: 'asc',
      special: snap.special,
      loadout: snap.loadout,
      aiLoadout: snap.aiLoadout,
      aiBoss: snap.aiBoss,
      casualFoe: snap.casualFoe,
      campaignSubId: snap.subId ?? null,
      campaignSeries: snap.series ?? null,
      localMatchId: snap.matchId,
      moveLog: snap.moveLog ?? [], // §6:接回重整前的棋譜,續玩到自然結束才有完整回放
      onMatchEnd: null, // campaign 由 localResume 於還原 series 後重接
      loadoutReady: true, // 已在對局中,不再顯示賽前選牌
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
      incomingEmote: null,
    })
    // §4.2 重整續玩 casual 局 → 重新開播(前一分頁的 onDisconnect 已清掉舊 liveIndex)。
    if (snap.casualFoe && snap.engine.phase !== 'ended') beginCasualBroadcast(snap.casualFoe, snap.engine)
  },

  recordMove: (m) => {
    // 只有「廣播端」(=p1:casual 本機玩家 / online host)才錄棋譜;guest 由 host 錄、
    // 打電腦/主線不入 replays(§6.1)。守門集中在這 → 各呼叫點無腦呼叫即可。
    const { casualFoe, online, me } = get()
    if (me !== 'p1' || !(casualFoe || online?.role === 'host')) return
    set({ moveLog: [...get().moveLog, m] })
  },

  nextGame: () => {
    // Rematch: a special room STILL shows the pre-match pick (after the VS
    // intro), but pre-filled with LAST match's loadout — not the profile
    // default (that only seeds the very first match). ready=false → B shows;
    // startSinglePlayer seeds `loadout` with the carried-over selection.
    const { special, loadout, timeLimit, casualFoe, aiBoss, aiLoadout, limitedMode } = get()
    // Free-match rematch: same opponent (fresh main-style roll), still counts as PvP.
    if (casualFoe && aiBoss) {
      get().startCasualBotMatch({
        special,
        timeLimit,
        loadout,
        aiLoadout,
        boss: { profile: aiBoss.profile, main: rollMain(aiBoss.profile), execution: aiBoss.execution },
        foe: casualFoe,
        limitedMode, // 跨日換玩法 = 步驟 5 才做;目前照原玩法再來一局
      })
      return
    }
    get().startSinglePlayer(special, loadout, false, timeLimit, limitedMode)
  },

  // ----- Online (Phase 2 / 3) -----
  // Host owns the engine and runs it locally (like single-player but the
  // opponent's moves arrive as intents instead of from the AI). Both sides play
  // the coin-toss ritual off the same randomised first picker.
  startOnlineHost: (o, special = false, timeLimit = 50, loadout = [], limitedMode = null) => {
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    // Online: a same-type simultaneous win / board-full coin tie goes to the host (p1).
    const engine = createGame(randomSeed(), firstPicker, 'p1', limitedMode)
    set({
      mode: 'host',
      limitedMode,
      online: { ...o, role: 'host' },
      me: 'p1',
      engine,
      status: 'coinToss',
      coinFirstPicker: firstPicker,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      foeSelForGuest: null,
      foeLive: null,
      guestAckSlot: null,
      acks: { p1: false, p2: false },
      rematchPending: false,
      foeWantsRematch: false,
      casualFoe: null,
      aiBoss: null,
      sortMode: 'rank',
      sortDir: 'asc',
      // Carry room config; a special room shows the pre-match pick B (both must
      // confirm before the coin) — normal room skips it.
      special,
      timeLimit,
      loadout,
      loadoutReady: !special,
      loadoutWaiting: false,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  // Guest holds no engine of its own — it renders whatever the host syncs and
  // sends intents for its moves. On reconnect (mid-game) skip the coin toss.
  startOnlineGuest: (o, reconnect = false, special = false, timeLimit = 50, loadout = [], limitedMode = null) => {
    set({
      mode: 'guest',
      limitedMode,
      online: { ...o, role: 'guest' },
      me: 'p2',
      engine: null,
      status: reconnect ? 'playing' : 'coinToss',
      coinFirstPicker: null,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      foeSelForGuest: null,
      foeLive: null,
      guestAckSlot: null,
      acks: { p1: false, p2: false },
      rematchPending: false,
      foeWantsRematch: false,
      casualFoe: null,
      aiBoss: null,
      sortMode: 'rank',
      sortDir: 'asc',
      // Carry room config; special room shows B (reconnect skips it — mid-game).
      special,
      timeLimit,
      loadout,
      loadoutReady: !special || reconnect,
      loadoutWaiting: false,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  // Host reconnect: restore the authoritative engine from the local snapshot and
  // resume — no reshuffle, no coin toss (already past it).
  restoreOnlineHost: (o, snap) => {
    set({
      mode: 'host',
      limitedMode: snap.engine.mode ?? null,
      online: { ...o, role: 'host' },
      me: 'p1',
      engine: snap.engine,
      status: 'playing',
      coinFirstPicker: snap.coinFirstPicker,
      selected: [],
      confirm: null,
      showdownOpen: snap.engine.phase === 'showdown',
      endOpen: snap.engine.phase === 'ended',
      magnifier: null,
      foeSelection: null,
      foeSelForGuest: snap.foeSelForGuest ?? null,
      foeLive: null,
      guestAckSlot: null,
      acks: { p1: false, p2: false },
      rematchPending: false,
      foeWantsRematch: false,
      sortMode: 'rank',
      sortDir: 'asc',
      // Restore the room config so the special-card button + timer survive a
      // reload; we're mid-game so the pre-match pick B is already done.
      special: snap.special,
      loadout: snap.loadout,
      timeLimit: snap.timeLimit,
      moveLog: snap.moveLog ?? [], // §6:接回 host 重整前的棋譜
      loadoutReady: true,
      loadoutWaiting: false,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  setFoeWantsRematch: (v) => set({ foeWantsRematch: v }),

  finishCoinTossOnline: () => {
    if (get().status === 'playing') return // 防重觸發:已 playing 再叫一次會把 moveLog 洗掉(棋譜不全)
    set({ status: 'playing', incomingEmote: null, moveLog: [] }) // 清掉上一局殘留的貼圖;§6 新局(含 rematch)重置棋譜
    const code = get().online?.code
    if (code) setOpenMatch(code) // 發牌即記為進行中(host 端;關分頁後補判該敗)
    sfx.deal() // 開局發牌
  },

  applyGuestView: (v) => {
    const prev = get()
    const engine = v.engine
    // A fresh engine after we'd already ended = the host started a rematch.
    const newGame = prev.endOpen && engine.winner === null && engine.phase !== 'ended'
    if (newGame && prev.online?.code) unmarkMatchSettled(prev.online.code) // 再玩一場 → 新一場的結果要能記
    let showdownOpen = false
    if (engine.phase === 'showdown' && engine.lastShowdown) {
      showdownOpen = prev.guestAckSlot !== engine.lastShowdown.slot
    }
    const endOpen = engine.phase === 'ended'
    // one-shot sounds on transitions
    if (showdownOpen && !prev.showdownOpen) {
      // 對決撞擊音(riser-hit,impact ~0.6s)雙方都播;0.8s 後(撞擊落定)贏家(含平手)
      // 接「搶金幣成功」、輸家接「搶金幣失敗」。
      sfx.showdown()
      const iWon = engine.lastShowdown?.winner === prev.me || engine.lastShowdown?.winner === 'both'
      setTimeout(() => (iWon ? sfx.coinWin() : sfx.coinFail()), 400)
      reportShowdownDuel(engine) // 同花順 vs 同花順 → 狹路相逢
    }
    if (endOpen && !prev.endOpen) {
      achObserve(engine, prev.me) // 結算前先讓成就追蹤看到結束的盤面(下面才 set engine)
      const won = engine.winner === prev.me
      won ? sfx.win() : sfx.lose()
      useAchievementStore.getState().hold(700) // 勝負音效先站穩,1.8s 後才放行鑽石/成就佇列
      const code = get().online?.code // guest side of online → pvp 戰績(以房號去重)
      if (code) settleOnlineResult(code, won)
    }
    // #8: 已發牌(status='playing')才記為進行中。⚠️ guest 在擲硬幣/賽前選牌階段就會收到
    // host 的初始 game-view,那時 status 還是 'coinToss' → 不可記 openMatch(否則賽前關分頁誤判敗)。
    if (get().status === 'playing') trackOpenMatch(get().online?.code, engine)
    // 放牌/補牌音:host 在權威路徑(placeAt/doDraw)發聲,但 guest 只拿到鏡像 engine,
    // 這兩個聲音原本從不觸發(#6:玩家誤以為是手機問題,其實是「當 guest 沒聲」)。
    // 從前後 engine 差異補放:格子多了牌=放牌(雙方放牌都響,同 host);我的手牌變多=我補牌。
    const prevEng = prev.engine
    if (prevEng && !newGame) {
      const slotCount = (e: typeof engine) => e.slots.reduce((n, s) => n + s.p1.length + s.p2.length, 0)
      if (slotCount(engine) > slotCount(prevEng)) sfx.place()
      const myGrew = engine.hands[prev.me].length - prevEng.hands[prev.me].length
      if (myGrew > 0 && engine.phase !== 'ended') sfx.draw(myGrew) // 換牌(偷天換日/花色)張數不變 → 只有真補牌才響
    }
    // foeSelection = the submitted pick (place phase); the LIVE preview during a
    // pick lives in foeLive and is set by the live listener — don't clobber it.
    // Drop any selected card that's no longer in my hand (e.g. after the host
    // applied my swap) so the 送出 count stays correct.
    const myIds = new Set(engine.hands[prev.me].map((c) => c.id))
    set({
      engine,
      foeSelection: v.foeSel,
      showdownOpen,
      endOpen,
      coinFirstPicker: engine.firstPicker,
      selected: prev.selected.filter((id) => myIds.has(id)),
      ...(newGame
        ? {
            status: 'coinToss',
            endOpen: false,
            showdownOpen: false,
            rematchPending: false,
            foeWantsRematch: false,
            guestAckSlot: null,
            foeLive: null,
            // Special rematch → show B again (carry my loadout); normal → skip.
            loadoutReady: !prev.special,
            loadoutWaiting: false,
            specialTrayOpen: false,
            specialTargeting: null, specialPicks: [], refreshChoice: false,
            specialInfo: null,
          }
        : {}),
    })
  },

  leaveOnline: () => {
    const { online } = get()
    online?.teardown?.()
    set({
      online: null,
      broadcastCode: null,
      broadcastWatchers: 0,
      specEmote: null,
      engine: null,
      status: 'coinToss',
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      foeSelForGuest: null,
      foeLive: null,
      guestAckSlot: null,
      acks: { p1: false, p2: false },
      rematchPending: false,
      foeWantsRematch: false,
    })
  },

  forfeitOnline: (iWon, opts) => {
    const { online, engine, status } = get()
    // 判定線 = 「已發牌」(status='playing' 且未結束)。⚠️ 用 status 而非「engine 存在」:
    // host 在擲硬幣階段 engine 就已存在,只看 engine 會在發牌前就判定(刷牌洞的反面)。
    if (!online || status !== 'playing' || !engine || engine.phase === 'ended') return false
    if (isMatchSettled(online.code)) return false // 這一局已結算過 → 不重複計(#8 防呆)
    // 判我勝時補勝利音(中離/等滿斷線不走正常 ended,原本無聲)+ 讓勝利音先站穩再放行
    // 💎 佇列。但 silent(我自己提早離開才知道贏)→ 不放勝利音,獎勵在主畫面直接跑。
    if (iWon && !opts?.silent) {
      sfx.win()
      useAchievementStore.getState().hold(700)
    }
    markMatchSettled(online.code)
    clearOpenMatch()
    // 「完成快速配對」:對手中離我勝才算;我自己離開不算
    void usePlatformStore.getState().recordMatchResult('pvp', iWon, { quick: iWon && isQuickRoom() })
    return true
  },

  forfeitLocal: () => {
    const { engine, casualFoe, localMatchId, status } = get()
    if (status !== 'playing' || !engine || engine.phase === 'ended') return // 未發牌/已結束 → 不計
    if (casualFoe) {
      // 快速配對人機:算 pvp 敗;人機 games+1 且得勝;釋放租借。
      recordMatchStat(true, false, false) // 自己中離 → 不算「完成快速配對」
      if (casualFoe.botId) void recordBotResult(casualFoe.botId, false)
      // §6:中離手動離開 → 這場的棋譜(記到離開那步)進「我的賽事」(不進精華),winner=對手。
      _bcast?.abandon('p2')
      // §5:中離也讓觀戰的 Live 卡翻「已結束・對手(p2/人機)獲勝」,而非直接收攤 → 觀戰者看得到勝方、
      //     被導回主畫面(reset 的 _bcast.stop() 會因已 ended 而不移除卡)。
      _bcast?.end('p2')
    } else {
      // 建立房打電腦(單機 AI):算 solo 敗。
      recordMatchStat(false, false)
    }
    void releaseLeasedBot()
    if (localMatchId) markMatchSettled(localMatchId) // 去重:關分頁的次啟動補判不再重計
    clearLocalMatch()
  },

  rematchStart: () => {
    const { online, special, loadout } = get()
    if (!online) return
    unmarkMatchSettled(online.code) // 同房號的新一場 → 這場的結果要能記(以前被上一場的結算標記擋掉)
    const firstPicker: PlayerId = Math.random() < 0.5 ? 'p1' : 'p2'
    // Online rematch is host-run too → host (p1) wins ties.
    const engine = createGame(randomSeed(), firstPicker, 'p1', get().limitedMode)
    set({
      engine,
      status: 'coinToss',
      coinFirstPicker: firstPicker,
      selected: [],
      confirm: null,
      showdownOpen: false,
      endOpen: false,
      magnifier: null,
      foeSelection: null,
      foeSelForGuest: null,
      foeLive: null,
      guestAckSlot: null,
      acks: { p1: false, p2: false },
      rematchPending: false,
      foeWantsRematch: false,
      sortMode: 'rank',
      sortDir: 'asc',
      // Special rematch → show B again, pre-filled with last match's loadout.
      loadout,
      loadoutReady: !special,
      loadoutWaiting: false,
      specialTrayOpen: false,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      specialInfo: null,
    })
  },

  agreeRematch: () => {
    const { online } = get()
    if (!online) return
    set({ rematchPending: true })
    online.sendRematch()
  },

  emitLive: () => {
    const { engine, me, selected, sortMode, sortDir, online } = get()
    if (!online || !engine) return
    if (!(engine.phase === 'pick' && engine.turn === me)) return
    // 限定房:對手只看得到張數 → 送隨機位置(§7)
    if (hidesPushPos(engine.mode)) return online.sendLive(fakeSel(pickKey(engine, me), engine.hands[me].length, selected))
    const ordered = sortHand(engine.hands[me], sortMode, sortDir)
    const idSet = new Set(selected)
    const idx = ordered.map((c, i) => (idSet.has(c.id) ? i : -1)).filter((i) => i >= 0)
    // Empty selection → clear the live node (null). Never write an empty array:
    // RTDB drops empty arrays, so the peer would read {total} with idx undefined.
    online.sendLive(idx.length ? { total: ordered.length, idx } : null)
  },

  setFoeLive: (s) => set({ foeLive: s }),

  hostGuestContinue: () => {
    const { engine } = get()
    if (!engine || engine.phase !== 'showdown') return
    const acks = { ...get().acks, p2: true }
    set({ acks })
    if (acks.p1) get().applyEngine(resolveShowdown(engine))
  },

  toggleCard: (id) => {
    const { engine, me, selected } = get()
    if (!engine || engine.phase !== 'pick' || engine.turn !== me) return
    if (selected.includes(id)) {
      set({ selected: selected.filter((x) => x !== id) })
      sfx.select()
    } else {
      if (selected.length >= 5) return
      // 限定房每格最多 2 張鬼牌(LIMITED-ROOM-SPEC §4.0):第 3 張選不起來
      const cap = jokerCapOf(engine.mode)
      if (cap !== null && engine.hands[me].some((c) => c.id === id && isJoker(c))) {
        const picked = engine.hands[me].filter((c) => selected.includes(c.id) && isJoker(c)).length
        if (picked >= cap) {
          useToastStore.getState().show(`每格最多 ${cap} 張鬼牌`)
          return
        }
      }
      set({ selected: [...selected, id] })
      sfx.select()
    }
    get().emitLive() // 情報戰: broadcast my live selection (throttled downstream)
    pushCasualExtras() // §推牌:casual 局把我的推牌即時鏡射給觀戰
  },

  clearSelection: () => {
    set({ selected: [] })
    pushCasualExtras()
  },

  openConfirm: () => {
    const { engine, me, selected } = get()
    if (!engine || selected.length === 0) return
    const cards = engine.hands[me].filter((c) => selected.includes(c.id))
    set({ confirm: { cards, name: evaluate(cards).name } })
    sfx.click()
  },

  cancelConfirm: () => set({ confirm: null }),

  confirmPick: () => {
    const { selected, online, engine, sortMode, sortDir, me } = get()
    // 牌型成就:我送出這疊的當下就判定(送出即彈,不等結算)。
    if (engine) reportPickHandType(engine, me, selected)
    // Pushed-out positions in MY current sorted order, so the opponent's view
    // matches the live preview exactly (no jump on submit).
    let sortedSel: LiveSel | null = null
    if (engine && hidesPushPos(engine.mode)) {
      sortedSel = fakeSel(pickKey(engine, me), engine.hands[me].length, selected) // 限定房:跟推牌預覽同一組假位置
    } else if (engine) {
      const ordered = sortHand(engine.hands[me], sortMode, sortDir)
      const idSet = new Set(selected)
      const idx = ordered.map((c, i) => (idSet.has(c.id) ? i : -1)).filter((i) => i >= 0)
      sortedSel = { total: ordered.length, idx }
    }
    if (online?.role === 'guest') {
      online.send({ type: 'pick', ids: selected, sel: sortedSel ?? undefined })
      online.sendLive(null)
      set({ confirm: null, selected: [] })
      return
    }
    if (online?.role === 'host') {
      set({ foeSelForGuest: sortedSel })
      online.sendLive(null)
    }
    get().submitPick(selected)
    set({ confirm: null, selected: [] })
    pushCasualExtras() // §推牌:送出後清掉推牌狀態
  },

  submitPick: (ids) => {
    const { engine, me } = get()
    if (!engine) return
    const picker = engine.turn
    // 限定房每格最多 2 張鬼牌:房主收到對手(舊版 / 作弊)超過上限的出牌就不收(§4.0)
    const cap = jokerCapOf(engine.mode)
    if (cap !== null && engine.hands[picker].filter((c) => ids.includes(c.id) && isJoker(c)).length > cap) {
      console.warn('pick rejected: too many jokers')
      return
    }
    try {
      // If the opponent (not me) is picking, record which cards were pulled so
      // the UI can push them out at their real positions until I place them.
      let foeSelection = get().foeSelection
      if (picker !== me) {
        const order = engine.hands[picker]
        const idSet = new Set(ids)
        const idx = order.map((c, i) => (idSet.has(c.id) ? i : -1)).filter((i) => i >= 0)
        // 限定房:對手只看得到張數(§7)→ 電腦出的牌也用隨機位置
        foeSelection = hidesPushPos(engine.mode) ? fakeSel(pickKey(engine, picker), order.length, ids) : { total: order.length, idx }
      }
      const next = applyPick(engine, picker, ids)
      // 送出本身是按鈕 click(已在 UI 觸發);牌的落地聲由對手放牌(placeAt→place)收尾,
      // 這裡不再額外發音。
      set({ foeSelection })
      get().recordMove({ t: 'pick', by: picker, ids }) // §6 棋譜
      get().applyEngine(next)
    } catch (e) {
      console.warn('pick rejected', e)
    }
  },

  placeAt: (slot) => {
    const { engine, online } = get()
    if (!engine) return
    if (online?.role === 'guest') {
      online.send({ type: 'place', slot })
      return
    }
    if (!engine.pendingPick) return
    const placer = otherPlayer(engine.pendingPick.by)
    try {
      const next = applyPlace(engine, placer, slot)
      sfx.place()
      set({ foeSelection: null })
      get().recordMove({ t: 'place', by: placer, slot }) // §6 棋譜
      get().applyEngine(next)
    } catch (e) {
      console.warn('place rejected', e)
    }
  },

  doDraw: () => {
    const { engine } = get()
    if (!engine || engine.phase !== 'draw') return
    const drawer = engine.postPicker
    const next = applyDraw(engine)
    // 補牌:只有「我」補牌時放聲(補幾張放幾聲 card-slide);對手補牌不出聲。
    if (drawer && drawer === get().me) {
      const n = next.hands[drawer].length - engine.hands[drawer].length
      if (n > 0) sfx.draw(n)
    }
    get().applyEngine(next)
  },

  applyEngine: (next) => {
    set({ engine: next })
    if (get().status === 'playing') trackOpenMatch(get().online?.code, next) // #8: 已發牌才記
    persistLocalMatch(get()) // §3.7 本地局每步更新快照(online/已結束為 no-op)
    _bcast?.onEngine(next) // §4.2 casual 局:每步鏡射全開視角給觀眾(有觀眾時才真寫)
    if (next.phase === 'showdown') {
      // new showdown → require both players to acknowledge before advancing
      set({ acks: { p1: false, p2: false } })
      // Let the coin topple / placement land first, then reveal the showdown.
      if (next.lastShowdown) {
        // 對決撞擊音雙方都播;0.8s 後贏家(含平手)接搶金幣成功、輸家接搶金幣失敗。
        sfx.showdown()
        const iWon = next.lastShowdown.winner === get().me || next.lastShowdown.winner === 'both'
        setTimeout(() => (iWon ? sfx.coinWin() : sfx.coinFail()), 400)
        reportShowdownDuel(next) // 同花順 vs 同花順 → 狹路相逢
      }
      // Let the placement land and read before the showdown popup — new players
      // need a beat to see WHERE the opponent placed their cards (SPEC §14).
      setTimeout(() => {
        if (get().engine === next && next.phase === 'showdown') set({ showdownOpen: true })
      }, 800)
    } else if (next.phase === 'draw') {
      // Discrete draw step: pause so the deal animation reads, then draw.
      setTimeout(() => {
        if (get().engine === next && next.phase === 'draw') get().doDraw()
      }, 480)
    } else if (next.phase === 'ended') {
      setTimeout(() => set({ endOpen: true }), 550)
      const won = next.winner === get().me
      if (next.winner) _bcast?.end(next.winner) // §5.4 casual 局自然結束 → Live 卡翻 ended(留 24h)
      won ? sfx.win() : sfx.lose()
      useAchievementStore.getState().hold(700) // 勝負音效先站穩,1.8s 後才放行鑽石/成就佇列
      // 戰績:host + 單機在此結算一次(guest 走 applyGuestView 的 ended transition)。
      // 線上走 settleOnlineResult(以房號去重,一場只結算一次);自由匹配的 bot 局
      // (casualFoe)無房號、單一 client 只結一次,照真人算 PvP。
      const on = get().online
      if (on) settleOnlineResult(on.code, won)
      else {
        const foe = get().casualFoe
        recordMatchStat(!!foe, won)
        // §3.2: a finished human-vs-bot match updates the persona's real record.
        if (foe?.botId) void recordBotResult(foe.botId, won)
        // §3.7 本地局自然結束 → 標記已結算 + 清快照/marker(避免下次開 app 誤補判)。
        const mid = get().localMatchId
        if (mid) markMatchSettled(mid)
        clearLocalMatch()
      }
      // campaign: fold this match into the BO series (the end screen then shows
      // series status / result — wired with the campaign UI).
      get().onMatchEnd?.(won)
    }
  },

  dismissShowdown: () => {
    const { engine, online } = get()
    if (!engine) return
    if (online?.role === 'guest') {
      // guest can't advance the engine; ack the host and don't reopen this one.
      // The board now shows the revealed cards; a "waiting" pill shows until the
      // host confirms too (derived in the UI from phase==='showdown' & modal closed).
      online.send({ type: 'continue' })
      set({ showdownOpen: false, guestAckSlot: engine.lastShowdown?.slot ?? get().guestAckSlot })
      return
    }
    if (engine.phase !== 'showdown') return // guard against a double 'continue'
    if (online?.role === 'host') {
      // both sides must confirm before advancing
      const acks = { ...get().acks, p1: true }
      set({ showdownOpen: false, acks })
      if (acks.p2) get().applyEngine(resolveShowdown(engine))
      return
    }
    // single-player
    set({ showdownOpen: false })
    get().applyEngine(resolveShowdown(engine)) // -> draw step (or ended)
  },

  openMagnifier: (side, slot) => {
    sfx.click()
    set({ magnifier: { side, slot } })
  },
  closeMagnifier: () => set({ magnifier: null }),

  toggleSortMode: () => {
    // 排序鍵的 click 由 SortButtons(RoundBtn)播;這裡不再播 hover。
    set({ sortMode: get().sortMode === 'rank' ? 'suit' : 'rank' })
    get().emitLive() // re-sort moves my pushed cards → opponent sees it
    pushCasualExtras() // §推牌:排序變動 → 觀戰下方手牌同步重排
  },
  toggleSortDir: () => {
    set({ sortDir: get().sortDir === 'desc' ? 'asc' : 'desc' })
    get().emitLive()
    pushCasualExtras()
  },

  // ----- special cards (Phase C) -----
  confirmLoadout: (ids) => {
    sfx.click()
    const { online, limitedMode } = get()
    const fire = usesSpecials(limitedMode)
    // 火力全開:ids = 自選 2 張(前面)+ 隨機 3 張(PreMatchSpecial 按確認時抽,fireFillRandom)
    const loadout = ids.slice(0, fire ? FIRE_LOADOUT : LOADOUT_SIZE)
    if (fire) void usePlatformStore.getState().saveFireLoadout(loadout.slice(0, FIRE_PICK)) // 只存自選的 2 張,下次預設帶這 2 張
    if (online) {
      // B barrier: tell the peer I'm ready; advance only when BOTH are (setLoadoutReady).
      set({ loadout, loadoutWaiting: true })
      online.sendReady()
    } else {
      set({ loadout, loadoutReady: true })
    }
  },

  setLoadoutReady: () => set({ loadoutReady: true, loadoutWaiting: false }),

  flashStatus: (msg, ms = 3000) => {
    set({ statusOverride: msg })
    setTimeout(() => {
      if (get().statusOverride === msg) set({ statusOverride: null })
    }, ms)
  },

  applyPause: (p) => set({ onlinePause: p }),
  togglePauseOnline: () => {
    const { online, onlinePause } = get()
    if (!online) return
    online.sendPause({ active: !onlinePause.active }) // unlimited; either side toggles
  },
  // local 暫停:移出 GameBoard → 改動時 pushCasualExtras 把「暫停中」廣播給觀戰(#6)。
  toggleLocalPause: () => {
    set({ localPause: !get().localPause })
    pushCasualExtras()
  },
  setLocalPause: (p) => {
    if (get().localPause === p) return
    set({ localPause: p })
    pushCasualExtras()
  },

  sendEmote: (id) => {
    const { online } = get()
    if (!online) return // single-player: local float only (handled in the control)
    online.sendEmote({ by: online.role, id, n: Date.now() })
  },
  // 本端送貼圖:記 specEmote(by=me=廣播端 p1)→ 廣播給觀戰(#6);online 另送給對手。
  broadcastMyEmote: (id) => {
    const { online, me } = get()
    const n = Date.now()
    set({ specEmote: { by: me, id, n } })
    if (online) online.sendEmote({ by: online.role, id, n })
    pushCasualExtras() // casual 廣播;online 由 netgame subscribe 監 specEmote
  },
  applyEmote: (e) => {
    // Only surface stickers the OPPONENT sent (ignore my own echo off the ref).
    const { online } = get()
    if (!online || e.by === online.role) return
    // 對手貼圖 → 我這端顯示 + 廣播給觀戰(by=對手 p2)。
    set({ incomingEmote: e, specEmote: { by: otherPlayer(get().me), id: e.id, n: e.n } })
  },
  setBroadcastCode: (code) => set({ broadcastCode: code }),
  toggleSpectatorDanmaku: () => set({ showSpectatorDanmaku: !get().showSpectatorDanmaku }),

  showSpecialInfo: (info) => {
    // guest:host 回結果時演出可能還在播 → 等演出播完才跳彈窗
    const fx = get().cardFx
    const left = fx && fx.by === get().me && (fx.kind === 'peek' || fx.kind === 'spy') ? cardFxMs(fx.kind) - (Date.now() - fx.n) : 0
    if (left > 0) setTimeout(() => get().engine && set({ specialInfo: info, specialTrayOpen: false }), left)
    else set({ specialInfo: info, specialTrayOpen: false })
  },

  openSpecialTray: () => {
    sfx.click()
    set({ specialTrayOpen: true })
  },
  closeSpecialTray: () => set({ specialTrayOpen: false }),

  chooseSpecial: (id) => {
    const { engine, me, online } = get()
    const def = getSpecialCard(id)
    if (!engine || !def) return
    if (engine.specialUsed[me]) return // 用過了(火力全開 = 這回合用過)——按鈕本來就擋,這裡防萬一
    // 火力全開:每張只能用一次(彈窗上用過的卡本來就點不了,這裡防萬一)
    if (engine.mode === 'fire' && fireUsedOf(engine, me).includes(id)) {
      sfx.error()
      useToastStore.getState().show('這張已經用過了')
      return
    }
    if (def.needsTarget) {
      // swap / suit-bloom — only enter targeting if a legal target exists.
      // 偷天換日:牌堆空了就換不了(以前會讓你選牌、選了卻沒反應)→ 先擋下來說清楚
      if (!def.suit && engine.deck.length === 0) {
        sfx.error()
        useToastStore.getState().show('牌堆已空，無法換牌')
        return
      }
      const targets = def.suit ? suitTargets(engine, me, def.suit) : swapTargets(engine, me)
      if (targets.length === 0) {
        sfx.error()
        useToastStore.getState().show(def.suit ? `手上沒有可變${SUIT_ZH[def.suit]}的牌` : '手上沒有可換的牌')
        return
      }
      sfx.click()
      set({ specialTargeting: id, specialTrayOpen: false })
    } else if (id === 'refresh') {
      // 強迫更新(2026-11-02):先問洗自己還是洗對手 → resolveRefresh。牌堆空 = 兩邊都不能洗。
      if (engine.deck.length === 0) {
        sfx.error()
        useToastStore.getState().show('牌堆已空，無法重洗')
        return
      }
      sfx.click()
      set({ refreshChoice: true, specialTrayOpen: false })
    } else if (id === 'explode') {
      // 爆破:隨機炸掉對手一張(開局空白/鬼牌除外)。guest 看不到對手是哪些牌 → 交給 host 判,
      // host 回 fx 告訴 guest 炸到哪張(雙方都看得到炸掉的牌,使用者定案)。
      if (online?.role !== 'guest' && !canExplode(engine, me)) {
        sfx.error()
        useToastStore.getState().show('對手沒有可以炸的牌')
        return
      }
      sfx.special()
      set({ specialTrayOpen: false })
      if (online?.role === 'guest') {
        online.send({ type: 'special', card: id })
        get().flashStatus(`你已使用了「${def.name}」`)
        return
      }
      const foe = otherPlayer(me)
      const rec = recordingRng() // §6:炸哪張是隨機的 → 錄下來,回放照吐即重現
      const next = applySpecial(engine, me, id, { rng: rec.rng })
      const gone = removedCard(engine.hands[foe], next.hands[foe])
      const n = Date.now()
      get().recordMove({ t: 'special', by: me, card: id, rng: rec.out })
      const index = gone ? engine.hands[foe].findIndex((c) => c.id === gone.id) : undefined
      set({ engine: next, specFx: { by: me, card: id, n }, explodeFx: { target: foe, card: gone, index, n } })
      _bcast?.onEngine(next)
      pushCasualExtras()
      persistLocalMatch(get())
      get().flashStatus(`你用「${def.name}」炸掉了對手的 ${cardFaceText(gone)}`, EXPLODE_NOTICE_MS)
      if (online?.role === 'host') online.sendFx(`對手用「${def.name}」炸掉了你的 ${cardFaceText(gone)}`, { card: id, target: foe, victim: gone, index })
    } else if (id === 'deathEye') {
      // 死神之眼:翻開對手目前在決鬥區、還沒對決的牌堆(之後放的不算)。堆數/張數是公開資訊 →
      // guest 也能先擋「沒有可看的」;翻開後的真牌由 host 套用後經 guest-view 同步過來。
      if (!canDeathEye(engine, me)) {
        sfx.error()
        useToastStore.getState().show('對手決鬥區沒有可以透視的牌')
        return
      }
      sfx.special()
      set({ specialTrayOpen: false })
      const foe = otherPlayer(me)
      const slots = deathEyeSlots(engine, me)
      const n = Date.now()
      if (online?.role === 'guest') {
        online.send({ type: 'special', card: id })
        set({ deathEyeFx: { target: foe, slots, n } }) // 本機先播;翻開的牌等 host 同步過來
        get().flashStatus(`你用「${def.name}」透視了對手目前決鬥區的牌`, DEATH_EYE_NOTICE_MS)
        return
      }
      const next = applySpecial(engine, me, id)
      get().recordMove({ t: 'special', by: me, card: id }) // 決定性,不用 rng
      set({ engine: next, specFx: { by: me, card: id, n }, deathEyeFx: { target: foe, slots, n } })
      _bcast?.onEngine(next)
      pushCasualExtras()
      persistLocalMatch(get())
      get().flashStatus(`你用「${def.name}」透視了對手目前決鬥區的牌`, DEATH_EYE_NOTICE_MS)
      if (online?.role === 'host') online.sendFx(DEATH_EYE_VICTIM_MSG, { card: id, target: foe, slots })
    } else if ((id === 'peek' && peekNextDraw(engine, me).length === 0) || (id === 'spy' && engine.hands[otherPlayer(me)].length === 0)) {
      // 偷窺:已經沒有下一次補牌(最後幾回合)/ 讓我看看:對手手上沒牌 → 先擋下來,
      // 以前會照樣用掉卡、彈窗卻是空的(白白浪費一張)。補牌次數/張數、對手手牌張數都是公開資訊,guest 也判得出來。
      sfx.error()
      useToastStore.getState().show(id === 'peek' ? '已經沒有下一次補牌了' : '對手手上沒有牌')
      return
    } else if (online?.role === 'guest') {
      // peek / spy online: the host holds the truth → ask it; the result comes
      // back on the private info channel (netgame → showSpecialInfo,會等演出播完才跳彈窗).
      noteSpecial(id) // 成就:洞燭先機 / 知己知彼
      sfx.special()
      online.send({ type: 'special', card: id })
      set({
        specialTrayOpen: false,
        cardFx: { kind: id as 'peek' | 'spy', by: me, card: id, count: id === 'peek' ? peekNextDraw(engine, me).length : undefined, n: Date.now() },
      })
    } else {
      // peek / spy (host or single-player): resolve the info now + spend the budget.
      const foe = otherPlayer(me)
      const cards = (id === 'peek' ? peekNextDraw(engine, me) : engine.hands[foe]).slice()
      sfx.special()
      const nextEng = applySpecial(engine, me, id)
      if (nextEng !== engine) noteSpecial(id) // 成就:洞燭先機 / 知己知彼(火力全開擋下來的不算)
      const kind = id as 'peek' | 'spy'
      const n = Date.now()
      set({
        engine: nextEng,
        specialTrayOpen: false,
        specFx: { by: me, card: id, n }, // §特殊牌:觀戰通知(peek/spy 無視覺變化,只跳提示)
        cardFx: { kind, by: me, card: id, count: kind === 'peek' ? cards.length : undefined, n },
      })
      // 先播演出(放大鏡 / 探照燈),播完才跳結果彈窗(使用者 2026-10-27);同一局才跳
      setTimeout(() => {
        if (get().engine && get().cardFx?.n === n) set({ specialInfo: { kind, cards } })
      }, cardFxMs(kind))
      _bcast?.onEngine(nextEng)
      pushCasualExtras()
      get().recordMove({ t: 'special', by: me, card: id }) // §6 棋譜:peek/spy 不改牌面,只記用過
      get().flashStatus(`你已使用了「${def.name}」`)
      // host: tell the guest (the foe) what happened.
      if (online?.role === 'host') {
        if (id === 'spy') online.sendFx('對手正在查看你的手牌', { card: id, target: foe }) // 帶卡名:guest 沒這張卡時跳介紹
        else online.sendFx('對方似乎使用了特殊牌') // 偷窺沒動到對手 → 不說是哪張
      }
    }
  },

  activateSpecialTarget: (cardId) => {
    const { engine, me, specialTargeting, specialPicks } = get()
    if (!engine || !specialTargeting) return
    const def = getSpecialCard(specialTargeting)
    if (!def?.suit) {
      get().applySpecialTargets([cardId]) // 偷天換日:點一張就生效
      return
    }
    // 花色卡(2026-11-02 一次改 1~2 張;漫天梅花 1~3 張):點選 / 再點取消,最多 suitMax 張,按「確定」才生效
    if (specialPicks.includes(cardId)) {
      sfx.click()
      set({ specialPicks: specialPicks.filter((id) => id !== cardId) })
      return
    }
    if (!suitTargets(engine, me, def.suit).some((c) => c.id === cardId)) return
    const max = def.suitMax ?? SUIT_MAX_TARGETS
    if (specialPicks.length >= max) {
      sfx.error()
      useToastStore.getState().show(`最多選 ${max} 張`)
      return
    }
    sfx.click()
    set({ specialPicks: [...specialPicks, cardId] })
  },

  confirmSpecialTarget: () => {
    const picks = get().specialPicks
    if (picks.length) get().applySpecialTargets(picks)
  },

  applySpecialTargets: (ids) => {
    const { engine, me, specialTargeting, online } = get()
    if (!engine || !specialTargeting || !ids.length) return
    const def = getSpecialCard(specialTargeting)
    const suitIds = def?.suit ? ids : undefined
    const cardId = ids[0]
    if (online?.role === 'guest') {
      // host applies it and syncs the result back (hand + specialUsed).
      noteSpecial(specialTargeting) // 成就:天降甘霖(等 host 同步回來的手牌再判)
      online.send(suitIds ? { type: 'special', card: specialTargeting, targetIds: suitIds } : { type: 'special', card: specialTargeting, targetId: cardId })
      sfx.special()
      // 本機先播演出:花色卡變成什麼是確定的;偷天換日抽到哪張要等 host 同步(after 留空,演出最後揭曉真牌)
      const targets = ids.flatMap((id) => {
        const before = engine.hands[me].find((c) => c.id === id)
        return before ? [{ before, after: def?.suit ? { ...before, suit: def.suit } : undefined }] : []
      })
      set({
        specialTargeting: null, specialPicks: [], refreshChoice: false,
        // 用完花色卡,選取全部放下(使用者 2026-11-02:不要還翹著)
        ...(def?.suit ? { selected: [] } : {}),
        ...(targets.length ? { cardFx: { kind: def?.suit ? 'suit' : 'swap', by: me, card: specialTargeting, targets, n: Date.now() } } : {}),
      })
      get().flashStatus(`你已使用了「${def?.name}」`)
      return
    }
    // §6 棋譜:偷天換日(swap)是唯一非決定性效果 → 用 recordingRng 包 Math.random,實際隨機
    //   照舊,但把兩次輸出記進 move.rng,回放照吐一次即可完全重現。花色類是決定性,不需 rng。
    const rec = def?.suit ? null : recordingRng()
    const next = applySpecial(engine, me, specialTargeting, { targetId: cardId, targetIds: suitIds, rng: rec?.rng })
    if (next === engine) return // illegal target → ignore
    noteSpecial(specialTargeting) // 成就:天降甘霖(下面 set engine 時 subscribe 比對換牌前後)
    sfx.special()
    get().recordMove(suitMove(me, specialTargeting, suitIds, cardId, rec?.out))
    // Swap removes the target and draws a new card → drop the now-gone card from
    // the pick selection so the 送出 count stays correct. 花色卡:選取全部放下(2026-11-02,牌不要還翹著)。
    const validIds = new Set(next.hands[me].map((c) => c.id))
    // 演出用:哪張牌變成什麼(花色卡同一張 id 換花色;偷天換日 = 新抽到、原本手上沒有的那張)
    const oldIds = new Set(engine.hands[me].map((c) => c.id))
    const targets = ids.map((id) => ({
      before: engine.hands[me].find((c) => c.id === id)!,
      after: def?.suit ? next.hands[me].find((c) => c.id === id) : next.hands[me].find((c) => !oldIds.has(c.id)),
    }))
    const n = Date.now()
    // §特殊牌:記通知(觀戰跳 toast + 牌面同步)。⚠️ 這條原本用 set({engine}) 直接改,沒經過
    // applyEngine → casual 廣播端不會鏡射給觀戰(玩家換了牌、觀戰卻沒更新的 bug)。改成也呼廣播。
    set({
      engine: next,
      specialTargeting: null, specialPicks: [], refreshChoice: false,
      selected: def?.suit ? [] : get().selected.filter((id) => validIds.has(id)),
      specFx: { by: me, card: specialTargeting, n },
      cardFx: { kind: def?.suit ? 'suit' : 'swap', by: me, card: specialTargeting, targets, n },
    })
    _bcast?.onEngine(next) // casual:牌面變了 → 鏡射
    pushCasualExtras() // casual:送出通知 + 更新後的推牌狀態
    persistLocalMatch(get())
    get().flashStatus(`你已使用了「${def?.name}」`)
    // host: swap/suit don't affect the opponent → generic notice. (online 由 netgame subscribe 廣播)
    if (online?.role === 'host') online.sendFx('對方似乎使用了特殊牌')
  },

  cancelSpecialTarget: () => set({ specialTargeting: null, specialPicks: [] }),
  closeSpecialInfo: () => set({ specialInfo: null }),

  resolveRefresh: (self) => {
    const { engine, me, online } = get()
    set({ refreshChoice: false })
    if (self === null || !engine) return
    const id: SpecialCardId = 'refresh'
    const def = getSpecialCard(id)!
    const foe = otherPlayer(me)
    // 洗自己:自己的第一手 + 手上有普通牌(選擇視窗已擋,這裡防萬一)。洗對手:guest 看不到對手的牌 → 只擋空牌堆,其餘交給 host 判。
    const ok = self ? canRefresh(engine, me, true) : online?.role === 'guest' ? engine.deck.length > 0 : canRefresh(engine, me)
    if (!ok) {
      sfx.error()
      useToastStore.getState().show(
        engine.deck.length === 0 ? '牌堆已空，無法重洗' : self ? (canRefreshSelf(engine, me) ? '手上沒有可重洗的牌' : REFRESH_SELF_LOCKED) : '對手沒有可重洗的牌',
      )
      return
    }
    sfx.special()
    const target = self ? me : foe
    if (online?.role === 'guest') {
      online.send(self ? { type: 'special', card: id, self: true } : { type: 'special', card: id })
      // 本機先播重抽動畫(洗自己 = 我的手牌,新手牌等 host 同步;洗對手 = host 的牌背)
      set({ refreshFx: { target, n: Date.now() }, ...(self ? { selected: [] } : {}) })
      get().flashStatus(`你已使用了「${def.name}」`)
      return
    }
    const rec = recordingRng() // §6:重洗是隨機的 → 錄下種子,回放照吐即重現
    const next = applySpecial(engine, me, id, { rng: rec.rng, self })
    if (next === engine) return
    const n = Date.now()
    get().recordMove({ t: 'special', by: me, card: id, ...(self ? { self: true } : {}), rng: rec.out })
    // 對手若是 boss/人機且偷看過自己下次補牌 → 牌堆重洗後作廢(合法資訊已過期)
    const aiBoss = get().aiBoss
    set({
      engine: next,
      specFx: { by: me, card: id, n, ...(self ? { self: true } : {}) },
      refreshFx: { target, n },
      ...(self ? { selected: [] } : {}), // 洗自己:舊手牌的選取全部作廢
      ...(aiBoss?.peekDraw ? { aiBoss: { ...aiBoss, peekDraw: null } } : {}),
    })
    _bcast?.onEngine(next)
    pushCasualExtras()
    persistLocalMatch(get())
    get().flashStatus(`你已使用了「${def.name}」`)
    if (online?.role === 'host') {
      // 洗自己沒動到對手 → 只說用了特殊牌(使用者 2026-11-02)
      if (self) online.sendFx('對方似乎使用了特殊牌')
      else online.sendFx(`對手對你使用了「${def.name}」，你的手牌已重抽`, { card: id, target: foe })
    }
  },

  aiMaybeSpecial: () => {
    const { engine, me, special, aiLoadout, aiBoss, online } = get()
    // Single-player only; the AI is whoever's turn it is (the non-me player).
    if (!engine || online || !special || engine.phase !== 'pick') return false
    const ai = engine.turn
    if (ai === me || engine.specialUsed[ai]) return false
    // 火力全開 → fireAI(帶 5 用 3);主線 boss / 快配人機 → bossChooseSpecial(招牌卡等);
    // 特殊房對戰電腦 → 同一套 boss 用卡,但花色卡只在「這手就出那個同花」時用(2026-10-31)。
    let decision: FireDecision | null
    if (engine.mode === 'fire') {
      decision = fireChooseSpecial(engine, ai, aiLoadout, aiBoss ?? defaultLimitedBrain('fire'))
    } else if (aiBoss) {
      decision = bossChooseSpecial(engine, ai, aiLoadout, aiBoss.profile, { signature: aiBoss.signature })
    } else {
      decision = bossChooseSpecial(engine, ai, aiLoadout)
      if (decision?.targetIds && getSpecialCard(decision.card)?.suit) {
        decision = suitPlayCheck(engine, ai, decision.card, decision.targetIds, (after) => aiPick(after, ai))
      }
    }
    if (!decision) return false
    const def = getSpecialCard(decision.card)
    const randomCard = decision.card === 'swap' || decision.card === 'refresh' || decision.card === 'explode'
    const rec = randomCard ? recordingRng() : null // §6:有隨機的才錄 rng
    const next = applySpecial(engine, ai, decision.card, { targetId: decision.targetId, targetIds: decision.targetIds, rng: rec?.rng })
    if (next === engine) return false // effect was a no-op (illegal target) → don't stall
    sfx.special() // AI 發動特殊卡的那一刻(原本誤用 deal)
    get().recordMove(
      decision.targetIds
        ? suitMove(ai, decision.card, decision.targetIds, undefined)
        : { t: 'special', by: ai, card: decision.card, targetId: decision.targetId, rng: rec?.out },
    ) // §6 棋譜
    // 花色卡:這手要出的牌已經決定好了(就是換出來的同花)→ 出牌時照這個出
    set({ aiForcedPick: decision.thenPick ?? null })
    // 資訊卡強化打法 (#5): record what the boss legitimately learned so its later
    // picks/placements can act on it (spy → true-strength reads; peek → sure draw-hold).
    if (aiBoss && engine.mode === 'fire') set({ aiBoss: fireLearn(aiBoss, decision.card, next, ai) })
    else if (aiBoss && decision.card === 'spy') set({ aiBoss: { ...aiBoss, spySeen: true, spyHand: next.hands[otherPlayer(ai)] } })
    else if (aiBoss && decision.card === 'peek') set({ aiBoss: { ...aiBoss, peekDraw: peekNextDraw(next, ai) } })
    // §特殊牌:記通知 + 鏡射給觀戰(bot 換牌也要即時更新,否則觀戰看到的牌對不上)。
    const n = Date.now()
    const refreshed = decision.card === 'refresh'
    const victim = decision.card === 'explode' ? removedCard(engine.hands[otherPlayer(ai)], next.hands[otherPlayer(ai)]) : undefined
    set({
      engine: next,
      specFx: { by: ai, card: decision.card, n },
      // 強迫更新打的是我 → 播重抽動畫;我手上舊牌的選取全部作廢
      ...(refreshed ? { refreshFx: { target: otherPlayer(ai), n }, selected: [] } : {}),
      // 爆破打的是我 → 播爆炸動畫;被炸的那張若在我的選取裡要拿掉
      ...(decision.card === 'explode'
        ? { explodeFx: { target: otherPlayer(ai), card: victim, index: victim ? engine.hands[otherPlayer(ai)].findIndex((c) => c.id === victim.id) : undefined, n }, selected: get().selected.filter((id) => id !== victim?.id) }
        : {}),
      // 死神之眼看的是我 → 播透視動畫(我那幾堆翻開)
      ...(decision.card === 'deathEye' ? { deathEyeFx: { target: otherPlayer(ai), slots: deathEyeSlots(engine, ai), n } } : {}),
      // 讓我看看看的是我 → 我的手牌上播「被偷看」演出(電腦會等演出播完才出牌)。
      // 電腦用花色卡/偷天換日/偷窺沒動到我 → 不播(使用者原則)
      ...(decision.card === 'spy' ? { cardFx: { kind: 'spy' as const, by: ai, card: 'spy' as const, n } } : {}),
    })
    _bcast?.onEngine(next)
    pushCasualExtras()
    persistLocalMatch(get())
    // Visibility (SPEC §15): spy / refresh / explode affect me (I'm told); others → a generic notice.
    get().flashStatus(
      decision.card === 'spy'
        ? '對手正在查看你的手牌'
        : refreshed
          ? `對手對你使用了「${def?.name ?? '強迫更新'}」，你的手牌已重抽`
          : decision.card === 'explode'
            ? `對手用「${def?.name ?? '爆破'}」炸掉了你的 ${cardFaceText(victim)}`
            : decision.card === 'deathEye'
              ? DEATH_EYE_VICTIM_MSG
              : '對方似乎使用了特殊牌',
      decision.card === 'explode' ? EXPLODE_NOTICE_MS : decision.card === 'deathEye' ? DEATH_EYE_NOTICE_MS : undefined,
    )
    noteFoeCard(decision.card) // 例:主線 boss 先用了你還沒拿到的招牌卡
    return true
  },

  timeoutAutoPlay: () => {
    const { engine, me, selected, sortMode, sortDir } = get()
    if (!engine) return
    // Works online too: confirmPick/placeAt already route through the guest's
    // intent channel (host) so the auto-move syncs like a manual one.
    if (engine.phase === 'pick' && engine.turn === me) {
      // Submit the current selection; if nothing is selected, force the first
      // (left-most) hand card so the turn always advances.
      let ids = selected
      if (ids.length === 0) {
        const ordered = sortHand(engine.hands[me], sortMode, sortDir)
        if (ordered.length) ids = [ordered[0].id]
      }
      if (ids.length === 0) return
      set({ specialTrayOpen: false, specialTargeting: null, specialPicks: [], refreshChoice: false, specialInfo: null, confirm: null, selected: ids })
      get().confirmPick()
    } else if (engine.phase === 'place' && engine.pendingPick && otherPlayer(engine.pendingPick.by) === me) {
      const empty = emptySlotsFor(engine, engine.pendingPick.by)[0]
      if (empty != null) get().placeAt(empty)
    }
  },
}))

// 第三階段成就:所有改 engine 的路徑(applyEngine / applyGuestView / 特殊卡直接 set / netgame 房主代對手)
// 都會經過這裡 → 一個地方看就好,不用每條路各掛一次。
useGameStore.subscribe((s, prev) => {
  if (s.engine && s.engine !== prev.engine) achObserve(s.engine, s.me)
})

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __game: typeof useGameStore }).__game = useGameStore
}
