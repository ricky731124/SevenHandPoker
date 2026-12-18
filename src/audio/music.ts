import { Howler } from 'howler'
import { useAppStore } from '../state/appStore'
import { MUSIC_LOOPS } from './musicLoops'

/**
 * 背景音樂(2026-12-04)。Pixabay 曲子,由 scripts/build-music.mjs 剪成無縫循環段:
 *   lobby       主畫面(對決以外的所有畫面)
 *   lobby-xmas  「聖誕街頭」主題的主畫面曲(主題帶 music 且 settings.themeMusic 開著才換;2026-12-16)
 *   boss        主線關卡
 *   duel-night  休閒對決 21:00~05:00(雞尾酒酒吧風)
 *   duel-day    休閒對決 其他時段(輕快)
 *
 * 用 Web Audio 的 AudioBufferSourceNode 循環播放(loopStart/loopEnd 由建檔腳本算好),
 * 跟 Howler 音效共用同一個 AudioContext → 第一次點擊解鎖音效時音樂也一起解鎖。
 * 檔案前後各墊 0.5 秒「循環本身」的內容,所以各瀏覽器 mp3 解碼器的起始延遲不影響接縫。
 *
 * 對外只有:setScene(場景)、onMatchEnd()(勝負音效時淡出)、onMatchStart()(開局發牌時回來)、
 * 以及 settings.music / musicVolume 變動時自動跟著開關。
 */

export type MusicTrack = keyof typeof MUSIC_LOOPS & string
export type MusicScene = 'lobby' | 'duel' | 'boss'

/** 音樂整體比音效小:-18 LUFS 的檔 × MUSIC_BASE × 每首比例 × 設定音量(預設 0.5)。
 *  MUSIC_BASE = 第一版的係數;每首比例是使用者手機實聽後定的「第一版的幾成」。
 *  12/04 全部 7 成 → 12/05 全部 5 成、6 成 → 12/05 玩過主線 + 快配後分開定:主線 6 成、夜晚 5 成、主畫面和白天 4 成 5
 *  → 12/07 再調:主線 6 成、夜晚 4 成 5、主畫面和白天 4 成。 */
const MUSIC_BASE = 0.45
const TRACK_LEVEL: Record<MusicTrack, number> = {
  boss: 0.6,
  'duel-night': 0.45,
  lobby: 0.4,
  'duel-day': 0.4,
  'lobby-xmas': 0.4, // 聖誕街頭主題的主畫面曲;12/16 先跟 lobby 一樣,等使用者實聽再調
}
const trackGain = (t: MusicTrack) => MUSIC_BASE * (TRACK_LEVEL[t] ?? 0.5)
const FADE_IN_FIRST = 1.5 // 進遊戲第一次淡入(秒)
const FADE_SWITCH = 1.0 // 換場交叉淡化(秒)
const FADE_END = 0.8 // 對決結束淡出(秒)
const FADE_TOGGLE = 0.3 // 設定開關、切背景分頁
const MAX_DECODED = 2 // 解碼後的 PCM 很佔記憶體(60 秒 ≈ 21MB),最多留兩首(目前 + 交叉淡化中的上一首)
const CACHE_NAME = 'shp-music-v1' // 音樂檔換了就改版號

const BASE = import.meta.env.BASE_URL

/** 休閒對決依時段選曲:晚上 9 點 ~ 早上 5 點雞尾酒,其他輕快。 */
export function duelTrackFor(date = new Date()): MusicTrack {
  const h = date.getHours()
  return h >= 21 || h < 5 ? 'duel-night' : 'duel-day'
}

/**
 * 畫面 → 場景:
 *   - 主線對局                     → boss
 *   - 其他對局、新手教學、觀戰、回放 → duel(依時段:21~05 雞尾酒、其他輕快)
 *   - 其餘(主畫面、配對中、主線地圖、個人化、排行榜…)→ lobby
 */
export function sceneFor(a: { screen: string; spectating: boolean; replaying: boolean; campaign: boolean }): MusicScene {
  if (a.spectating || a.replaying) return 'duel'
  if (a.screen === 'game') return a.campaign ? 'boss' : 'duel'
  if (a.screen === 'tutorial') return 'duel'
  return 'lobby'
}

/** 主畫面主題的專屬曲(由 useMusicScene 依目前主題設定;null = 這個主題沒有) */
let themeTrack: MusicTrack | null = null

/** 主畫面放哪首:主題有專屬曲、而且玩家沒關「主題音樂」→ 主題曲;否則原本的 lobby */
export function lobbyTrackFor(theme: string | null, themeMusicOn: boolean): MusicTrack {
  return theme && themeMusicOn && MUSIC_LOOPS[theme] ? theme : 'lobby'
}

/** 主題預覽開著時主畫面改放的曲子(ThemePreview 設;null = 沒在預覽) */
let previewTrack: MusicTrack | null = null

export function trackForScene(scene: MusicScene, date = new Date()): MusicTrack {
  if (scene === 'boss') return 'boss'
  if (scene === 'duel') return duelTrackFor(date)
  if (previewTrack) return previewTrack
  return lobbyTrackFor(themeTrack, useAppStore.getState().settings.themeMusic)
}

// ---------------------------------------------------------------- 狀態
let scene: MusicScene = 'lobby'
let wanted: MusicTrack = trackForScene('lobby') // 目前場景要的曲子(進場那一刻決定,時段制不會在對局中途換)
let ended = false // 對決打完、勝負音效後淡出;換場或下一局開局才恢復
let hidden = typeof document !== 'undefined' ? document.hidden : false
let everStarted = false

/** startedSuspended:建立時 AudioContext 還沒在跑(手機還沒點過畫面)。iOS 上這種音軌在系統恢復後
 *  常常仍然不出聲 → 恢復那一刻重建一條(見 onCtxState)。 */
interface Playing { track: MusicTrack; src: AudioBufferSourceNode; gain: GainNode; startedSuspended: boolean }
let current: Playing | null = null
let master: GainNode | null = null

const bytes = new Map<MusicTrack, Promise<ArrayBuffer | null>>()
const decoded = new Map<MusicTrack, AudioBuffer>()
const decoding = new Map<MusicTrack, Promise<AudioBuffer | null>>()

let watchedCtx: AudioContext | null = null
function ctx(): AudioContext | null {
  try {
    if (!Howler.ctx) Howler.volume(Howler.volume()) // 讓 Howler 先建立它的 AudioContext
    const c = (Howler.ctx as AudioContext) ?? null
    if (c && c !== watchedCtx) {
      const replaced = watchedCtx !== null
      watchedCtx = c
      c.addEventListener('statechange', onCtxState)
      if (replaced) onCtxReplaced()
    }
    return c
  } catch {
    return null
  }
}

/**
 * Howler 換了一個新的 AudioContext(iPhone 第一次點畫面時:取樣率是 48000 不是 44100,
 * Howler 的 _unlockAudio 會 Howler.unload() → 關掉舊的、建新的)。舊 context 上的音軌和
 * 總音量節點全死了 → 丟掉,在新的 context 上重播。12/05 iPhone 實測「進去沒聲音、關掉再開才有」的真因。
 * (解碼好的 AudioBuffer 不綁 context,可以沿用。)
 */
function onCtxReplaced() {
  current = null
  master = null
  everStarted = false // 新 context 上第一次出聲 → 用首次淡入
  queueMicrotask(() => void sync())
}

/**
 * Howler 預設「沒有音效在播 30 秒就把整個 AudioContext 暫停」省電,但它不知道背景音樂也在用
 * 同一個 context → 大廳放著不動,音樂播一播就停(12/04 手機實測)。音樂開著時關掉這個機制,
 * 音樂關掉才交還給 Howler 省電。
 */
function applyAutoSuspend() {
  try {
    Howler.autoSuspend = !useAppStore.getState().settings.music
  } catch {
    /* ignore */
  }
}
applyAutoSuspend()

function onCtxState(e: Event) {
  const c = e.target as AudioContext
  // 舊 context 被關掉(Howler 換新的)→ 拿一次 ctx() 就會發現換了並重播
  if ((c.state as string) === 'closed') {
    if (c === watchedCtx) void ctx()
    return
  }
  if (c !== watchedCtx) return
  if (c.state === 'running') {
    // 手機點過畫面、context 剛恢復:之前在暫停狀態下建立的音軌 → 重建一條(iOS 不然會一直沒聲音)
    if (current?.startedSuspended) {
      stopPlaying(current, 0.05)
      current = null
      void sync()
    }
    return
  }
  // 被系統或其他程式暫停(切 App 回來、來電…)而音樂該播 → 試著叫醒;不允許的話等下一次點擊(pointerdown)
  if (shouldPlay() && !hidden) void c.resume?.().catch(() => {})
}

function masterGain(): GainNode | null {
  const c = ctx()
  if (!c) return null
  if (!master || master.context !== c) {
    master = c.createGain()
    master.gain.value = targetMasterLevel()
    master.connect(c.destination)
  }
  return master
}

function targetMasterLevel(): number {
  const { music, musicVolume } = useAppStore.getState().settings
  return music && !hidden ? musicVolume : 0 // 每首的比例在各自的音軌 gain 上(trackGain)
}

function rampMaster(secs: number) {
  const g = masterGain()
  const c = ctx()
  if (!g || !c) return
  const t = c.currentTime
  g.gain.cancelScheduledValues(t)
  g.gain.setValueAtTime(g.gain.value, t)
  g.gain.linearRampToValueAtTime(targetMasterLevel(), t + secs)
}

// ---------------------------------------------------------------- 載入
/** 抓壓縮檔(小,~0.5~0.7MB),存進 Cache Storage → 下次開遊戲不必重抓。 */
function fetchBytes(track: MusicTrack): Promise<ArrayBuffer | null> {
  let p = bytes.get(track)
  if (p) return p
  const url = `${BASE}${MUSIC_LOOPS[track].src}`
  p = (async () => {
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(CACHE_NAME)
        const hit = await cache.match(url)
        if (hit) return await hit.arrayBuffer()
        const res = await fetch(url)
        if (!res.ok) return null
        void cache.put(url, res.clone()).catch(() => {})
        return await res.arrayBuffer()
      }
    } catch {
      /* Cache Storage 不能用(無痕、http)→ 走一般 fetch */
    }
    try {
      const res = await fetch(url)
      return res.ok ? await res.arrayBuffer() : null
    } catch {
      return null
    }
  })()
  bytes.set(track, p)
  // 失敗就別快取這次結果,下次再試
  void p.then((b) => { if (!b) bytes.delete(track) })
  return p
}

function decode(track: MusicTrack): Promise<AudioBuffer | null> {
  const have = decoded.get(track)
  if (have) return Promise.resolve(have)
  let p = decoding.get(track)
  if (p) return p
  p = (async () => {
    const c = ctx()
    const b = await fetchBytes(track)
    if (!c || !b) return null
    try {
      // decodeAudioData 會把傳進去的 ArrayBuffer 拿走(detach)→ 傳副本,壓縮檔留著下次用
      const buf = await c.decodeAudioData(b.slice(0))
      decoded.set(track, buf)
      trimDecoded()
      return buf
    } catch {
      return null
    } finally {
      decoding.delete(track)
    }
  })()
  decoding.set(track, p)
  return p
}

function trimDecoded() {
  if (decoded.size <= MAX_DECODED) return
  for (const t of [...decoded.keys()]) {
    if (decoded.size <= MAX_DECODED) break
    if (t !== current?.track && t !== wanted) decoded.delete(t)
  }
}

/** 預先抓(只抓壓縮檔,不解碼,不佔 PCM 記憶體)。 */
export function preloadMusic(track: MusicTrack): void {
  void fetchBytes(track)
}

// ---------------------------------------------------------------- 播放
function stopPlaying(p: Playing, secs: number) {
  const c = p.src.context
  const t = c.currentTime
  try {
    p.gain.gain.cancelScheduledValues(t)
    p.gain.gain.setValueAtTime(p.gain.gain.value, t)
    p.gain.gain.linearRampToValueAtTime(0, t + secs)
    p.src.stop(t + secs + 0.05)
  } catch {
    /* already stopped */
  }
  p.src.onended = () => {
    try { p.src.disconnect(); p.gain.disconnect() } catch { /* ignore */ }
    trimDecoded()
  }
}

function shouldPlay(): boolean {
  return useAppStore.getState().settings.music && !ended
}

let syncSeq = 0
/** 讓實際播放狀態跟「該播什麼」一致。 */
async function sync() {
  const seq = ++syncSeq
  if (!shouldPlay()) {
    if (current) { stopPlaying(current, ended ? FADE_END : FADE_TOGGLE); current = null }
    return
  }
  if (current?.track === wanted) return
  const track = wanted
  const buf = await decode(track)
  // 等解碼的期間場景又換了 / 被關掉 → 交給較新的那次 sync
  if (seq !== syncSeq || !buf || !shouldPlay() || wanted !== track || current?.track === track) return
  const c = ctx()
  const out = masterGain()
  if (!c || !out) return
  const loop = MUSIC_LOOPS[track]
  const fade = everStarted ? FADE_SWITCH : FADE_IN_FIRST
  if (c.state !== 'running') void c.resume?.().catch(() => {}) // 點過畫面後才會成功;不成功就等 onCtxState
  if (current) stopPlaying(current, FADE_SWITCH)
  const gain = c.createGain()
  const src = c.createBufferSource()
  src.buffer = buf
  src.loop = true
  src.loopStart = loop.loopStart
  src.loopEnd = Math.min(loop.loopEnd, buf.duration)
  src.connect(gain)
  gain.connect(out)
  const t = c.currentTime
  gain.gain.setValueAtTime(0, t)
  gain.gain.linearRampToValueAtTime(trackGain(track), t + fade)
  src.start(t, loop.loopStart)
  current = { track, src, gain, startedSuspended: c.state !== 'running' }
  // 首次淡入只算真的有聲音的那次;在暫停狀態建立的會在恢復時重建,重建那條才用首次淡入
  if (c.state === 'running') everStarted = true
  // 主畫面的曲子播起來之後,背景先抓這個時段的對決曲,觀戰 / 回放進場就不用等
  if (scene === 'lobby') setTimeout(() => preloadMusic(duelTrackFor()), 3000)
}

/** 主畫面主題或「主題音樂」開關變了 → 人在主畫面就交叉淡化換曲(在對局裡就等回主畫面再換) */
function refreshLobby() {
  if (scene !== 'lobby') return
  const next = trackForScene('lobby')
  if (next === wanted) return
  wanted = next
  void sync()
}

/** 目前主題的專屬曲(useMusicScene 呼叫;主題沒有就傳 null) */
export function setThemeMusic(track: string | null): void {
  const t = track && MUSIC_LOOPS[track] ? (track as MusicTrack) : null
  if (t === themeTrack) return
  themeTrack = t
  refreshLobby()
}

/**
 * 主題預覽:開著時主畫面試播這個主題的曲子(沒有專屬曲就是原本的 lobby;不管「主題音樂」開關),
 * 關掉預覽傳 null → 換回原本該放的。音樂總開關關著就照樣不放。
 */
export function setMusicPreview(track: string | null): void {
  const t = track ? (MUSIC_LOOPS[track] ? (track as MusicTrack) : 'lobby') : null
  if (t === previewTrack) return
  previewTrack = t
  refreshLobby()
}

// ---------------------------------------------------------------- 對外 API
/** 畫面切換時呼叫(由 useMusicScene 統一處理)。同場景重複呼叫無作用。 */
export function setScene(next: MusicScene): void {
  if (next !== scene) {
    scene = next
    ended = false
    wanted = trackForScene(next)
  }
  void sync()
}

/** 勝負音效那一刻:音樂淡出,讓勝負音效單獨出來。回主畫面(換場)或下一局開局才恢復。 */
export function onMatchEnd(): void {
  if (scene === 'lobby') return
  ended = true
  void sync()
}

/** 開局發牌:同一個畫面裡「再來一局」時,音樂回來。 */
export function onMatchStart(): void {
  if (!ended) return
  ended = false
  if (scene !== 'lobby') wanted = trackForScene(scene) // 隔夜再開一局 → 依當下時段重選
  void sync()
}

// 設定變動(音樂開關 / 音量)→ 跟著調
let lastMusic = useAppStore.getState().settings.music
let lastVol = useAppStore.getState().settings.musicVolume
let lastThemeMusic = useAppStore.getState().settings.themeMusic
useAppStore.subscribe((s) => {
  const { music, musicVolume, themeMusic } = s.settings
  if (themeMusic !== lastThemeMusic) {
    lastThemeMusic = themeMusic
    refreshLobby()
  }
  if (music === lastMusic && musicVolume === lastVol) return
  lastMusic = music
  lastVol = musicVolume
  applyAutoSuspend()
  rampMaster(FADE_TOGGLE)
  void sync()
})

if (typeof document !== 'undefined') {
  // 切到背景分頁 → 靜音;回來 → 恢復(手機回前景時 AudioContext 可能被系統暫停,順手叫醒)
  document.addEventListener('visibilitychange', () => {
    hidden = document.hidden
    if (!hidden) void ctx()?.resume?.().catch(() => {})
    rampMaster(FADE_TOGGLE)
  })
  // 保險:任何點擊都順手叫醒被暫停的 AudioContext(iOS 從背景回來常常要手勢才能恢復)
  window.addEventListener(
    'pointerdown',
    () => {
      const c = ctx()
      if (c && c.state !== 'running' && useAppStore.getState().settings.music) void c.resume().catch(() => {})
    },
    { passive: true, capture: true },
  )
}

// DEV:console 用 __music 看狀態 / 試曲子
if (import.meta.env.DEV && typeof window !== 'undefined') {
  ;(window as unknown as { __music: unknown }).__music = {
    state: () => ({ scene, wanted, ended, hidden, playing: current?.track ?? null, startedSuspended: current?.startedSuspended ?? null, ctx: ctx()?.state, gain: master?.gain.value, trackGain: current?.gain.gain.value, autoSuspend: Howler.autoSuspend, decoded: [...decoded.keys()] }),
    src: () => current?.src ?? null,
    ctx: () => ctx(),
    /** 模擬 iPhone 第一次點畫面時 Howler 換掉 AudioContext */
    simulateCtxReplace: () => Howler.unload(),
    setScene,
    onMatchEnd,
    onMatchStart,
  }
}
