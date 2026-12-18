import { create } from 'zustand'
import type { ReplayEntry } from '../net/replays'
import type { LimitedMode } from '../game/limited'

export type Screen = 'menu' | 'howto' | 'settings' | 'personalize' | 'leaderboard' | 'game' | 'tutorial' | 'campaign' | 'campaignStages'
export type GameMode = 'ai' | 'host' | 'guest'
/** 商城頁籤:貼圖|道具|主畫面(FRIENDS-SPEC §8.1) */
export type ShopTab = 'sticker' | 'item' | 'home'

export interface Settings {
  music: boolean
  musicVolume: number
  /** 主畫面主題有專屬音樂時要不要播(關掉 = 主畫面照放原本的 lobby 曲) */
  themeMusic: boolean
  sfx: boolean
  sfxVolume: number
  cardBack: string // theme key, e.g. 'blue'
  table: string // theme key, e.g. 'red-velvet'
}

const SETTINGS_KEY = 'shp.settings'

const defaultSettings: Settings = {
  music: true, // 2026-12-04 背景音樂上線,預設開
  musicVolume: 0.5,
  themeMusic: true,
  sfx: true,
  sfxVolume: 0.7,
  cardBack: 'blue',
  table: 'red-velvet',
}

/** 音樂上線前,舊玩家存下的 settings 裡 music 一定是 false(當時開關鎖著、預設關)。
 *  第一次載入新版時強制改成開一次;之後玩家自己關掉就尊重他。 */
const MUSIC_ON_MIGRATED = 'shp.musicOnV1'

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    const s: Settings = raw ? { ...defaultSettings, ...JSON.parse(raw) } : { ...defaultSettings }
    if (!localStorage.getItem(MUSIC_ON_MIGRATED)) {
      localStorage.setItem(MUSIC_ON_MIGRATED, '1')
      if (raw && !s.music) {
        s.music = true
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
      }
    }
    return s
  } catch {
    /* ignore */
  }
  return defaultSettings
}

interface AppState {
  screen: Screen
  settings: Settings
  /** Pending game launch config, consumed by Game screen. `special` = special-
   *  card room (loadout + pre-match pick + in-game activation). `timeLimit` =
   *  per-turn seconds (SPEC §15 / #9 create-match config). */
  pendingGame: { mode: GameMode; roomId?: string; special?: boolean; timeLimit?: number; campaignSubId?: string; casualBot?: boolean; limited?: LimitedMode } | null
  /** Room type chosen for 自由匹配; non-null = the matchmaking OVERLAY is showing
   *  (rendered on top of the menu, not a separate screen). */
  matchType: 'normal' | 'special' | 'limited' | null
  /** Live code being spectated; non-null = the SpectatorGame overlay is showing
   *  (full-open read-only table on top of the menu). §4.3 */
  spectateCode: string | null
  /** Replay being watched; non-null = the ReplayViewer overlay is showing (full-open
   *  read-only table + transport bar). Carries the full record (moves 已在清單裡)→ 直接回放。§6.4 */
  replayData: ReplayEntry | null
  /** A room code from a /?room= deep link, held until the identity gate resolves. */
  pendingRoom: string | null
  /** Room type of a deep-linked room (from ?type=), shown before joining. */
  pendingRoomType: 'normal' | 'special' | null
  /** Per-turn seconds of a deep-linked room (from ?time=). */
  pendingRoomTime: number | null
  /** Show the "register to keep your progress" prompt (set on a campaign clear
   *  while still anonymous; #9). */
  upgradePrompt: boolean
  /** 註冊提示的內文(null = 預設的過關版)。 */
  upgradeMsg: string | null
  /** 從某個個人化頁籤(例:成就)叫出註冊 → 註冊成功或取消後回到這個頁籤;null = 留在主畫面。 */
  authReturnTab: string | null
  /** AccountButton opens the register form when it sees this on the menu. */
  wantRegister: boolean
  /** AccountButton fires Google login when it sees this on the menu (from the
   *  upgrade prompt's 使用 Google 登入). */
  wantGoogle: boolean
  /** 聊天 CTA 觸發：AccountButton 看到這些旗標就開對應彈窗(每日任務/賽事回放/商城)。 */
  wantDaily: boolean
  wantReplays: boolean
  wantShop: boolean
  /** 開商城時要落在哪個頁籤(「好友已滿」的〔去購買〕→ item);AccountButton 讀完清空 */
  shopTab: ShopTab | null
  /** 好友功能要登入(資訊卡〔登入 / 註冊〕、?addfriend= 連結):AccountButton 開「登入 / 註冊」視窗 */
  wantLogin: boolean
  /** ?addfriend=代碼 深連結,登入後彈對方資訊卡(FRIENDS-SPEC §2.2 頁籤三) */
  pendingAddFriend: string | null
  /** 聊天 CTA 導個人化時要落在哪個頁籤(avatar/stats/achievements/cards/emoji)；Personalize 讀完清空。 */
  personalizeTab: string | null
  go: (screen: Screen) => void
  /** limited = 對戰電腦打限定房時的玩法(開房那一刻決定) */
  launchGame: (cfg: { mode: GameMode; roomId?: string; special?: boolean; timeLimit?: number; campaignSubId?: string; casualBot?: boolean; limited?: LimitedMode }) => void
  /** Show the free-match overlay for a room type (一般/特殊/限定) — stays over the menu. */
  openMatchmaking: (type: 'normal' | 'special' | 'limited') => void
  /** Close the free-match overlay (manual 取消 → back to the menu underneath). */
  closeMatchmaking: () => void
  /** Open/close the spectate overlay for a live code (§4.3). */
  openSpectate: (code: string) => void
  closeSpectate: () => void
  openReplay: (rec: ReplayEntry) => void
  closeReplay: () => void
  setPendingRoom: (code: string | null, type?: 'normal' | 'special' | null, time?: number | null) => void
  updateSettings: (patch: Partial<Settings>) => void
  askUpgrade: (opts?: { msg?: string; returnTab?: string }) => void
  dismissUpgrade: () => void
  /** 註冊流程結束(成功或取消)→ 有 authReturnTab 就回到那個個人化頁籤。 */
  returnAfterAuth: () => void
  /** From the upgrade prompt's 遊戲帳號註冊: go to the menu and flag the register form. */
  requestRegister: () => void
  clearRegister: () => void
  /** From the upgrade prompt's 使用 Google 登入: go to the menu and flag Google login. */
  requestGoogle: () => void
  clearGoogle: () => void
  /** 聊天 CTA：開每日任務/賽事回放/商城(回主畫面設旗標,AccountButton 開彈窗);個人化指定頁籤。 */
  openDaily: () => void
  clearDaily: () => void
  openReplays: () => void
  clearReplays: () => void
  openShop: (tab?: ShopTab) => void
  clearShop: () => void
  requestLogin: () => void
  clearLogin: () => void
  setPendingAddFriend: (code: string | null) => void
  openPersonalize: (tab?: string) => void
  clearPersonalizeTab: () => void
}

export const useAppStore = create<AppState>((set, get) => ({
  screen: 'menu',
  settings: loadSettings(),
  pendingGame: null,
  matchType: null,
  spectateCode: null,
  replayData: null,
  pendingRoom: null,
  pendingRoomType: null,
  pendingRoomTime: null,
  upgradePrompt: false,
  upgradeMsg: null,
  authReturnTab: null,
  wantRegister: false,
  wantGoogle: false,
  wantDaily: false,
  wantReplays: false,
  wantShop: false,
  shopTab: null,
  wantLogin: false,
  pendingAddFriend: null,
  personalizeTab: null,
  go: (screen) => set({ screen }),
  launchGame: (cfg) => set({ pendingGame: cfg, screen: 'game' }),
  openMatchmaking: (type) => set({ matchType: type }),
  closeMatchmaking: () => set({ matchType: null }),
  openSpectate: (code) => set({ spectateCode: code }),
  closeSpectate: () => set({ spectateCode: null }),
  openReplay: (rec) => set({ replayData: rec }),
  closeReplay: () => set({ replayData: null }),
  setPendingRoom: (code, type = null, time = null) =>
    set({ pendingRoom: code, pendingRoomType: type, pendingRoomTime: time }),
  askUpgrade: (opts) => set({ upgradePrompt: true, upgradeMsg: opts?.msg ?? null, authReturnTab: opts?.returnTab ?? null }),
  // 在提示框直接取消 → 沒離開原畫面,清掉回程
  dismissUpgrade: () => set({ upgradePrompt: false, upgradeMsg: null, authReturnTab: null }),
  returnAfterAuth: () => {
    const tab = get().authReturnTab
    if (tab) set({ authReturnTab: null, personalizeTab: tab, screen: 'personalize' })
  },
  requestRegister: () => set({ upgradePrompt: false, wantRegister: true, screen: 'menu' }),
  clearRegister: () => set({ wantRegister: false }),
  requestGoogle: () => set({ upgradePrompt: false, wantGoogle: true, screen: 'menu' }),
  clearGoogle: () => set({ wantGoogle: false }),
  openDaily: () => set({ wantDaily: true, screen: 'menu' }),
  clearDaily: () => set({ wantDaily: false }),
  openReplays: () => set({ wantReplays: true, screen: 'menu' }),
  clearReplays: () => set({ wantReplays: false }),
  openShop: (tab) => set({ wantShop: true, shopTab: tab ?? null, screen: 'menu' }),
  clearShop: () => set({ wantShop: false }),
  requestLogin: () => set({ wantLogin: true, screen: 'menu' }),
  clearLogin: () => set({ wantLogin: false }),
  setPendingAddFriend: (code) => set({ pendingAddFriend: code }),
  openPersonalize: (tab) => set({ personalizeTab: tab ?? null, screen: 'personalize' }),
  clearPersonalizeTab: () => set({ personalizeTab: null }),
  updateSettings: (patch) => {
    const next = { ...get().settings, ...patch }
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
    set({ settings: next })
  },
}))

if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __app: typeof useAppStore }).__app = useAppStore
}
