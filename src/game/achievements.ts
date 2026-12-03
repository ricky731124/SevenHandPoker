/**
 * Achievements (成就) — GAME CONTENT (每款遊戲重寫). Pure definitions + detection;
 * no React/Firebase. The portable machinery (persistence, notification queue,
 * display) lives in the platform/UI layers.
 *
 * 2026-12-01 擴充(docs/ACHIEVEMENTS-SPEC.md):
 *  - 五階 銅/銀/金/白金/鑽石(每階 1 分),階數依成就而定(1~5 階);隱藏成就只有 1 階、紫框。
 *  - 每個成就「家族」一個圖示 + 階級換顏色。
 *  - 連勝 / 遊玩 / 勝場 = 真人(pvp)才計;電腦場另計;牌型 = 全模式都計(限定房除外)。
 *  - 已拿到的階數永不收回(門檻調高也保留)→ 顯示用 earnedTier = max(已存, 依數值算)。
 *
 * ⚠️ 新增成就:在 ACHIEVEMENTS 加一筆,填好 category / kind / short(≤8 字)/ detail /
 *    thresholds(1~5 個)/ scope / limitedOk;要隱藏就填 hidden.hint。圖示在 Badge.tsx 加一個 case。
 */
import { CATEGORY, evaluate } from './evaluate'
import type { Card } from './cards'
import type { GameState, PlayerId } from './state'

/** 0=未達成, 1=銅, 2=銀, 3=金, 4=白金, 5=鑽石 */
export type AchTier = 0 | 1 | 2 | 3 | 4 | 5
export const TIER_NAME_ZH = ['', '銅', '銀', '金', '白金', '鑽石'] as const
/** 領取獎勵(鑽石):每一階各自給一次。隱藏成就固定 HIDDEN_REWARD。 */
export const TIER_REWARD = [0, 5, 10, 20, 30, 50] as const
export const HIDDEN_REWARD = 20

/** 成就頁的分類頁籤(沒有成就的分類不顯示)。順序 = 頁籤順序。 */
export type AchCategory = 'record' | 'score' | 'hand' | 'special' | 'campaign' | 'collect' | 'social' | 'fun'
export const ACH_CATEGORIES: { id: AchCategory; label: string }[] = [
  { id: 'record', label: '戰績' },
  { id: 'score', label: '比分' },
  { id: 'hand', label: '牌型' },
  { id: 'special', label: '特殊' },
  { id: 'campaign', label: '主線' },
  { id: 'collect', label: '收藏' },
  { id: 'social', label: '社交' },
  { id: 'fun', label: '趣味' },
]

/** 算法:計次 / 單場最佳 / 連續 / 收集 / 現況(一次性 = 計次、1 階、門檻 1)。 */
export type AchKind = 'count' | 'best' | 'streak' | 'collect' | 'state'

/** Where a family's metric comes from. */
export type AchMetric =
  | 'anyGames'
  | 'anyWins'
  | 'quickGames'
  | 'streak'
  | 'games'
  | 'wins'
  | 'soloGames'
  | 'soloWins'
  | 'flush'
  | 'fullHouse'
  | 'quads'
  | 'straightFlush'
  | 'sfDuel'
  // ── 第三階段(2026-12-02;現況清單看成就總表 docs/ACHIEVEMENTS.md)──
  | 'ghostWins'
  | 'blankWins'
  | 'mixedWins'
  | 'fireWins'
  | 'soloStreak'
  | 'bounceBack'
  | 'comebackWins'
  | 'shutoutWins'
  | 'line3Wins'
  | 'closeWins'
  | 'royalFlush'
  | 'swapLuck'
  | 'peekLuck'
  | 'spyWins'
  | 'stagesCleared'
  | 'richDiamonds'
  | 'paidStickers'
  | 'signin'
  | 'lucky777'
  | 'nightOwl'
  | 'earlyBird'
export type HandTypeMetric = 'flush' | 'fullHouse' | 'quads' | 'straightFlush'

/** 每個指標存在 profile.stats 的哪個 key(單一真相;UI / 名片 / 偵測都讀這裡)。
 *  陣列 = 幾個 key 相加(例:任何對戰場數 = 真人 + 電腦,舊玩家不用補資料)。 */
export const METRIC_STAT_KEY: Record<AchMetric, string | string[]> = {
  anyGames: ['pvpGames', 'soloGames'],
  anyWins: ['pvpWins', 'soloWins'],
  quickGames: 'quickGames',
  streak: 'pvpBestStreak',
  games: 'pvpGames',
  wins: 'pvpWins',
  soloGames: 'soloGames',
  soloWins: 'soloWins',
  flush: 'bestFlush',
  fullHouse: 'bestFullHouse',
  quads: 'bestQuads',
  straightFlush: 'bestStraightFlush',
  sfDuel: 'sfDuel',
  ghostWins: 'ghostWins',
  blankWins: 'blankWins',
  mixedWins: 'mixedWins',
  fireWins: 'fireWins',
  soloStreak: 'soloBestStreak',
  bounceBack: 'bounceBack',
  comebackWins: 'comebackWins',
  shutoutWins: 'shutoutWins',
  line3Wins: 'line3Wins',
  closeWins: 'closeWins',
  royalFlush: 'royalFlush',
  swapLuck: 'swapLuck',
  peekLuck: 'peekLuck',
  spyWins: 'spyWins',
  // 下面四個不是對局寫的:由 profile 現況算(achStatsOf)/ 簽到時寫,見 PROFILE_METRICS
  stagesCleared: 'stagesCleared',
  richDiamonds: 'diamondsEarned',
  paidStickers: 'paidStickers',
  signin: 'signinBest',
  lucky777: 'lucky777',
  nightOwl: 'nightOwl',
  earlyBird: 'earlyBird',
}

/**
 * 不是在對局結算時變動的指標(主線通關、累計鑽石、付費貼圖、簽到)→ 由 profile 訂閱時偵測解鎖;
 * 結算 / 對局中的偵測要排除它們(不然兩邊同時判到會跳兩次通知)。
 */
export const PROFILE_METRICS: ReadonlySet<AchMetric> = new Set<AchMetric>(['stagesCleared', 'richDiamonds', 'paidStickers', 'signin'])

/** 某個 stats key 在限定房算不算(對局結算加計數時用;沒對應到成就 = 算)。 */
export function statKeyCountsInLimited(key: string): boolean {
  const fams = ACHIEVEMENTS.filter((a) => {
    const k = METRIC_STAT_KEY[a.metric]
    return Array.isArray(k) ? k.includes(key) : k === key
  })
  return fams.length === 0 || fams.some((a) => a.limitedOk)
}

export interface AchFamily {
  id: string
  name: string
  /** short symbol id for the badge art (tier recolours the frame) */
  icon: string
  metric: AchMetric
  category: AchCategory
  kind: AchKind
  /** 卡片上的簡易描述(≤8 字) */
  short: string
  /** 詳情彈窗的完整說明 */
  detail: string
  /** 各階門檻(1~5 個,由低到高) */
  thresholds: number[]
  scope: 'pvp' | 'solo' | 'all'
  /** 解鎖提示 / 詳情每一階的一句話 */
  desc: (n: number) => string
  /**
   * 限定房可解(LIMITED-ROOM-SPEC §10):限定房只算場數 / 勝場 / 連勝類,牌型成就一律不算。
   * ⚠️ 新增成就時要決定這個標記,預設關(不寫 = 限定房不算)。
   */
  limitedOk?: boolean
  /** 隱藏成就:未達成前顯示 ？？？ + 這句提示;只有 1 階、紫框、1 分。 */
  hidden?: { hint: string }
  /**
   * 結算「快要達成」:'first' = 還沒解就一律優先顯示(不看 70%);'never' = 不列。
   * 不寫 = 一般規則(≥70% 才列)。
   */
  nearGoal?: 'first' | 'never'
}

const PVP_NOTE = '（含快速配對、朋友房、限定房）'
const NO_LIMITED = '限定房不算。'
const NO_FORFEIT = '對手中離、斷線判你贏不算。'
const LIMITED_NOTE = '（真人、電腦、朋友房都算；對手中離判你贏也算）。'
const LIMITED_TH = [5, 15, 40, 80, 150]

export const ACHIEVEMENTS: AchFamily[] = [
  // ── 新手成就(2026-12-02):都只有銅一階 +5💎;放戰績最前面 ──
  {
    id: 'rookie', name: '初出茅廬', icon: 'rookie', metric: 'anyGames', category: 'record', kind: 'count',
    short: '完成 3 場對戰', detail: '完成任何對戰 3 場（真人、電腦、主線都算）。新手成就。',
    thresholds: [3], scope: 'all', desc: (n) => `完成 ${n} 場對戰`, limitedOk: true, nearGoal: 'first',
  },
  {
    id: 'firstWin', name: '首戰告捷', icon: 'firstWin', metric: 'anyWins', category: 'record', kind: 'count',
    short: '第一次獲勝', detail: '在任何對戰（真人、電腦、主線都算）拿下第一場勝利。新手成就。',
    thresholds: [1], scope: 'all', desc: () => '第一次獲勝', limitedOk: true, nearGoal: 'never',
  },
  {
    id: 'quickMatch', name: '以牌會友', icon: 'quickMatch', metric: 'quickGames', category: 'record', kind: 'count',
    short: '完成快速配對', detail: '用「快速配對」完成 1 場對戰（朋友房不算）。新手成就。',
    thresholds: [1], scope: 'pvp', desc: (n) => `完成 ${n} 場快速配對`, limitedOk: true, nearGoal: 'never',
  },
  {
    id: 'games', name: '身經百戰', icon: 'games', metric: 'games', category: 'record', kind: 'count',
    short: '真人對戰場數', detail: `真人對戰${PVP_NOTE}的累計場數。`,
    thresholds: [30, 50, 100, 300, 1000], scope: 'pvp', desc: (n) => `真人對戰遊玩 ${n} 場`, limitedOk: true,
  },
  {
    id: 'wins', name: '常勝將軍', icon: 'wins', metric: 'wins', category: 'record', kind: 'count',
    short: '真人對戰勝場', detail: `真人對戰${PVP_NOTE}的累計勝場。`,
    thresholds: [30, 50, 100, 300, 600], scope: 'pvp', desc: (n) => `真人對戰獲得 ${n} 勝`, limitedOk: true,
  },
  {
    id: 'streak', name: '勢如破竹', icon: 'streak', metric: 'streak', category: 'record', kind: 'streak',
    short: '真人對戰連勝', detail: `真人對戰${PVP_NOTE}的最高連勝紀錄，輸一場就重新計算。`,
    thresholds: [3, 5, 10, 15, 25], scope: 'pvp', desc: (n) => `真人對戰連勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'soloGames', name: '百戰不殆', icon: 'soloGames', metric: 'soloGames', category: 'record', kind: 'count',
    short: '電腦對戰場數', detail: '電腦對戰（含主線關卡）的累計場數。',
    thresholds: [30, 50, 100, 300, 1000], scope: 'solo', desc: (n) => `電腦對戰遊玩 ${n} 場`, limitedOk: true,
  },
  {
    id: 'soloWins', name: 'AI領主', icon: 'soloWins', metric: 'soloWins', category: 'record', kind: 'count',
    short: '電腦對戰勝場', detail: '電腦對戰（含主線關卡）的累計勝場。',
    thresholds: [30, 50, 100, 300, 600], scope: 'solo', desc: (n) => `電腦對戰獲得 ${n} 勝`, limitedOk: true,
  },
  // ── 第三階段(2026-12-02):限定房勝場(真人、電腦、朋友房都算;對手中離判勝也算)──
  {
    id: 'ghostWins', name: '鬼王降臨', icon: 'ghostWins', metric: 'ghostWins', category: 'record', kind: 'count',
    short: '百鬼夜行勝場', detail: `在限定房「百鬼夜行」獲勝的累計場數${LIMITED_NOTE}`,
    thresholds: LIMITED_TH, scope: 'all', desc: (n) => `在百鬼夜行獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'blankWins', name: '虛張聲勢', icon: 'blankWins', metric: 'blankWins', category: 'record', kind: 'count',
    short: '空城計勝場', detail: `在限定房「空城計」獲勝的累計場數${LIMITED_NOTE}`,
    thresholds: LIMITED_TH, scope: 'all', desc: (n) => `在空城計獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'mixedWins', name: '明察秋毫', icon: 'mixedWins', metric: 'mixedWins', category: 'record', kind: 'count',
    short: '撲朔迷離勝場', detail: `在限定房「撲朔迷離」獲勝的累計場數${LIMITED_NOTE}`,
    thresholds: LIMITED_TH, scope: 'all', desc: (n) => `在撲朔迷離獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'fireWins', name: '軍火之王', icon: 'fireWins', metric: 'fireWins', category: 'record', kind: 'count',
    short: '火力全開勝場', detail: `在限定房「火力全開」獲勝的累計場數${LIMITED_NOTE}`,
    thresholds: LIMITED_TH, scope: 'all', desc: (n) => `在火力全開獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'soloStreak', name: '人機殺手', icon: 'soloStreak', metric: 'soloStreak', category: 'record', kind: 'streak',
    short: '電腦對戰連勝', detail: '電腦對戰（含主線關卡）的最高連勝紀錄，輸一場就重新計算。',
    thresholds: [3, 5, 10, 15, 25], scope: 'solo', desc: (n) => `電腦對戰連勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'bounceBack', name: '谷底反彈', icon: 'bounceBack', metric: 'bounceBack', category: 'record', kind: 'count',
    short: '連敗後拿下一勝', detail: `真人對戰${PVP_NOTE}連輸 3 場以上之後，拿下一勝。`,
    thresholds: [1], scope: 'pvp', desc: () => '真人對戰連敗 3 場以上後獲勝', limitedOk: true,
    hidden: { hint: '連跌3天搶反彈' },
  },
  // ── 比分(真人、電腦都算;對手中離 / 斷線判你贏不算)──
  {
    id: 'comebackWins', name: '絕地反攻', icon: 'comebackWins', metric: 'comebackWins', category: 'score', kind: 'count',
    short: '落後 2 枚逆轉勝', detail: `金幣曾經落後 2 枚以上，最後逆轉獲勝（平手格雙方各算一枚）。${NO_FORFEIT}`,
    thresholds: [5, 10, 30, 50, 100], scope: 'all', desc: (n) => `逆轉獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'shutoutWins', name: '完封', icon: 'shutoutWins', metric: 'shutoutWins', category: 'score', kind: 'count',
    short: '對手 0 枚獲勝', detail: `對手一枚金幣都沒拿到就獲勝（有平手格就不算，平手格雙方都得幣）。${NO_FORFEIT}`,
    thresholds: [3, 5, 10, 30, 60], scope: 'all', desc: (n) => `完封獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'line3Wins', name: '巧取', icon: 'line3Wins', metric: 'line3Wins', category: 'score', kind: 'count',
    short: '三連線獲勝', detail: `以「金幣三連線」獲勝（同時拿到 4 枚時規則算 4 枚勝，不算）。${NO_FORFEIT}`,
    thresholds: [3, 5, 10, 30, 60], scope: 'all', desc: (n) => `三連線獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'closeWins', name: '險勝', icon: 'closeWins', metric: 'closeWins', category: 'score', kind: 'count',
    short: '最後一次對決獲勝', detail: `7 格全部放滿、第 7 次對決才分出勝負，而且是你贏。${NO_FORFEIT}`,
    thresholds: [5, 10, 30, 50, 100], scope: 'all', desc: (n) => `第 7 次對決才獲勝 ${n} 場`, limitedOk: true,
  },
  {
    id: 'flush', name: '同花', icon: 'flush', metric: 'flush', category: 'hand', kind: 'best',
    short: '單場同花組數', detail: `一場對局裡，你放好的牌堆中有幾疊是同花（同花順另計），看單場最高紀錄。${NO_LIMITED}`,
    thresholds: [2, 3, 4], scope: 'all', desc: (n) => `單場打出 ${n} 組同花`,
  },
  {
    id: 'fullHouse', name: '葫蘆', icon: 'fullHouse', metric: 'fullHouse', category: 'hand', kind: 'best',
    short: '單場葫蘆組數', detail: `一場對局裡，你放好的牌堆中有幾疊是葫蘆，看單場最高紀錄。${NO_LIMITED}`,
    thresholds: [2, 3, 4], scope: 'all', desc: (n) => `單場打出 ${n} 組葫蘆`,
  },
  {
    id: 'quads', name: '鐵支', icon: 'quads', metric: 'quads', category: 'hand', kind: 'best',
    short: '單場鐵支組數', detail: `一場對局裡，你放好的牌堆中有幾疊是鐵支，看單場最高紀錄。${NO_LIMITED}`,
    thresholds: [1, 2, 3], scope: 'all', desc: (n) => `單場打出 ${n} 組鐵支`,
  },
  {
    id: 'straightFlush', name: '同花順', icon: 'straightFlush', metric: 'straightFlush', category: 'hand', kind: 'best',
    short: '單場同花順組數', detail: `一場對局裡，你放好的牌堆中有幾疊是同花順，看單場最高紀錄。${NO_LIMITED}`,
    thresholds: [1, 2, 3], scope: 'all', desc: (n) => `單場打出 ${n} 組同花順`,
  },
  {
    id: 'sfDuel', name: '狹路相逢', icon: 'sfDuel', metric: 'sfDuel', category: 'hand', kind: 'count',
    short: '同花順對決次數', detail: `比牌時雙方都是同花順的累計次數，輸贏都算。${NO_LIMITED}`,
    thresholds: [1, 3, 5, 15, 30], scope: 'all', desc: (n) => `對決中同花順對上同花順 ${n} 次`,
  },
  {
    id: 'royalFlush', name: '皇家禮炮', icon: 'royalFlush', metric: 'royalFlush', category: 'hand', kind: 'count',
    short: '最大的一手牌', detail: `送出一疊同花色的 10、J、Q、K、A（鬼牌不算，花色卡改出來的算）。${NO_LIMITED}`,
    thresholds: [1], scope: 'all', desc: () => '打出同花大順', hidden: { hint: '最強的牌型' },
  },
  // ── 特殊卡(火力全開也算)──
  {
    id: 'swapLuck', name: '天降甘霖', icon: 'swapLuck', metric: 'swapLuck', category: 'special', kind: 'count',
    short: '偷天換日換到好牌',
    detail: '用「偷天換日」換牌後，手牌能湊出的最大牌型變大（例：一對 → 兩對），或換來的牌湊成三條（例：手上 QQQ44 換進一張 4）。同牌型變大、換到鬼牌不算。',
    thresholds: [3, 5, 10, 30, 60], scope: 'all', desc: (n) => `偷天換日換到好牌 ${n} 次`, limitedOk: true,
  },
  {
    id: 'peekLuck', name: '洞燭先機', icon: 'peekLuck', metric: 'peekLuck', category: 'special', kind: 'count',
    short: '偷窺後補到好牌', detail: '用了「偷窺」之後的那次補牌，讓手牌能湊出的最大牌型變大（鬼牌不算）。',
    thresholds: [5, 10, 30, 50, 100], scope: 'all', desc: (n) => `偷窺後補到好牌 ${n} 次`, limitedOk: true,
  },
  {
    id: 'spyWins', name: '知己知彼', icon: 'spyWins', metric: 'spyWins', category: 'special', kind: 'count',
    short: '用讓我看看後獲勝', detail: `用了「讓我看看」的那一場獲勝（一場用幾次都只算 1）。${NO_FORFEIT}`,
    thresholds: [5, 10, 30, 50, 100], scope: 'all', desc: (n) => `用讓我看看後獲勝 ${n} 場`, limitedOk: true,
  },
  // ── 主線 / 收藏 / 社交(不是對局結算寫的,見 PROFILE_METRICS)──
  {
    id: 'stagesCleared', name: '過關斬將', icon: 'stagesCleared', metric: 'stagesCleared', category: 'campaign', kind: 'collect',
    short: '主線通關大關數', detail: '主線通關的大關數（一大關 = 三小關全過）。第 7、14、21 關剛好是一、二、三章的結尾。',
    thresholds: [3, 7, 10, 14, 21], scope: 'solo', desc: (n) => `主線通關 ${n} 大關`,
  },
  {
    id: 'richDiamonds', name: '富甲一方', icon: 'richDiamonds', metric: 'richDiamonds', category: 'collect', kind: 'count',
    short: '累計獲得鑽石', detail: '累計獲得的鑽石數（花掉的不扣），跟排行榜「積鑽達人」是同一個數字。',
    thresholds: [100, 500, 1000, 3000, 10000], scope: 'all', desc: (n) => `累計獲得 ${n} 💎`,
  },
  {
    id: 'paidStickers', name: '貼圖集冊', icon: 'paidStickers', metric: 'paidStickers', category: 'collect', kind: 'collect',
    short: '擁有付費貼圖', detail: '擁有的付費貼圖張數（免費貼圖不算）。',
    thresholds: [3, 7, 10, 14, 21], scope: 'all', desc: (n) => `擁有 ${n} 張付費貼圖`,
  },
  {
    id: 'signin', name: '全勤獎', icon: 'signin', metric: 'signin', category: 'social', kind: 'streak',
    short: '連續每日簽到', detail: '連續每天到「每日任務」簽到的最高紀錄，斷一天就重新計算（2026/12 上線後開始記）。',
    thresholds: [3, 7, 30, 60, 90], scope: 'all', desc: (n) => `連續簽到 ${n} 天`,
  },
  // ── 趣味(全部隱藏)──
  {
    id: 'lucky777', name: '幸運 777', icon: 'lucky777', metric: 'lucky777', category: 'fun', kind: 'count',
    short: '老虎機中大獎', detail: '一疊牌裡有三張 7（鬼牌不算），並贏下那次對決（平手不算）。',
    thresholds: [1], scope: 'all', desc: () => '三張 7 贏下對決', limitedOk: true, hidden: { hint: '老虎機最愛的數字' },
  },
  {
    id: 'nightOwl', name: '夜貓子', icon: 'nightOwl', metric: 'nightOwl', category: 'fun', kind: 'count',
    short: '凌晨完成對戰', detail: '在凌晨 2:00～4:59（手機時間）完成一場對戰。',
    thresholds: [1], scope: 'all', desc: () => '凌晨完成一場對戰', limitedOk: true, hidden: { hint: '夜深了還不睡？' },
  },
  {
    id: 'earlyBird', name: '早起鳥兒', icon: 'earlyBird', metric: 'earlyBird', category: 'fun', kind: 'count',
    short: '清晨完成對戰', detail: '在早上 5:00～7:59（手機時間）完成一場對戰。',
    thresholds: [1], scope: 'all', desc: () => '清晨完成一場對戰', limitedOk: true, hidden: { hint: '早起的鳥兒有蟲吃' },
  },
]

/**
 * 每個成就的徽章畫了什麼(一句話)。成就總表 docs/ACHIEVEMENTS.md 的「徽章」欄就是這裡,
 * 加新成就畫新徽章前先看這張表,避免跟現有的元素重複(/new-achievement skill)。
 * 徽章本體在 ui/components/Badge.tsx,改圖要兩邊一起改。
 */
export const ACH_BADGE: Record<string, string> = {
  rookie: '破土的嫩芽',
  firstWin: '獎盃（杯身一顆小星）',
  quickMatch: '兩張撲克牌扇形交疊',
  games: '交叉雙劍',
  wins: '飄揚的旗，旗上寫「勝」',
  streak: '數字 3+ / 5+ / 10+ / 15+ / 25+（依階數）',
  soloGames: '機器人頭',
  soloWins: '「AI」字樣',
  ghostWins: '戴皇冠的小鬼',
  blankWins: '孔明羽扇',
  mixedWins: '柯南方框眼鏡＋十字亮光',
  fireWins: '大砲＋砲口火花',
  soloStreak: '被打到 X 眼的機器人',
  bounceBack: '往下撞底再彈上去的箭頭',
  comebackWins: '古代戰場的牛角號響起',
  shutoutWins: '鎖頭上寫 0',
  line3Wins: '三枚金幣斜連一線',
  closeWins: '千鈞一髮：細線吊著一把劍＋冷汗',
  flush: '六瓣花',
  fullHouse: '房子（門＋煙囪）',
  quads: '火車軌道',
  straightFlush: '郵輪（大船入港）',
  sfDuel: '一座橋',
  royalFlush: '皇冠',
  swapLuck: '雲＋三滴雨',
  peekLuck: '點亮的蠟燭',
  spyWins: '眼睛，瞳孔是黑桃',
  stagesCleared: '城池（城牆＋城樓＋城門）插方旗',
  richDiamonds: '大鑽石',
  paidStickers: '冊子上貼一張笑臉',
  signin: '月曆打勾',
  lucky777: '「777」字樣',
  nightOwl: '貓頭＋彎月',
  earlyBird: '日出＋一隻小鳥',
}

/** True if a showdown pits a straight flush against a straight flush (either side
 *  may win). Drives the 狹路相逢 achievement — needs BOTH revealed piles. */
export function isSfDuel(p1: Card[], p2: Card[]): boolean {
  return (
    p1.length > 0 &&
    p2.length > 0 &&
    evaluate(p1).category === CATEGORY.STRAIGHT_FLUSH &&
    evaluate(p2).category === CATEGORY.STRAIGHT_FLUSH
  )
}

/** 這個成就指標在限定房算不算(看成就定義的 limitedOk 標記)。 */
export function countsInLimited(metric: AchMetric): boolean {
  return ACHIEVEMENTS.some((a) => a.metric === metric && a.limitedOk)
}

export function getAchievement(id: string): AchFamily | undefined {
  return ACHIEVEMENTS.find((a) => a.id === id)
}

/** 這個成就最高幾階(= 滿分)。 */
export function maxTier(fam: AchFamily): AchTier {
  return Math.min(5, fam.thresholds.length) as AchTier
}

/** 所有成就的滿分加總(成就頁分母 / 徽章大師滿分)。 */
export const ACH_MAX_POINTS = ACHIEVEMENTS.reduce((n, f) => n + maxTier(f), 0)

/** Highest tier reached for a metric value (0..thresholds.length). */
export function tierFor(value: number, thresholds: readonly number[]): AchTier {
  let t = 0
  for (let i = 0; i < thresholds.length && i < 5; i++) if (value >= thresholds[i]) t = i + 1
  return t as AchTier
}

/** Build the full achievement-metric map from a stats blob (missing → 0). */
export function metricValues(stats: Record<string, number>): Record<AchMetric, number> {
  const out = {} as Record<AchMetric, number>
  for (const m of Object.keys(METRIC_STAT_KEY) as AchMetric[]) {
    const key = METRIC_STAT_KEY[m]
    out[m] = (Array.isArray(key) ? key : [key]).reduce((n, k) => n + (stats[k] ?? 0), 0)
  }
  return out
}

/** 目前擁有的階數 = max(已存的, 依數值算的),並夾在這個成就的階數內(永不收回)。 */
export function earnedTier(fam: AchFamily, stored: number | undefined, value: number): AchTier {
  return Math.min(maxTier(fam), Math.max(stored ?? 0, tierFor(value, fam.thresholds))) as AchTier
}

/** 某一階的領取獎勵。 */
export function tierReward(fam: AchFamily, tier: number): number {
  if (tier < 1) return 0
  return fam.hidden ? HIDDEN_REWARD : TIER_REWARD[tier] ?? 0
}

/** 從 from(不含)到 to(含)這幾階的獎勵合計。 */
export function rewardBetween(fam: AchFamily, from: number, to: number): number {
  let n = 0
  for (let t = from + 1; t <= to; t++) n += tierReward(fam, t)
  return n
}

export interface PendingClaim {
  id: string
  /** 已領到第幾階 */
  from: number
  /** 可領到第幾階 */
  to: number
  amount: number
}

/** 還沒領的獎勵(每個成就一筆,從已領的下一階到目前擁有的階)。 */
export function pendingClaims(earned: Record<string, number>, claimed: Record<string, number>): PendingClaim[] {
  const out: PendingClaim[] = []
  for (const fam of ACHIEVEMENTS) {
    const to = Math.min(maxTier(fam), earned[fam.id] ?? 0)
    const from = Math.min(to, claimed[fam.id] ?? 0)
    if (to > from) out.push({ id: fam.id, from, to, amount: rewardBetween(fam, from, to) })
  }
  return out
}

/** 展示最多幾個成就。 */
export const SHOWCASE_MAX = 3

/**
 * 展示清單正規化:2026-12 起存「成就 id」(自動顯示最高階)。舊資料存每面獎章的
 * `${famId}:${tier}` → 拆出 famId、去重、丟掉不存在的,最多 SHOWCASE_MAX 個。
 */
export function showcaseIds(keys: readonly string[]): string[] {
  const out: string[] = []
  for (const k of keys) {
    const id = String(k).split(':')[0]
    if (getAchievement(id) && !out.includes(id)) out.push(id)
    if (out.length >= SHOWCASE_MAX) break
  }
  return out
}

/** The tracked hand-type of a single pile, or null if it isn't one. */
export function handTypeOf(pile: Card[]): HandTypeMetric | null {
  switch (evaluate(pile).category) {
    case CATEGORY.FLUSH:
      return 'flush'
    case CATEGORY.FULL_HOUSE:
      return 'fullHouse'
    case CATEGORY.FOUR_KIND:
      return 'quads'
    case CATEGORY.STRAIGHT_FLUSH:
      return 'straightFlush'
    default:
      return null
  }
}

/** Count how many of MY placed piles this match are each tracked hand type
 *  (empty slots ignored; each pile scores its single best category). */
export function matchHandTypeCounts(state: GameState, me: PlayerId): Record<HandTypeMetric, number> {
  const out: Record<HandTypeMetric, number> = { flush: 0, fullHouse: 0, quads: 0, straightFlush: 0 }
  for (const slot of state.slots) {
    const pile = slot[me]
    if (!pile || pile.length === 0) continue
    const t = handTypeOf(pile)
    if (t) out[t]++
  }
  return out
}

export interface AchUnlock {
  id: string
  tier: AchTier
  /** 跳階前原本是第幾階(用來補寫中間每一階的達成時間) */
  from?: number
}

/**
 * Compare live metric values against already-unlocked tiers; return the map to
 * persist plus any families that jumped to a higher tier (for the notification
 * queue). Tiers never go down (已拿到永不收回).
 */
export function detectUnlocks(
  unlocked: Record<string, number>,
  metrics: Record<AchMetric, number>,
  /** 只判哪些(結算 / 對局中 = 排除 PROFILE_METRICS;profile 訂閱 = 只判 PROFILE_METRICS) */
  only?: (fam: AchFamily) => boolean,
): { updated: Record<string, number>; newly: AchUnlock[] } {
  const updated = { ...unlocked }
  const newly: AchUnlock[] = []
  for (const fam of ACHIEVEMENTS) {
    if (only && !only(fam)) continue
    const had = Math.min(maxTier(fam), unlocked[fam.id] ?? 0)
    const tier = earnedTier(fam, had, metrics[fam.metric] ?? 0)
    if (tier > had) {
      updated[fam.id] = tier
      newly.push({ id: fam.id, tier, from: had })
    }
  }
  return { updated, newly }
}

/** 對局 / 結算判定用:排除 profile 類指標。 */
export const matchFamilies = (fam: AchFamily): boolean => !PROFILE_METRICS.has(fam.metric)
/** profile 訂閱判定用:只判 profile 類指標。 */
export const profileFamilies = (fam: AchFamily): boolean => PROFILE_METRICS.has(fam.metric)

/** 解鎖時要寫的達成時間(跳階時中間每一階都記同一個時間)。 */
export function unlockTimes(newly: AchUnlock[], now: number): Record<string, number> {
  const patch: Record<string, number> = {}
  for (const u of newly) for (let t = (u.from ?? 0) + 1; t <= u.tier; t++) patch[`${u.id}/${t}`] = now
  return patch
}

/** 結算畫面「快要達成」:目前數值至少要到下一階門檻的這個比例(= 剩不到 30%)。 */
export const NEAR_GOAL_RATIO = 0.7

export interface NearGoal {
  id: string
  value: number
  next: number
  /** 下一階(1~5) */
  nextTier: number
}

/**
 * 挑一個「離下一階最近」的成就給結算畫面(ACHIEVEMENTS-SPEC §6)。
 * 排除:隱藏成就、單場最佳類(下一場才有機會,不是累積)、已滿階、exclude(本場剛解鎖的)。
 * 比例 = 目前數值 / 下一階門檻,要 ≥ NEAR_GOAL_RATIO 且還沒到;同比例挑剩下最少的。
 */
export function nearestGoal(
  tiers: Record<string, number>,
  values: Record<AchMetric, number>,
  exclude: Iterable<string> = [],
): NearGoal | null {
  const skip = new Set(exclude)
  // 新手:nearGoal 'first' 的還沒解完 → 一律先顯示它(不看 70%),解完才輪到一般規則。
  for (const fam of ACHIEVEMENTS) {
    if (fam.nearGoal !== 'first' || skip.has(fam.id)) continue
    const tier = Math.min(maxTier(fam), tiers[fam.id] ?? 0)
    const value = values[fam.metric] ?? 0
    if (tier >= maxTier(fam) || value >= fam.thresholds[tier]) continue
    return { id: fam.id, value, next: fam.thresholds[tier], nextTier: tier + 1 }
  }
  let best: (NearGoal & { ratio: number }) | null = null
  for (const fam of ACHIEVEMENTS) {
    if (fam.hidden || fam.kind === 'best' || fam.nearGoal || skip.has(fam.id)) continue
    const tier = Math.min(maxTier(fam), tiers[fam.id] ?? 0)
    if (tier >= maxTier(fam)) continue
    const next = fam.thresholds[tier]
    const value = values[fam.metric] ?? 0
    const ratio = value / next
    if (ratio < NEAR_GOAL_RATIO || value >= next) continue
    if (!best || ratio > best.ratio || (ratio === best.ratio && next - value < best.next - best.value)) {
      best = { id: fam.id, value, next, nextTier: tier + 1, ratio }
    }
  }
  return best && { id: best.id, value: best.value, next: best.next, nextTier: best.nextTier }
}
