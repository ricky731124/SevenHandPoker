import { create } from 'zustand'
import { isFirebaseConfigured } from '../firebaseApp'
import {
  onAuth,
  ensureUser,
  registerLink,
  login as authLogin,
  loginWithGoogle as authLoginWithGoogle,
  logout as authLogout,
  validateUsername,
  validatePassword,
  validateDisplayName,
} from '../platform/auth'
import { removeDeviceSub } from '../platform/push'
import {
  ensureProfile,
  subscribeProfile,
  fetchProfile,
  reserveUsername,
  fetchDisplayName,
  setDisplayName,
  setDiamondsEarned,
  grantDailyReward,
  markSeen as persistMarkSeen,
  recordGuestDaily,
  payGuestDaily,
  todayStr,
  markTutorialSeen as persistTutorialSeen,
  setUsername,
  setSpecialLoadout,
  setFireLoadout,
  setAvatar,
  setEquippedAchievements,
  unlockAll,
  recordStageClear as persistStageClear,
  writeMatchRecord as persistMatchRecord,
  claimAchievementRewards,
  buySticker as persistBuySticker,
  buyTheme as persistBuyTheme,
  setTheme as persistSetTheme,
  startThemeTrial as persistStartThemeTrial,
} from '../platform/profile'
import { canStartTrial, canUseTheme, TRIAL_MS } from './themeTrial'
import { getTheme, THEMES } from '../ui/theme/themes'
import { recordH2h } from '../net/h2h'
import { limStatKey } from '../game/limited'
import {
  saveActiveSeries as persistActiveSeries,
  type Profile,
  type ActiveSeries,
} from '../platform/profile'
import { writeLeaderboard } from '../platform/leaderboard'
import { writeCard, type CardProfileFields } from '../platform/cards'
import { clearPresence } from '../net/presence'
import { useLeaderboardCache } from './leaderboardCache'
import { ALL_SPECIAL_CARD_IDS, getSpecialCard } from '../game/specialCards'
import { subStageOrder } from '../game/campaign'
import { ALL_AVATAR_IDS, AVATARS } from '../ui/components/PlayerAvatar'
import {
  ACHIEVEMENTS,
  detectUnlocks,
  earnedTier,
  getAchievement,
  matchFamilies,
  maxTier,
  metricValues,
  nearestGoal,
  pendingClaims,
  profileFamilies,
  rewardBetween,
  showcaseIds,
  statKeyCountsInLimited,
  unlockTimes,
  type AchUnlock,
  type HandTypeMetric,
  type NearGoal,
} from '../game/achievements'
import { useAchievementStore } from './achievementStore'
import { ALL_PAID_STICKER_IDS, getSticker, stickerPrice } from '../game/stickers'
import { CAMPAIGN_RELEASED, dailyDoneCount, seenInitPatch } from './dots'
import { achStatsOf, currentSigninStreak, signinStreakAfter } from './achStats'
import { takeMatchEnd } from './achTracker'

/** First-clear reward for a campaign sub-stage. */
export interface StageReward {
  card?: string
  avatar?: string
  diamonds: number
}

// The owner's test account: everything unlocked so it can exercise all content.
const TEST_ACCOUNT = 'ricky'

// 每日任務發鑽 (#6): 每項 +5。真人勝發鑽上限 2 場(舊制 3 場已取代)。
const DAILY_REWARD = 5
const PVP_WIN_CAP = 2 // 真人獲勝發鑽最多 2 場/日

/** Result of a PvP win's diamond grant, for the end screen's「+5 💎」line. */
export interface PvpReward {
  amount: number
  /** how many rewarded pvp wins today (1..2) */
  count: number
  /** true if today's pvp-win reward cap was already hit → this win earned nothing */
  capped: boolean
}

// 每日簽到只嘗試發一次/載入(避免 profile 尚未刷新前重複發)。跨載入靠 daily.signin。
let signinGrantedThisLoad = false
// 每次載入把自己的公開名片補寫一次(回訪登入不會經過 syncLeaderboard,名片會缺欄位)。
let cardBackfilledThisLoad = false

// 成就補判(門檻調整 / 新增白金鑽石後,依現有數值補解鎖)只跑一次/載入。
let achReconciledThisLoad = false
// 紅點 seen 初始化(舊帳號第一次 → 現有的全當看過)/ 訪客每日任務補發,各一次/載入。
let seenInitThisLoad = false
let guestDailyPaidThisLoad = false

/** Build the full achievement-metric map from a stats blob (missing → 0). */
const statMetrics = metricValues

/** 一次跳很多(上線補判)就合併成一則,不要連跳 N 次。 */
const MERGE_UNLOCKS_AT = 3

/** 每個成就目前擁有的階數(已存 vs 依數值算,取大,永不收回)。 */
export function earnedTiers(p: Profile): Record<string, number> {
  const m = metricValues(achStatsOf(p))
  const out: Record<string, number> = {}
  for (const fam of ACHIEVEMENTS) out[fam.id] = earnedTier(fam, p.unlocked.achievements[fam.id], m[fam.metric])
  return out
}

/** 對局中即時解鎖的成就(牌型、狹路相逢)→ 結算的「快要達成」要排除;recordMatchResult 用完清掉。 */
const liveUnlockedThisMatch = new Set<string>()

/**
 * 對局中發生、還沒寫進 DB 的成就計數(天降甘霖 / 洞燭先機 / 幸運777 …,stats key → 次數)。
 * ACHIEVEMENTS-SPEC §4:過程只記在記憶體,結算時跟戰績一起寫一次;中途跨過門檻(解鎖)才立刻寫。
 */
const pendingAch: Record<string, number> = {}
function takePendingAch(base: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, n] of Object.entries(pendingAch)) {
    out[k] = (base[k] ?? 0) + n
    delete pendingAch[k]
  }
  return out
}

/**
 * profile 類成就(主線通關、累計鑽石、付費貼圖、連續簽到):不是對局寫的,每次 profile 更新時判一次。
 * 寫入中不重入;寫完再用最新 profile 補判一次(寫入期間別的欄位也變了的情況)。
 */
let profileAchBusy = false
function checkProfileAchievements(uid: string, p: Profile): void {
  if (profileAchBusy) return
  const { newly } = detectUnlocks(p.unlocked.achievements ?? {}, metricValues(achStatsOf(p)), profileFamilies)
  if (!newly.length) return
  profileAchBusy = true
  const patch: Record<string, number> = {}
  for (const u of newly) patch[u.id] = u.tier
  void persistMatchRecord(uid, {}, patch, unlockTimes(newly, Date.now()))
    .then(() => {
      const claimable = pendingClaims({ ...earnedTiers(p), ...patch }, p.achClaimed ?? {}).reduce((n, c) => n + c.amount, 0)
      announceUnlocks(newly, claimable, !p.isAnonymous)
      void syncLeaderboard(uid)
    })
    .catch(() => {})
    .finally(() => {
      profileAchBusy = false
      const cur = usePlatformStore.getState()
      if (cur.uid === uid && cur.profile) checkProfileAchievements(uid, cur.profile)
    })
}

/** 展示中的成就 + 目前最高階(名片、對戰開場共用)。
 *  equipped.achievements 存「成就 id」;舊資料的 `${famId}:${tier}` 由 showcaseIds 轉換、去重。 */
export function showcaseOf(p: Profile | null): { id: string; tier: number }[] {
  if (!p) return []
  const tiers = earnedTiers(p)
  return showcaseIds(p.equipped.achievements ?? []).flatMap((famId) => {
    const tier = tiers[famId] ?? 0
    return getAchievement(famId) && tier >= 1 ? [{ id: famId, tier }] : []
  })
}

/** 這個帳號還沒領的成就獎勵。 */
export function claimsOf(p: Profile | null) {
  return p ? pendingClaims(earnedTiers(p), p.achClaimed ?? {}) : []
}

/** 解鎖通知:少量逐一彈;一次很多(例:上線補判)合併成一則。 */
function announceUnlocks(newly: AchUnlock[], claimable: number, registered: boolean): void {
  const q = useAchievementStore.getState()
  if (newly.length < MERGE_UNLOCKS_AT) {
    q.push(newly)
    return
  }
  q.pushReward({
    icon: '🏅',
    title: `解鎖了 ${newly.length} 個成就`,
    sub: claimable > 0 ? (registered ? `到成就頁可領取 ${claimable} 💎` : `註冊後可領取 ${claimable} 💎`) : undefined,
    dur: 4500,
  })
}

/**
 * 載入時補判一次:依目前數值補解鎖(新門檻、新增的白金/鑽石),寫入階數 + 達成時間,
 * 合併通知。另外對有舊成就可補領的註冊玩家,第一次(每台裝置每帳號一次)提示可領取。
 */
async function reconcileAchievements(uid: string, p: Profile): Promise<void> {
  const { updated, newly } = detectUnlocks(p.unlocked.achievements ?? {}, metricValues(achStatsOf(p)), matchFamilies)
  const registered = !p.isAnonymous
  const claimable = pendingClaims(updated, p.achClaimed ?? {}).reduce((n, c) => n + c.amount, 0)
  const noticeKey = `shp-ach-claim-notice:${uid}`
  const markNoticed = () => {
    try {
      localStorage.setItem(noticeKey, '1')
    } catch {
      /* private mode etc. */
    }
  }
  let noticed = false
  try {
    noticed = !!localStorage.getItem(noticeKey)
  } catch {
    noticed = true // 讀不到就不打擾
  }
  if (newly.length) {
    const patch: Record<string, number> = {}
    for (const u of newly) patch[u.id] = u.tier
    await persistMatchRecord(uid, {}, patch, unlockTimes(newly, Date.now()))
    announceUnlocks(newly, claimable, registered)
    if (newly.length >= MERGE_UNLOCKS_AT) markNoticed()
    void syncLeaderboard(uid)
  }
  if (registered && claimable > 0 && !noticed) {
    markNoticed()
    if (newly.length < MERGE_UNLOCKS_AT) {
      useAchievementStore.getState().pushReward({ icon: '🏅', title: '成就獎勵上線了！', sub: `到成就頁可領取 ${claimable} 💎`, dur: 5000 })
    }
  }
}

/**
 * Platform account state (portable). Bridges Firebase Auth + profile to the UI.
 * See docs/PLATFORM-SPEC.md §2–§4.
 */

export type AuthResult = { ok: true } | { ok: false; error: string }

interface PlatformStore {
  ready: boolean // auth listener attached (or Firebase not configured)
  uid: string | null
  isAnonymous: boolean
  /** Login account name (ASCII) — password accounts only; used for login + the
   *  test-account check. NOT the in-game name (that's displayName). */
  username: string | null
  /** In-game / leaderboard name (free-form, can be Chinese). Falls back to
   *  username for legacy password accounts that predate displayName. */
  displayName: string | null
  /** The auth email (Google accounts) — shown as the read-only account label.
   *  Game accounts use a synthetic email so they show `username` instead. */
  email: string | null
  profile: Profile | null
  _authUnsub: (() => void) | null
  _profileUnsub: (() => void) | null

  /** Attach the auth listener once (call on app boot). Does NOT sign anyone in. */
  init: () => void
  /** Lazily create an anonymous account + profile at a persistence-worthy action. */
  ensureAccount: () => Promise<void>
  register: (username: string, password: string) => Promise<AuthResult>
  login: (username: string, password: string) => Promise<AuthResult>
  /** Google sign-in (no password). `needsName` = first time, must pick a display
   *  name next (chooseDisplayName); `suggestedName` prefills it from the Google
   *  account name. */
  loginWithGoogle: () => Promise<{ ok: true; needsName: boolean; suggestedName: string } | { ok: false; error: string }>
  /** Set the display name for a freshly signed-in Google account (first time). */
  chooseDisplayName: (name: string) => Promise<AuthResult>
  /** Change the display name later (個人化設定). Ensures an account first. */
  saveDisplayName: (name: string) => Promise<AuthResult>
  logout: () => Promise<void>
  /** Save the special-card loadout (ensures an account exists first). */
  saveLoadout: (ids: string[]) => Promise<void>
  /** 火力全開自選的 2 張(戰前選卡確認時存;本機 profile 也立刻更新,下一局預設帶這 2 張) */
  saveFireLoadout: (ids: string[]) => Promise<void>
  /** Save the equipped avatar (ensures an account exists first). */
  saveAvatar: (id: string) => Promise<void>
  /** Save the displayed achievements (≤3 family ids; ensures an account first). */
  saveAchievements: (ids: string[]) => Promise<void>
  /** Persist a campaign sub-stage clear + grant its first-clear reward. */
  recordStageClear: (subId: string, reward: StageReward) => Promise<void>
  /** Tally a finished match: 戰績 (pvp/solo 場次·勝·連勝) + 連勝/場次/勝場成就。
   *  牌型成就改在送出當下即時判定(reportHandPlayed),不在這裡算。 */
  recordMatchResult: (category: 'pvp' | 'solo', won: boolean, opts?: { silentDaily?: boolean; quick?: boolean }) => Promise<void>
  /** 每日簽到:今天第一次(有登入、手機需橫向)自動發 +5 鑽並跳 5 秒 toast。冪等。 */
  claimDailySignin: () => Promise<void>
  /** The last PvP win's diamond grant (for the end screen line); null on a loss. */
  lastPvpReward: PvpReward | null
  /** 剛結束這場的「快要達成」(結算畫面一行字);沒有符合的就 null。 */
  lastMatchGoal: NearGoal | null
  /** 送出一疊牌時即時回報其牌型的「單場累計數」;跨越門檻就當場解鎖 + 彈通知。 */
  reportHandPlayed: (metric: HandTypeMetric, matchCount: number) => Promise<void>
  /** A showdown revealed 同花順 vs 同花順 → tally 狹路相逢 (may unlock + notify). */
  reportSfDuel: () => Promise<void>
  /** 對局中發生的成就事件(stats key 各 +1:天降甘霖 / 洞燭先機 / 幸運777 / 皇家禮炮)。
   *  沒跨門檻就先記在記憶體、結算一次寫;跨了立刻寫 + 通知。 */
  reportAchEvents: (keys: string[]) => Promise<void>
  /** Buy a sticker with 鑽石 (checks funds + ownership). */
  buySticker: (id: string) => Promise<{ ok: boolean; error?: string }>
  /** 商城買主畫面主題(檢查錢 / 是否已擁有)。 */
  buyTheme: (id: string) => Promise<{ ok: boolean; error?: string }>
  /** 換主畫面主題(畫面馬上換,再寫回帳號)。只能換預設或買過的。 */
  equipTheme: (id: string) => Promise<void>
  /** 開始免費試用主題 3 天(每個主題一次),直接換上。回傳有沒有開始。 */
  startThemeTrial: (id: string) => Promise<boolean>
  /** Save (or clear) the in-progress BO series for cross-session resume. */
  saveActiveSeries: (series: ActiveSeries | null) => Promise<void>
  /** Mark the tutorial as entered (unlocks 第1關). Ensures an account first. */
  markTutorialSeen: () => Promise<void>
  /** 領取成就獎勵(不給 ids = 全部領取)。訪客不能領。回傳實際領到的鑽石。 */
  claimAchievements: (ids?: string[]) => Promise<number>
  /** 紅點「看過了」(key = seen 底下的路徑,例 `cards/swap`)。沒帳號 / 沒初始化就略過。 */
  markSeen: (patch: Record<string, unknown>) => void
  /** 訪客打開每日任務 → 記下「今天看過、當下完成幾項」(含這次點擊的簽到)。 */
  markDailySeen: () => void
}

export const usePlatformStore = create<PlatformStore>((set, get) => ({
  ready: false,
  uid: null,
  isAnonymous: false,
  username: null,
  displayName: null,
  email: null,
  profile: null,
  lastPvpReward: null,
  lastMatchGoal: null,
  _authUnsub: null,
  _profileUnsub: null,

  init: () => {
    if (get()._authUnsub) return
    if (!isFirebaseConfigured()) {
      set({ ready: true })
      return
    }
    const unsub = onAuth((user) => {
      get()._profileUnsub?.()
      cardBackfilledThisLoad = false // 換帳號 → 允許重新補寫名片(含最新成就)
      signinGrantedThisLoad = false
      achReconciledThisLoad = false
      seenInitThisLoad = false
      guestDailyPaidThisLoad = false
      if (!user) {
        set({ uid: null, isAnonymous: false, username: null, displayName: null, email: null, profile: null, _profileUnsub: null, ready: true })
        return
      }
      set({ uid: user.uid, isAnonymous: user.isAnonymous, email: user.email ?? null, ready: true })
      void ensureProfile(user.uid, user.isAnonymous)
      const punsub = subscribeProfile(user.uid, (p) => {
        set({ profile: p, username: p?.username ?? null, displayName: p?.displayName ?? p?.username ?? null })
        // 成就補判一次/載入(新門檻 / 新增白金鑽石 → 依現有數值補解鎖 + 合併通知)。
        if (!achReconciledThisLoad && p) {
          achReconciledThisLoad = true
          void reconcileAchievements(user.uid, p).catch(() => {})
        }
        // 主線通關 / 累計鑽石 / 付費貼圖 / 連續簽到 → profile 一變就判(舊玩家的補判也走這裡)
        if (p) checkProfileAchievements(user.uid, p)
        // 紅點:還沒初始化過 seen 的帳號 → 現有的特殊卡 / 頭像 / 成就 / 公告 / 商城全當看過。
        if (!seenInitThisLoad && p && (!p.seen.init || !p.seen.campaign)) {
          seenInitThisLoad = true
          // 已初始化但缺主線欄位(先於主線紅點初始化的帳號)→ 只補主線
          const patch = p.seen.init ? { campaign: CAMPAIGN_RELEASED } : seenInitPatch(p)
          void persistMarkSeen(user.uid, patch).catch(() => {
            seenInitThisLoad = false
          })
        }
        // 註冊成功(或回訪)且有訪客時完成、還沒發的每日任務 → 補發今天的份。
        if (!guestDailyPaidThisLoad && p && !p.isAnonymous && p.daily?.guest) {
          guestDailyPaidThisLoad = true
          void payGuestDaily(user.uid, todayStr(), DAILY_REWARD)
            .then((n) => {
              if (n <= 0) return
              useAchievementStore.getState().pushReward({
                icon: '💎',
                title: `每日任務補發　+${n * DAILY_REWARD} 💎`,
                sub: `註冊前今天完成的 ${n} 項`,
                dur: 5000,
              })
              void syncLeaderboard(user.uid)
            })
            .catch(() => {
              guestDailyPaidThisLoad = false
            })
        }
        // 補寫自己的公開名片一次/載入(回訪登入沒經過 syncLeaderboard → 名片會缺頭像/牌組/戰績)。
        if (!cardBackfilledThisLoad && p && !p.isAnonymous && (p.displayName ?? p.username)) {
          cardBackfilledThisLoad = true
          void writeCard(user.uid, cardFromProfile(p))
        }
        // Test account: keep everything unlocked (idempotent — only writes when
        // something is still missing, so the resulting update doesn't loop).
        if (p?.username === TEST_ACCOUNT) {
          const needCard = ALL_SPECIAL_CARD_IDS.some((id) => !p.unlocked.specialCards[id])
          const needAv = ALL_AVATAR_IDS.some((id) => !p.unlocked.avatars[id])
          const needStk = ALL_PAID_STICKER_IDS.some((id) => !p.unlocked.emojis?.[id])
          if (needCard || needAv || needStk) void unlockAll(user.uid, ALL_SPECIAL_CARD_IDS, ALL_AVATAR_IDS, ALL_PAID_STICKER_IDS)
        }
      })
      set({ _profileUnsub: punsub })
    })
    set({ _authUnsub: unsub })
  },

  ensureAccount: async () => {
    if (!isFirebaseConfigured()) return
    const user = await ensureUser()
    await ensureProfile(user.uid, user.isAnonymous)
  },

  register: async (username, password) => {
    const ve = validateUsername(username) ?? validatePassword(password)
    if (ve) return { ok: false, error: ve }
    try {
      const user = await registerLink(username, password)
      // linkWithCredential upgrades the same uid in place — onAuthStateChanged
      // does NOT fire, so push the now-registered state immediately (otherwise
      // the top-left stays "登入/註冊" until a refresh).
      set({ isAnonymous: user.isAnonymous, email: user.email ?? null })
      await ensureProfile(user.uid, false)
      await reserveUsername(username, user.uid)
      await setUsername(user.uid, username)
      // Seed the display name from the account name; editable later in 個人化設定.
      await setDisplayName(user.uid, username)
      // Push any progress accrued while anonymous onto the leaderboards now.
      void syncLeaderboard(user.uid)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: mapAuthError(e) }
    }
  },

  login: async (username, password) => {
    const ve = validateUsername(username)
    if (ve) return { ok: false, error: ve }
    try {
      await authLogin(username, password)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: mapAuthError(e) }
    }
  },

  loginWithGoogle: async () => {
    try {
      const user = await authLoginWithGoogle()
      // Same-uid link (anonymous → Google) doesn't fire onAuthStateChanged;
      // push the registered state now so the UI updates without a refresh.
      set({ uid: user.uid, isAnonymous: user.isAnonymous, email: user.email ?? null })
      await ensureProfile(user.uid, false)
      const name = await fetchDisplayName(user.uid)
      // Returning Google user: push existing progress to the boards now. A first-
      // timer (no name yet) gets synced by chooseDisplayName instead.
      if (name) void syncLeaderboard(user.uid)
      // Prefill the name picker with the Google account name (often the player's
      // real name, may be Chinese) so first-timers can just confirm.
      return { ok: true, needsName: !name, suggestedName: (user.displayName ?? '').slice(0, 12) }
    } catch (e) {
      return { ok: false, error: mapAuthError(e) }
    }
  },

  chooseDisplayName: async (name) => {
    const ve = validateDisplayName(name)
    if (ve) return { ok: false, error: ve }
    const uid = get().uid
    if (!uid) return { ok: false, error: '尚未登入，請重新登入' }
    try {
      await setDisplayName(uid, name)
      void syncLeaderboard(uid)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: mapAuthError(e) }
    }
  },

  saveDisplayName: async (name) => {
    const ve = validateDisplayName(name)
    if (ve) return { ok: false, error: ve }
    if (!isFirebaseConfigured()) return { ok: false, error: '離線中無法變更' }
    // Guests must not set a display name — it would make them look "logged in"
    // (the top-left bar keys off a registered account). Log in first.
    if (get().isAnonymous || !get().uid) return { ok: false, error: '登入後才能設定顯示名稱' }
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (!uid) return { ok: false, error: '需要帳號' }
    try {
      await setDisplayName(uid, name)
      // Renaming updates the denormalized name already shown on the boards.
      void syncLeaderboard(uid)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: mapAuthError(e) }
    }
  },

  logout: async () => {
    // Remove our presence WHILE still authed (owner-write rule) so everyone sees
    // −1 immediately; after signOut we're unauthenticated and couldn't delete it,
    // leaving it to expire over ~10 min. Best-effort — never block logout on it.
    const uid = get().uid
    if (uid) await clearPresence(uid)
    // 這台不再收這個帳號的手機通知(同樣要趁還登入著刪;FRIENDS-SPEC §2.5)
    if (uid) await removeDeviceSub(uid)
    await authLogout()
  },

  markTutorialSeen: async () => {
    if (!isFirebaseConfigured()) return
    if (get().profile?.tutorialSeen) return // already set — no write
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (uid) await persistTutorialSeen(uid)
  },

  saveLoadout: async (ids) => {
    if (!isFirebaseConfigured()) return
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (uid) {
      await setSpecialLoadout(uid, ids)
      void syncCard(uid) // 更新公開名片的預設牌組(#5)
    }
  },

  saveFireLoadout: async (ids) => {
    const prof = get().profile
    if (prof) set({ profile: { ...prof, equipped: { ...prof.equipped, fireCards: ids } } })
    if (!isFirebaseConfigured()) return
    const uid = get().uid
    if (uid) await setFireLoadout(uid, ids)
  },

  saveAvatar: async (id) => {
    if (!isFirebaseConfigured()) return
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (uid) {
      await setAvatar(uid, id)
      // Changing the avatar must refresh the denormalized 頭像 on the boards too
      // (same as renaming does) — otherwise the leaderboard keeps the old art.
      void syncLeaderboard(uid)
    }
  },

  saveAchievements: async (ids) => {
    if (!isFirebaseConfigured()) return
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (uid) {
      await setEquippedAchievements(uid, ids)
      void syncCard(uid) // 展示成就變更 → 更新公開名片(#5/#2)
    }
  },

  recordStageClear: async (subId, reward) => {
    if (!isFirebaseConfigured()) return
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (!uid) return
    // maxStageCleared = the furthest-reached sub-stage (for map gating).
    const cur = get().profile?.progress.maxStageCleared ?? null
    const maxStageCleared = cur && subStageOrder(cur) >= subStageOrder(subId) ? cur : subId
    await persistStageClear(uid, {
      subId,
      maxStageCleared,
      cardId: reward.card,
      avatarId: reward.avatar,
      diamonds: reward.diamonds,
    })
    // Also announce every reward through the shared queue (toast + sound) — the
    // 通關 modal already reveals them, but the pops give the "earned" feel. Order:
    // 特殊牌 → 頭像 → 鑽石 (→ 成就). Card/avatar toasts show the REAL unlocked art.
    const notify = useAchievementStore.getState().pushReward
    if (reward.card) notify({ art: { kind: 'card', id: reward.card }, title: `解鎖特殊牌「${getSpecialCard(reward.card)?.name ?? reward.card}」` })
    if (reward.avatar) notify({ art: { kind: 'avatar', id: reward.avatar }, title: `解鎖頭像「${AVATARS.find((a) => a.id === reward.avatar)?.name ?? reward.avatar}」` })
    if (reward.diamonds > 0) notify({ icon: '💎', title: `過關獎勵　+${reward.diamonds} 💎` })
    void syncLeaderboard(uid)
  },

  saveActiveSeries: async (series) => {
    if (!isFirebaseConfigured()) return
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (uid) await persistActiveSeries(uid, series)
  },

  recordMatchResult: async (category, won, opts) => {
    if (!isFirebaseConfigured()) return
    // 這場的成就計數(限定房勝場 / 比分 / 知己知彼 / 夜貓子…)要在第一個 await 之前拿,之後 engine 可能已經換成下一局。
    // silentDaily = 開 app 時補判上次關掉的局 → 不算(那場的 engine 早就沒了,時間也不是那時候)。
    const end = opts?.silentDaily ? null : takeMatchEnd(won)
    if (!opts?.silentDaily) set({ lastMatchGoal: null }) // 先清掉上一場的,下面算得出來才放
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (!uid) return
    // ⚠️ 防洗戰績:profile 尚未載入時 stats 會讀成空 {},read-modify-write 會把
    // soloGames/pvpGames… 覆寫成 1/0,洗掉真實累積。未載入就不寫(boot 補判改為等
    // profile 載入後才呼叫,見 App.whenProfileReady)。
    if (!get().profile) return
    // 好友間戰績(FRIENDS-SPEC §8.3):跟真人勝負同一個出口,同樣只算一次
    // 這場沒打完(engine 還沒 ended)= 有人中離:贏 = 對方跑了、輸 = 我跑了 →「近10場」標(中離)
    const quit = !!end?.engine && end.engine.phase !== 'ended'
    if (category === 'pvp') void recordH2h(uid, won, !!opts?.silentDaily, quit).catch(() => {})
    const prof = get().profile!
    const s = achStatsOf(prof) // stats + 主線大關數 / 付費貼圖 / 累計鑽石(只拿來算,不寫回)
    // Absolute stat values (streak resets → read-modify-write).
    const next: Record<string, number> = {
      [`${category}Games`]: (s[`${category}Games`] ?? 0) + 1,
      [`${category}Wins`]: (s[`${category}Wins`] ?? 0) + (won ? 1 : 0),
    }
    if (category === 'pvp') {
      const streak = won ? (s.pvpStreak ?? 0) + 1 : 0
      next.pvpStreak = streak
      next.pvpBestStreak = Math.max(s.pvpBestStreak ?? 0, streak)
      // 谷底反彈:真人連敗 3 場以上後拿下一勝(隱藏)
      const lose = s.pvpLoseStreak ?? 0
      next.pvpLoseStreak = won ? 0 : lose + 1
      if (won && lose >= 3) next.bounceBack = (s.bounceBack ?? 0) + 1
    } else {
      // 人機殺手:電腦對戰(含主線)連勝
      const streak = won ? (s.soloStreak ?? 0) + 1 : 0
      next.soloStreak = streak
      next.soloBestStreak = Math.max(s.soloBestStreak ?? 0, streak)
    }
    // 戰績頁「限定房」格:每種玩法的場次 / 勝(真人、電腦都算;這版上線才開始記)
    const limMode = end?.engine?.mode
    if (limMode) {
      next[limStatKey(limMode, 'Games')] = (s[limStatKey(limMode, 'Games')] ?? 0) + 1
      next[limStatKey(limMode, 'Wins')] = (s[limStatKey(limMode, 'Wins')] ?? 0) + (won ? 1 : 0)
    }
    // 快速配對(真人或人機)完成的場數 → 新手成就「以牌會友」。朋友房不算。
    if (opts?.quick) next.quickGames = (s.quickGames ?? 0) + 1
    // 第三階段:這場的成就計數(限定房裡,成就標了不算的 key 跳過)+ 對局中還沒寫的計數
    if (end) {
      for (const [k, n] of Object.entries(end.inc)) {
        if (end.engine?.mode && !statKeyCountsInLimited(k)) continue
        next[k] = (next[k] ?? s[k] ?? 0) + n
      }
    }
    Object.assign(next, takePendingAch({ ...s, ...next }))
    // Detect 連勝/場次/勝場/電腦/比分… tiers (牌型 tiers are handled live in reportHandPlayed;
    // 主線 / 鑽石 / 貼圖 / 簽到 由 profile 訂閱判 → matchFamilies 排除).
    const metrics = statMetrics({ ...s, ...next })
    const { updated, newly } = detectUnlocks(prof.unlocked.achievements ?? {}, metrics, matchFamilies)
    // 結算畫面「快要達成」:結算彈窗約 0.55 秒後才開,所以在寫入(await)之前先算好放進 store。
    // 排除本場剛解鎖的(含對局中即時解鎖的狹路相逢等);背景補判(silentDaily)不動它。
    if (!opts?.silentDaily) {
      const just = [...newly.map((u) => u.id), ...liveUnlockedThisMatch]
      const tiers: Record<string, number> = {}
      for (const fam of ACHIEVEMENTS) tiers[fam.id] = earnedTier(fam, updated[fam.id], metrics[fam.metric])
      // 連勝的「快要達成」看「目前連勝」(成就本身記最佳連勝;斷了就不該說 2/3)
      // 人機殺手 / 全勤獎同理:看目前連勝、目前連續簽到
      const progress = {
        ...metrics,
        streak: next.pvpStreak ?? s.pvpStreak ?? 0,
        soloStreak: next.soloStreak ?? s.soloStreak ?? 0,
        signin: currentSigninStreak(s, todayStr()),
      }
      set({ lastMatchGoal: nearestGoal(tiers, progress, just) })
    }
    liveUnlockedThisMatch.clear()
    await persistMatchRecord(uid, next, updated, unlockTimes(newly, Date.now()))

    // 每日任務發鑽 (#6): 達成即自動發,走同一個 toast 佇列(獎勵先於成就)。訪客不發。
    //   完成任意一場對戰 +5(pvp/電腦/主線都算)、真人獲勝 1 場 +5、真人獲勝 2 場 +5。
    let reward: PvpReward | null = null
    const p = get().profile
    // silentDaily:boot 補判(reconcileAbandonedLocal)只記戰績,不發每日獎/不跳 toast——
    // 背景補判一場「關分頁的敗場」不該算「完成一場對戰」領獎、更不該在重開時莫名跳 toast。
    // 訪客:只記完成旗標(guest = true),不發鑽、不跳 toast;每日任務按鈕亮紅點,註冊後補發今天的份。
    if (uid && p && p.isAnonymous && !opts?.silentDaily) {
      const today = todayStr()
      const d = p.daily?.date === today ? p.daily : undefined
      const day = { date: today, signin: !!d?.signin, match: true, pvpWin1: !!d?.pvpWin1, pvpWin2: !!d?.pvpWin2 }
      if (category === 'pvp' && won) {
        if (!day.pvpWin1) day.pvpWin1 = true
        else day.pvpWin2 = true
      }
      const changed = !d || !d.match || day.pvpWin1 !== !!d.pvpWin1 || day.pvpWin2 !== !!d.pvpWin2
      if (changed) await recordGuestDaily(uid, day).catch(() => {})
    }
    if (uid && p && !p.isAnonymous && !opts?.silentDaily) {
      const today = todayStr()
      const d = p.daily?.date === today ? p.daily : undefined
      const day = {
        date: today,
        signin: !!d?.signin,
        match: !!d?.match,
        pvpWin1: !!d?.pvpWin1,
        pvpWin2: !!d?.pvpWin2,
      }
      const toasts: { title: string }[] = []
      let total = 0
      if (!day.match) {
        day.match = true
        total += DAILY_REWARD
        toasts.push({ title: `每日任務：完成一場對戰　+${DAILY_REWARD} 💎` })
      }
      if (category === 'pvp' && won) {
        if (!day.pvpWin1) {
          day.pvpWin1 = true
          total += DAILY_REWARD
          toasts.push({ title: `每日任務：真人對戰獲勝一場　+${DAILY_REWARD} 💎` })
          reward = { amount: DAILY_REWARD, count: 1, capped: false }
        } else if (!day.pvpWin2) {
          day.pvpWin2 = true
          total += DAILY_REWARD
          toasts.push({ title: `每日任務：真人對戰獲勝二場　+${DAILY_REWARD} 💎` })
          reward = { amount: DAILY_REWARD, count: 2, capped: false }
        } else {
          reward = { amount: 0, count: PVP_WIN_CAP, capped: true } // 今日真人勝已領滿
        }
      }
      if (total > 0) {
        await grantDailyReward(uid, total, day)
        toasts.forEach((t) => useAchievementStore.getState().pushReward({ icon: '💎', title: t.title }))
      }
    }
    set({ lastPvpReward: reward })

    useAchievementStore.getState().push(newly)
    void syncLeaderboard(uid)
  },

  claimDailySignin: async () => {
    // 由「點每日任務」這個手勢觸發(音效已解鎖、profile 也已載入)→ 比登入自動發穩。
    if (!isFirebaseConfigured() || signinGrantedThisLoad) return
    const uid = get().uid
    const p = get().profile
    if (!uid || !p) return
    const today = todayStr()
    if (p.daily?.date === today && p.daily?.signin) return // 今天已領
    signinGrantedThisLoad = true
    const d = p.daily?.date === today ? p.daily : undefined
    // 全勤獎:連續簽到天數(訪客也記;解鎖由 profile 訂閱判)
    void persistMatchRecord(uid, signinStreakAfter(p.stats ?? {}, today), {}).catch(() => {})
    if (p.isAnonymous) {
      // 訪客:記下「今天簽到了」但不發鑽(註冊後補發)。
      await recordGuestDaily(uid, { date: today, signin: true, match: !!d?.match, pvpWin1: !!d?.pvpWin1, pvpWin2: !!d?.pvpWin2 }).catch(() => {
        signinGrantedThisLoad = false
      })
      return
    }
    try {
      await grantDailyReward(uid, DAILY_REWARD, {
        date: today,
        signin: true,
        match: !!d?.match,
        pvpWin1: !!d?.pvpWin1,
        pvpWin2: !!d?.pvpWin2,
      })
      // 5 秒特製 toast + 入帳音(reward 音)。
      useAchievementStore.getState().pushReward({ icon: '💎', title: `每日簽到　+${DAILY_REWARD} 💎`, dur: 5000 })
    } catch {
      signinGrantedThisLoad = false // 失敗 → 允許再試
    }
  },

  reportHandPlayed: async (metric, matchCount) => {
    if (!isFirebaseConfigured()) return
    const uid = get().uid
    if (!uid) return // never blocks a pick; only tallies for a real account
    const p = get().profile
    if (!p) return
    const s = achStatsOf(p)
    const key = `best${metric[0].toUpperCase()}${metric.slice(1)}`
    const best = Math.max(s[key] ?? 0, matchCount)
    if (best <= (s[key] ?? 0)) return // not a new single-match record → nothing to unlock
    const metrics = statMetrics({ ...s, [key]: best })
    const { updated, newly } = detectUnlocks(p.unlocked.achievements ?? {}, metrics, matchFamilies)
    await persistMatchRecord(uid, { [key]: best }, updated, unlockTimes(newly, Date.now()))
    newly.forEach((u) => liveUnlockedThisMatch.add(u.id))
    useAchievementStore.getState().push(newly)
    if (newly.length) void syncLeaderboard(uid) // 只有階數變了,徽章大師分數才會變
  },

  reportSfDuel: async () => {
    if (!isFirebaseConfigured()) return
    const uid = get().uid
    if (!uid) return // never blocks play; only tallies for a real account
    const p = get().profile
    if (!p) return
    const s = achStatsOf(p)
    const nextCount = (s.sfDuel ?? 0) + 1
    const metrics = statMetrics({ ...s, sfDuel: nextCount })
    const { updated, newly } = detectUnlocks(p.unlocked.achievements ?? {}, metrics, matchFamilies)
    await persistMatchRecord(uid, { sfDuel: nextCount }, updated, unlockTimes(newly, Date.now()))
    newly.forEach((u) => liveUnlockedThisMatch.add(u.id))
    useAchievementStore.getState().push(newly)
    if (newly.length) void syncLeaderboard(uid) // 只有階數變了,徽章大師分數才會變
  },

  reportAchEvents: async (keys) => {
    if (!isFirebaseConfigured() || !keys.length) return
    for (const k of keys) pendingAch[k] = (pendingAch[k] ?? 0) + 1
    const uid = get().uid
    const p = get().profile
    if (!uid || !p) return // 留在記憶體,結算時一起寫
    const s = achStatsOf(p)
    const preview: Record<string, number> = {}
    for (const [k, n] of Object.entries(pendingAch)) preview[k] = (s[k] ?? 0) + n
    const { updated, newly } = detectUnlocks(p.unlocked.achievements ?? {}, statMetrics({ ...s, ...preview }), matchFamilies)
    if (!newly.length) return // 沒跨門檻 → 先記著,結算一次寫(§4)
    const patch = takePendingAch(s) // 跨門檻 → 立刻寫(含之前累積的),通知馬上跳
    await persistMatchRecord(uid, patch, updated, unlockTimes(newly, Date.now()))
    newly.forEach((u) => liveUnlockedThisMatch.add(u.id))
    useAchievementStore.getState().push(newly)
    void syncLeaderboard(uid)
  },

  claimAchievements: async (ids) => {
    if (!isFirebaseConfigured()) return 0
    const uid = get().uid
    const p = get().profile
    if (!uid || !p || p.isAnonymous) return 0 // 訪客:照樣記錄,註冊後才能領
    const claims = claimsOf(p).filter((c) => !ids || ids.includes(c.id))
    if (!claims.length) return 0
    const paid = await claimAchievementRewards(
      uid,
      claims.map((c) => ({ id: c.id, to: c.to })),
      (id, from, to) => {
        const fam = getAchievement(id)
        return fam ? rewardBetween(fam, from, to) : 0
      },
    )
    if (paid > 0) {
      const one = claims.length === 1 ? getAchievement(claims[0].id) : undefined
      useAchievementStore.getState().pushReward({ icon: '💎', title: `成就獎勵　+${paid} 💎`, sub: one ? one.name : `共 ${claims.length} 個成就` })
      void syncLeaderboard(uid) // 積鑽達人
    }
    return paid
  },

  markSeen: (patch) => {
    const uid = get().uid
    const p = get().profile
    if (!isFirebaseConfigured() || !uid || !p?.seen.init) return
    void persistMarkSeen(uid, patch).catch(() => {})
  },

  markDailySeen: () => {
    const p = get().profile
    if (!p || !p.isAnonymous) return
    const today = todayStr()
    const signinNow = !(p.daily?.date === today && p.daily?.signin) ? 1 : 0 // 這次點擊會補記簽到
    const v = `${today}:${dailyDoneCount(p, today) + signinNow}`
    if (p.seen.daily !== v) get().markSeen({ daily: v })
  },

  buySticker: async (id) => {
    if (!isFirebaseConfigured()) return { ok: false, error: '離線中無法購買' }
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (!uid) return { ok: false, error: '需要帳號' }
    const p = get().profile
    if (p?.unlocked.emojis?.[id]) return { ok: false, error: '已擁有' }
    const sticker = getSticker(id)
    if (!sticker) return { ok: false, error: '找不到貼圖' }
    const price = stickerPrice(sticker)
    if ((p?.diamonds ?? 0) < price) return { ok: false, error: '鑽石不足' }
    await persistBuySticker(uid, id, price)
    return { ok: true }
  },

  buyTheme: async (id) => {
    if (!isFirebaseConfigured()) return { ok: false, error: '離線中無法購買' }
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    if (!uid) return { ok: false, error: '需要帳號' }
    const theme = THEMES[id]
    if (!theme || theme.price <= 0) return { ok: false, error: '找不到主題' }
    const p = get().profile
    if (p?.unlocked.themes?.[id]) return { ok: false, error: '已擁有' }
    if ((p?.diamonds ?? 0) < theme.price) return { ok: false, error: '鑽石不足' }
    await persistBuyTheme(uid, id, theme.price)
    return { ok: true }
  },

  startThemeTrial: async (id) => {
    if (!isFirebaseConfigured()) return false
    let uid = get().uid
    if (!uid) {
      await get().ensureAccount()
      uid = get().uid
    }
    const prof = get().profile
    if (!uid || !prof || !canStartTrial(prof, id)) return false
    const until = Date.now() + TRIAL_MS
    // 樂觀更新:畫面馬上換;寫回帳號不等(離線時 RTDB 會等連上才送,不卡畫面)
    set({ profile: { ...prof, themeTrials: { ...(prof.themeTrials ?? {}), [id]: until }, equipped: { ...prof.equipped, theme: id } } })
    void persistStartThemeTrial(uid, id, until).catch(() => {})
    return true
  },

  equipTheme: async (id) => {
    const prof = get().profile
    const t = getTheme(id)
    if (t.price > 0 && !(prof && canUseTheme(prof, t.id))) return
    // 樂觀更新:themeStore 跟著 profile 走,畫面立刻換
    if (prof) set({ profile: { ...prof, equipped: { ...prof.equipped, theme: t.id } } })
    if (!isFirebaseConfigured()) return
    const uid = get().uid
    if (uid) await persistSetTheme(uid, t.id)
  },
}))

/**
 * Recompute this account's three leaderboard scores from the freshly-committed
 * profile and push the denormalized snapshot. Registered accounts only (guests
 * have no persistent identity). Best-effort: never blocks/throws into the caller.
 */
async function syncLeaderboard(uid: string): Promise<void> {
  try {
    const p = await fetchProfile(uid)
    if (!p || p.isAnonymous) return
    const displayName = p.displayName ?? p.username
    if (!displayName) return
    const maxStage = p.progress.maxStageCleared
    const order = maxStage ? subStageOrder(maxStage) : -1
    const stage =
      maxStage && order >= 0
        ? { score: order + 1, subId: maxStage, clearedAt: p.progress.stageClearedAt[maxStage] ?? 0 }
        : null
    const tiers = earnedTiers(p)
    const achievements = ACHIEVEMENTS.reduce((sum, f) => sum + Math.min(maxTier(f), tiers[f.id] ?? 0), 0)
    // Lifetime diamonds: use the tally, but floor it at the current balance for
    // legacy accounts that earned before the tally existed (one-time backfill so
    // it stays monotonic afterwards — spending must never drop the score).
    let diamonds = p.stats.diamondsEarned ?? 0
    if (diamonds < p.diamonds) {
      diamonds = p.diamonds
      await setDiamondsEarned(uid, diamonds)
    }
    await writeLeaderboard(uid, {
      displayName,
      avatarId: p.equipped.avatar,
      stage,
      wins: p.stats.pvpWins ?? 0,
      achievements,
      diamonds,
    })
    // 我的成績剛變動 → 下次進排行榜要重抓(不然看到的是舊快取)。
    useLeaderboardCache.getState().markDirty()
    // 同步公開名片(#5):頭像/名/牌組/戰績,供別人的資訊卡讀取。lastOnline 由 presence 管。
    await writeCard(uid, cardFromProfile(p))
  } catch {
    /* leaderboard is best-effort — a failed write must never break the game flow */
  }
}

/** Build the public name-card fields from a profile (#5). */
function cardFromProfile(p: Profile): CardProfileFields {
  const s = p.stats ?? {}
  return {
    displayName: p.displayName ?? p.username ?? '玩家',
    avatarId: p.equipped.avatar,
    loadout: p.equipped.specialCards ?? [],
    // 展示成就(2026-12 起):存「成就 id」,自動顯示目前最高階。
    achievements: showcaseOf(p),
    pvp: {
      games: s.pvpGames ?? 0,
      wins: s.pvpWins ?? 0,
      streak: s.pvpStreak ?? 0,
      bestStreak: s.pvpBestStreak ?? 0,
    },
    solo: { games: s.soloGames ?? 0, wins: s.soloWins ?? 0 },
  }
}

/** Refresh only the public name-card (used where the leaderboard sync isn't — e.g.
 *  changing the preset deck). Registered players only; best-effort. */
async function syncCard(uid: string): Promise<void> {
  try {
    const p = await fetchProfile(uid)
    if (!p || p.isAnonymous || !(p.displayName ?? p.username)) return
    await writeCard(uid, cardFromProfile(p))
  } catch {
    /* best-effort */
  }
}

function mapAuthError(e: unknown): string {
  const code = (e as { code?: string })?.code ?? ''
  switch (code) {
    case 'auth/email-already-in-use':
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':
      return '這個帳號已被註冊，請換一個或改用登入'
    case 'auth/weak-password':
      return '密碼至少 6 個字'
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/invalid-login-credentials':
      return '帳號或密碼錯誤'
    case 'auth/too-many-requests':
      return '嘗試太多次，請稍後再試'
    case 'auth/network-request-failed':
      return '網路連線失敗，請檢查網路'
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return '已取消登入'
    case 'auth/popup-blocked':
      return '瀏覽器擋住了登入視窗，請允許彈出視窗後再試'
    case 'auth/unauthorized-domain':
      return '此網域尚未開放 Google 登入（請在 Firebase 後台加入授權網域）'
    case 'auth/operation-not-supported-in-this-environment':
      return '目前的瀏覽器不支援 Google 登入，請改用 Safari / Chrome 開啟'
    default:
      return '發生錯誤，請再試一次'
  }
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __platform: typeof usePlatformStore }).__platform = usePlatformStore
}
