import {
  getDatabase,
  ref,
  get,
  update,
  onValue,
  runTransaction,
  increment,
  type Database,
} from 'firebase/database'
import { getFirebaseApp } from '../firebaseApp'
import { withTimeout } from '../net/firebase'
import { normalizeUsername } from './auth'

/**
 * Player profile persistence (portable). See docs/PLATFORM-SPEC.md §3.
 * All fields are game-agnostic; the concrete values of cardId / achievementKey /
 * stageId are defined by each game's content.
 */

// 基底特殊牌:Phase A 讓所有帳號預設解鎖 1 張(原訂「過教學解鎖」,教學做好再改)。
export const BASELINE_SPECIAL_CARD = 'swap'
export const DEFAULT_AVATAR = 'cat'

/** An in-progress BO series, persisted so it resumes across sessions (only for
 *  logged-in/anonymous accounts — the point of the account). Opaque to the
 *  platform; the game (campaign.ts) defines the shape. */
export interface ActiveSeries {
  subId: string
  bestOf: number
  winsNeeded: number
  results: string[]
}

export interface Profile {
  /** Login account name (ASCII, unique) — password accounts only; null for
   *  Google/anonymous. Maps to the synthetic email; NOT what's shown in-game. */
  username: string | null
  /** Free-form name shown in-game / leaderboards (can be Chinese, not unique). */
  displayName: string | null
  isAnonymous: boolean
  createdAt: number
  lastActive: number
  progress: {
    maxStageCleared: string | null
    stageClearedAt: Record<string, number>
    activeSeries: ActiveSeries | null
  }
  /** Has the player entered the tutorial? Until then only 新手教學 is unlocked
   *  (第1關 stays locked). Set on first tutorial entry. */
  tutorialSeen: boolean
  diamonds: number
  /** Per-day task flags (reset when `date` changes). Each = reward already granted
   *  today. `pvpDiamonds` is the retired 3-win field, kept optional for legacy. */
  daily: {
    date: string
    signin?: boolean
    match?: boolean
    pvpWin1?: boolean
    pvpWin2?: boolean
    pvpDiamonds?: number
    /** 訪客完成的任務只記不發 → true = 這些旗標還沒發鑽(註冊後補發當天的份)。 */
    guest?: boolean
  }
  /**
   * 紅點「看過了」紀錄(2026-12-02)。init 前(舊帳號第一次載入)會把現有的全部當看過。
   *  cards / avatars:看過的特殊卡 / 頭像;ach:訪客看過的成就階數(famId → tier);announce:看過的最新公告日期;
   *  shop:看過的商城商品簽名;daily:`${date}:${看過時已完成數}`(訪客)。
   */
  seen: {
    init: boolean
    cards: Record<string, true>
    avatars: Record<string, true>
    ach: Record<string, number>
    announce: string
    shop: string
    /** 每個商城頁籤看過的商品簽名(12/18 起;紅點分頁籤記,見 state/shopCatalog.ts)。沒有 = 舊帳號,照 seenTabSig 轉換 */
    shopTabs?: Partial<Record<'sticker' | 'item' | 'home', string>>
    /** 看過「試用結束」提示的主題(每個主題只跳一次) */
    trialEnd?: Record<string, true>
    daily: string
    /** 上次打開主線地圖時已開放的小關數(主線紅點:開新關且之前的都過完才亮)。0 = 還沒記。 */
    campaign: number
  }
  unlocked: {
    specialCards: Record<string, true>
    avatars: Record<string, true>
    achievements: Record<string, number>
    emojis: Record<string, true>
    /** 商城買的主畫面主題(themes.ts 的 id) */
    themes?: Record<string, true>
  }
  /** fireCards:限定房「火力全開」上次自選的 2 張(2026-12-03 前存 5 張 → 讀的時候取前 2;跟特殊房的 specialCards 分開存,LIMITED-ROOM-SPEC §6) */
  /** theme:主畫面主題 id(沒設 = 預設咖啡廳;沒買的 id 由 themeStore 擋掉) */
  equipped: { avatar: string; achievements: string[]; specialCards: string[]; fireCards?: string[]; theme?: string }
  stats: Record<string, number>
  /** 成就達成時間:achAt[famId][tier] = ms(2026-12 前達成的沒有 → 顯示「早期達成」)。 */
  achAt: Record<string, Record<string, number>>
  /** 成就獎勵已領到第幾階:achClaimed[famId] = tier。 */
  achClaimed: Record<string, number>
  /** 主畫面主題免費試用:themeTrials[themeId] = 試用到期時間 ms(每個主題一次;state/themeTrial.ts) */
  themeTrials?: Record<string, number>
}

let _db: Database | null = null
function db(): Database {
  if (!_db) _db = getDatabase(getFirebaseApp())
  return _db
}

export function todayStr(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Fresh profile for a brand-new uid. */
function freshProfile(isAnonymous: boolean, now: number): Record<string, unknown> {
  return {
    username: null,
    displayName: null,
    isAnonymous,
    createdAt: now,
    lastActive: now,
    progress: { maxStageCleared: null },
    tutorialSeen: false,
    diamonds: 0,
    daily: { date: todayStr() },
    unlocked: { specialCards: { [BASELINE_SPECIAL_CARD]: true } },
    equipped: { avatar: DEFAULT_AVATAR, specialCards: [BASELINE_SPECIAL_CARD] },
    stats: {},
  }
}

// RTDB drops empty objects/arrays, so reads must tolerate missing branches.
function normalize(raw: any): Profile {
  return {
    username: raw?.username ?? null,
    displayName: raw?.displayName ?? null,
    isAnonymous: raw?.isAnonymous ?? true,
    createdAt: raw?.createdAt ?? 0,
    lastActive: raw?.lastActive ?? 0,
    progress: {
      maxStageCleared: raw?.progress?.maxStageCleared ?? null,
      stageClearedAt: raw?.progress?.stageClearedAt ?? {},
      activeSeries: raw?.progress?.activeSeries
        ? {
            subId: raw.progress.activeSeries.subId,
            bestOf: raw.progress.activeSeries.bestOf,
            winsNeeded: raw.progress.activeSeries.winsNeeded,
            results: raw.progress.activeSeries.results ?? [],
          }
        : null,
    },
    tutorialSeen: raw?.tutorialSeen ?? false,
    diamonds: raw?.diamonds ?? 0,
    daily: {
      date: raw?.daily?.date ?? '',
      signin: !!raw?.daily?.signin,
      match: !!raw?.daily?.match,
      pvpWin1: !!raw?.daily?.pvpWin1,
      pvpWin2: !!raw?.daily?.pvpWin2,
      guest: !!raw?.daily?.guest,
    },
    seen: {
      init: !!raw?.seen?.init,
      cards: raw?.seen?.cards ?? {},
      avatars: raw?.seen?.avatars ?? {},
      ach: typeof raw?.seen?.ach === 'object' && raw.seen.ach ? raw.seen.ach : {},
      announce: raw?.seen?.announce ?? '',
      shop: raw?.seen?.shop ?? '',
      shopTabs: typeof raw?.seen?.shopTabs === 'object' && raw.seen.shopTabs ? raw.seen.shopTabs : {},
      trialEnd: typeof raw?.seen?.trialEnd === 'object' && raw.seen.trialEnd ? raw.seen.trialEnd : {},
      daily: raw?.seen?.daily ?? '',
      campaign: raw?.seen?.campaign ?? 0,
    },
    unlocked: {
      specialCards: raw?.unlocked?.specialCards ?? {},
      avatars: raw?.unlocked?.avatars ?? {},
      achievements: raw?.unlocked?.achievements ?? {},
      emojis: raw?.unlocked?.emojis ?? {},
      themes: raw?.unlocked?.themes ?? {},
    },
    equipped: {
      avatar: raw?.equipped?.avatar ?? DEFAULT_AVATAR,
      achievements: raw?.equipped?.achievements ?? [],
      specialCards: raw?.equipped?.specialCards ?? [],
      fireCards: raw?.equipped?.fireCards ?? [],
      theme: typeof raw?.equipped?.theme === 'string' ? raw.equipped.theme : undefined,
    },
    stats: raw?.stats ?? {},
    achAt: raw?.achAt ?? {},
    achClaimed: raw?.achClaimed ?? {},
    themeTrials: typeof raw?.themeTrials === 'object' && raw.themeTrials ? raw.themeTrials : {},
  }
}

/**
 * Create the profile with defaults if missing; otherwise only bump lastActive /
 * isAnonymous. Transactional so concurrent callers (onAuth + register) never
 * clobber an existing profile (e.g. wipe a just-written username). See §2.2.1.
 */
export async function ensureProfile(uid: string, isAnonymous: boolean): Promise<void> {
  const now = Date.now()
  // ⚠️ 這裡踩過兩顆雷,務必兩顆都避開:
  //   (雷1)不可用 `applyLocally:false` 的 transaction:當 users/{uid} 有「尚未被伺服器 ack
  //         的本地寫入」時(剛重開分頁,App boot 的 reconcileAbandonedLocal 剛 `update` 過
  //         users/{uid} 補判),它會「等一個永遠不來的乾淨伺服器值」→ 永久掛住 → ensureAccount
  //         掛住 → 配對卡 23 秒。(實測一般 transaction 139ms、這顆 12s+ 不回。)
  //   (雷2)也不可「拿掉 applyLocally:false 直接跑 transaction」:cache 尚空時(剛開分頁 profile
  //         還沒載入),`if(cur===null) return freshProfile` 會把樂觀的 freshProfile 丟給
  //         subscribeProfile → 顯示名/戰績瞬間被清成空 → 主畫面名字消失、變 guest。
  // 正解:先「讀」(get 在剛重開分頁也正常、很快)。已存在 → 只用 plain `update` bump lastActive
  //   (不跑 transaction、絕不會冒出 freshProfile);真的缺 → 才建檔。全程 withTimeout + 不外拋。
  let exists = true // 讀失敗時保守當「已存在」→ 只 bump,永不誤建 freshProfile 蓋掉真檔
  try {
    const snap = await withTimeout(get(ref(db(), `users/${uid}`)), 4000, null)
    if (snap) exists = snap.exists()
  } catch {
    /* 讀失敗 → exists 維持 true */
  }
  try {
    if (exists) {
      await withTimeout(update(ref(db(), `users/${uid}`), { lastActive: now, isAnonymous }).then(() => {}, () => {}), 4000, undefined)
    } else {
      // 真的首跑 → 建檔。用 transaction 防「register + onAuth 同時建」互相蓋掉;此時 cache 本就
      // 該是 null、freshProfile 正是正確初值,樂觀套用無妨。
      await withTimeout(
        runTransaction(ref(db(), `users/${uid}`), (cur) => {
          if (cur === null) return freshProfile(isAnonymous, now)
          cur.lastActive = now
          cur.isAnonymous = isAnonymous
          return cur
        }).then(() => {}, () => {}),
        4000,
        undefined,
      )
    }
  } catch {
    /* best-effort:絕不因建檔/bump 失敗擋住 ensureAccount/配對 */
  }
}

export function subscribeProfile(uid: string, cb: (p: Profile | null) => void): () => void {
  return onValue(ref(db(), `users/${uid}`), (snap) => cb(snap.exists() ? normalize(snap.val()) : null))
}

/** One-shot read of the committed profile (used to recompute leaderboard scores
 *  right after a write, without waiting for the live subscription to catch up). */
export async function fetchProfile(uid: string): Promise<Profile | null> {
  const snap = await get(ref(db(), `users/${uid}`))
  return snap.exists() ? normalize(snap.val()) : null
}

/**
 * Best-effort username→uid mirror for display/lookups. Real uniqueness is
 * enforced by Firebase Auth's email uniqueness (email = f(username)).
 */
export async function reserveUsername(username: string, uid: string): Promise<void> {
  await runTransaction(ref(db(), `usernames/${normalizeUsername(username)}`), (cur) =>
    cur === null || cur === uid ? uid : undefined,
  )
}

export async function setUsername(uid: string, username: string): Promise<void> {
  await update(ref(db(), `users/${uid}`), { username: username.trim(), isAnonymous: false })
}

/** Set the free-form display name shown in-game / leaderboards (no uniqueness,
 *  can be Chinese). Distinct from the login `username`. */
export async function setDisplayName(uid: string, name: string): Promise<void> {
  await update(ref(db(), `users/${uid}`), { displayName: name.trim() })
}

/** One-shot read of a uid's display name (null if not set yet — e.g. a first-
 *  time Google user who hasn't picked one). */
export async function fetchDisplayName(uid: string): Promise<string | null> {
  const snap = await get(ref(db(), `users/${uid}/displayName`))
  return snap.exists() ? (snap.val() as string) : null
}

/** Mark the tutorial as entered (unlocks 第1關). Idempotent. */
export async function markTutorialSeen(uid: string): Promise<void> {
  await update(ref(db(), `users/${uid}`), { tutorialSeen: true })
}

/** Save the player's special-card loadout (equipped.specialCards, ≤3). */
export async function setSpecialLoadout(uid: string, ids: string[]): Promise<void> {
  await update(ref(db(), `users/${uid}/equipped`), { specialCards: ids })
}

/** 火力全開自選的牌(equipped.fireCards,2 張;另外 3 張每場隨機,不存)。 */
export async function setFireLoadout(uid: string, ids: string[]): Promise<void> {
  await update(ref(db(), `users/${uid}/equipped`), { fireCards: ids })
}

/** Save the player's equipped avatar. */
export async function setAvatar(uid: string, avatarId: string): Promise<void> {
  await update(ref(db(), `users/${uid}/equipped`), { avatar: avatarId })
}

/** Save the player's displayed achievements (equipped.achievements, ≤3 family ids). */
export async function setEquippedAchievements(uid: string, ids: string[]): Promise<void> {
  await update(ref(db(), `users/${uid}/equipped`), { achievements: ids })
}

/** Unlock a set of special cards + avatars (used to fully open the test account). */
export async function unlockAll(
  uid: string,
  specialCardIds: string[],
  avatarIds: string[],
  stickerIds: string[] = [],
): Promise<void> {
  const patch: Record<string, true> = {}
  for (const id of specialCardIds) patch[`unlocked/specialCards/${id}`] = true
  for (const id of avatarIds) patch[`unlocked/avatars/${id}`] = true
  for (const id of stickerIds) patch[`unlocked/emojis/${id}`] = true
  await update(ref(db(), `users/${uid}`), patch)
}

/** Is this username already registered? (usernames/ is world-readable.) */
export async function isUsernameTaken(username: string): Promise<boolean> {
  return (await get(ref(db(), `usernames/${normalizeUsername(username)}`))).exists()
}

/**
 * Persist a campaign sub-stage clear (first clear only — the caller decides).
 * Records the timestamp + advances maxStageCleared, and grants the reward
 * (unlock a card / avatar, add diamonds atomically). See campaign.ts rewards.
 */
export async function recordStageClear(
  uid: string,
  opts: {
    subId: string
    /** the furthest-cleared sub-stage id after this clear (for map gating) */
    maxStageCleared: string
    cardId?: string
    avatarId?: string
    diamonds?: number
  },
): Promise<void> {
  const patch: Record<string, unknown> = {
    [`progress/stageClearedAt/${opts.subId}`]: Date.now(),
    'progress/maxStageCleared': opts.maxStageCleared,
  }
  if (opts.cardId) patch[`unlocked/specialCards/${opts.cardId}`] = true
  if (opts.avatarId) patch[`unlocked/avatars/${opts.avatarId}`] = true
  if (opts.diamonds) {
    patch['diamonds'] = increment(opts.diamonds)
    // Lifetime tally for 積鑽達人 — only ever grows (spending doesn't touch it).
    patch['stats/diamondsEarned'] = increment(opts.diamonds)
  }
  await update(ref(db(), `users/${uid}`), patch)
}

/**
 * Grant a PvP-win diamond reward atomically: add to the balance + lifetime tally,
 * and set today's PvP-diamond total (absolute, with the date so it resets daily).
 * The caller enforces the daily cap.
 */
export async function grantPvpReward(uid: string, amount: number, date: string, dailyTotal: number): Promise<void> {
  await update(ref(db(), `users/${uid}`), {
    diamonds: increment(amount),
    'stats/diamondsEarned': increment(amount),
    'daily/date': date,
    'daily/pvpDiamonds': dailyTotal,
  })
}

/**
 * Grant a daily-task reward atomically (#6): add diamonds + lifetime tally, and
 * write the full day's task flags (so a new day is reset consistently — the caller
 * computes the flags). Replaces the old per-win grantPvpReward.
 */
// 注意:不清 daily/guest —— 訪客時完成的那幾項靠 payGuestDaily 補發(載入時就跑,早於任何對局)
export async function grantDailyReward(
  uid: string,
  amount: number,
  daily: { date: string; signin?: boolean; match?: boolean; pvpWin1?: boolean; pvpWin2?: boolean },
): Promise<void> {
  const patch: Record<string, unknown> = {}
  if (amount > 0) {
    patch.diamonds = increment(amount)
    patch['stats/diamondsEarned'] = increment(amount)
  }
  patch['daily/date'] = daily.date
  patch['daily/signin'] = !!daily.signin
  patch['daily/match'] = !!daily.match
  patch['daily/pvpWin1'] = !!daily.pvpWin1
  patch['daily/pvpWin2'] = !!daily.pvpWin2
  await update(ref(db(), `users/${uid}`), patch)
}

/** 紅點「看過了」:patch 的 key 是 seen 底下的路徑(例:`cards/swap`、`announce`)。 */
export async function markSeen(uid: string, patch: Record<string, unknown>): Promise<void> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) out[`seen/${k}`] = v
  await update(ref(db(), `users/${uid}`), out)
}

/** 訪客的每日任務:只記完成旗標、不發鑽(guest = true 等註冊後補發)。 */
export async function recordGuestDaily(
  uid: string,
  daily: { date: string; signin?: boolean; match?: boolean; pvpWin1?: boolean; pvpWin2?: boolean },
): Promise<void> {
  await update(ref(db(), `users/${uid}`), {
    'daily/date': daily.date,
    'daily/signin': !!daily.signin,
    'daily/match': !!daily.match,
    'daily/pvpWin1': !!daily.pvpWin1,
    'daily/pvpWin2': !!daily.pvpWin2,
    'daily/guest': true,
  })
}

/**
 * 註冊後補發「今天」訪客時完成的每日任務。先用 transaction 搶下 guest 旗標(多分頁只會發一次),
 * 搶到才加鑽石。回傳發了幾個任務(0 = 沒有要補的)。
 */
export async function payGuestDaily(uid: string, today: string, perTask: number): Promise<number> {
  let n = 0
  const res = await runTransaction(ref(db(), `users/${uid}/daily`), (cur) => {
    if (!cur?.guest) return // 沒有要補的 → 放棄
    // 不是今天的(訪客昨天做的、今天才註冊)→ 不補,只清旗標(免得之後被當成今天的再發一次)
    n = cur.date === today ? ['signin', 'match', 'pvpWin1', 'pvpWin2'].filter((k) => !!cur[k]).length : 0
    cur.guest = null
    return cur
  })
  if (!res.committed || n === 0) return 0
  await update(ref(db(), `users/${uid}`), { diamonds: increment(n * perTask), 'stats/diamondsEarned': increment(n * perTask) })
  return n
}

/** Backfill the lifetime-diamonds tally (absolute set). Used once per account to
 *  seed 積鑽達人 with a floor = current balance for players who earned diamonds
 *  before the tally existed; afterwards it only grows via recordStageClear. */
export async function setDiamondsEarned(uid: string, value: number): Promise<void> {
  await update(ref(db(), `users/${uid}/stats`), { diamondsEarned: value })
}

/** Save (or clear, with null) the in-progress BO series so it resumes later. */
export async function saveActiveSeries(uid: string, series: ActiveSeries | null): Promise<void> {
  await update(ref(db(), `users/${uid}/progress`), { activeSeries: series })
}

/**
 * Persist a finished match: absolute `stats` values (場次/勝/連勝/各牌型單場最佳;
 * 勝率 & 敗 are derived, not stored — 使用者要求) plus the recomputed achievement
 * tiers. Absolute values (not increments) because streak resets and hand-type
 * bests are read-modify-write — the caller computes them from the live profile.
 */
/** Buy a sticker: atomically deduct 鑽石 and unlock it. Caller pre-checks funds. */
export async function buySticker(uid: string, id: string, cost: number): Promise<void> {
  await update(ref(db(), `users/${uid}`), { diamonds: increment(-cost), [`unlocked/emojis/${id}`]: true })
}

/** 買主畫面主題:一次扣鑽石 + 解鎖。Caller 先檢查錢夠、沒買過。 */
export async function buyTheme(uid: string, id: string, cost: number): Promise<void> {
  await update(ref(db(), `users/${uid}`), { diamonds: increment(-cost), [`unlocked/themes/${id}`]: true })
}

/** 開始免費試用主題:記到期時間 + 直接換上(同一次寫入)。 */
export async function startThemeTrial(uid: string, id: string, until: number): Promise<void> {
  await update(ref(db(), `users/${uid}`), { [`themeTrials/${id}`]: until, 'equipped/theme': id })
}

/** 換主畫面主題(equipped.theme)。 */
export async function setTheme(uid: string, id: string): Promise<void> {
  await update(ref(db(), `users/${uid}/equipped`), { theme: id })
}

export async function writeMatchRecord(
  uid: string,
  stats: Record<string, number>,
  achievements: Record<string, number>,
  /** 這次新解鎖的達成時間 `${famId}/${tier}` → ms(achievements.unlockTimes) */
  achAt: Record<string, number> = {},
): Promise<void> {
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(stats)) patch[`stats/${k}`] = v
  for (const [k, v] of Object.entries(achievements)) patch[`unlocked/achievements/${k}`] = v
  for (const [k, v] of Object.entries(achAt)) patch[`achAt/${k}`] = v
  await update(ref(db(), `users/${uid}`), patch)
}

/**
 * 領取成就獎勵(冪等):transaction 鎖 achClaimed,只有真的推進「已領階數」的部分才算錢,
 * 兩個分頁同時按也不會重複發。`targets` = 每個成就要領到第幾階;`rewardOf` 算 from→to 的獎勵。
 * 成功後才加鑽石 + 積鑽達人累計。回傳實際發出的鑽石數(0 = 沒有可領 / 已被領走)。
 */
export async function claimAchievementRewards(
  uid: string,
  targets: { id: string; to: number }[],
  rewardOf: (id: string, from: number, to: number) => number,
): Promise<number> {
  let paid = 0
  const res = await runTransaction(ref(db(), `users/${uid}/achClaimed`), (cur: Record<string, number> | null) => {
    const next: Record<string, number> = { ...(cur ?? {}) }
    paid = 0
    for (const t of targets) {
      const from = next[t.id] ?? 0
      if (t.to > from) {
        paid += rewardOf(t.id, from, t.to)
        next[t.id] = t.to
      }
    }
    if (paid <= 0) return undefined // 沒東西可領 → abort
    return next
  })
  if (!res.committed || paid <= 0) return 0
  await update(ref(db(), `users/${uid}`), { diamonds: increment(paid), 'stats/diamondsEarned': increment(paid) })
  return paid
}
