// 背景音樂處理管線:把 _music_src/ 的原曲 → 找無縫循環段 → 接縫交叉淡化 → 統一響度 → 壓 96k mp3。
// 輸出:
//   public/music/<name>.mp3        遊戲用(循環段前後各墊 0.5 秒「循環本身」的內容,解碼器延遲不影響接縫)
//   src/audio/musicLoops.ts        每首的 loopStart / loopEnd(秒),給 Web Audio 的 AudioBufferSourceNode 用
//   _music_src/preview/<name>-x3.mp3  試聽用:循環段連播三次(接縫在 1×、2× 循環長度處)
// 用 ffmpeg-static(devDep),可重跑;同樣輸入 → 同樣輸出(搜尋是決定性的)。
//
// 用法:node scripts/build-music.mjs            全部
//       node scripts/build-music.mjs lobby boss  只做指定的
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, statSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'

const ROOT = process.cwd()
const SRC = join(ROOT, '_music_src')
const OUT = join(ROOT, 'public', 'music')
const PREVIEW = join(SRC, 'preview')
const LOOPS_TS = join(ROOT, 'src', 'audio', 'musicLoops.ts')
mkdirSync(OUT, { recursive: true })
mkdirSync(PREVIEW, { recursive: true })

const SR = 44100 // 成品取樣率
const ASR = 22050 // 分析用取樣率(= SR / 2)
const HOP = 512 // 分析 frame hop(ASR 下約 23ms)
const NFFT = 1024
const NB = 16 // 頻帶數
const D = NB + 12 // 每 frame 特徵維度(頻帶 + chroma)
const WIN = 86 // 比對窗:接縫前後各 ~2 秒(frame 數)
const XFADE = Math.round(0.1 * SR) // 接縫交叉淡化 0.1 秒
const PAD = Math.round(0.5 * SR) // 檔案前後墊 0.5 秒
const TARGET_I = -18 // 響度目標(LUFS);音效 jingle 是 -16,音樂再小一點
const TARGET_TP = -1.5
const BITRATE = '96k'

// name → 原檔、可用區段(秒)、循環長度範圍(秒)。可加 fixed:{start,len} 直接指定(秒)。
const TRACKS = {
  // bpm 只用來回報「循環 = 幾小節」(應接近整數);來源皆 Pixabay Content License
  lobby: { src: 'lobby.mp3', bpm: 87.5, region: [5, 108], len: [55, 80] }, // Cute Lofi / ZephiraMusic
  boss: { src: 'boss.mp3', bpm: 94, region: [4, 85], len: [40, 65] }, // Funk / The_Mountain(1:26~1:36 breakdown 避開)
  'duel-night': { src: 'duel-a.mp3', bpm: 81, region: [5, 160], len: [45, 70] }, // Lofi Jazz Swing Cocktail Bar / alex-morgan
  'duel-day': { src: 'duel-b.mp3', bpm: 135, region: [17, 72], len: [36, 54] }, // Upbeat Children / The_Mountain(跳過前奏與尾奏)
  // 聖誕街頭主題的大廳曲(只換大廳);0~11 秒是小聲前奏、93 秒後沒淡出直接收 → 都避開
  // 試過整 16/24/32 小節,接縫頻譜差和前後 8 秒和弦相似度都比自動找到的 19 小節差
  'lobby-xmas': { src: 'lobby-xmas.mp3', bpm: 113, region: [11, 93], len: [40, 70] },
}

const only = process.argv.slice(2)
const names = only.length ? only : Object.keys(TRACKS)

function decode(file, rate, channels) {
  const buf = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-ac', String(channels), '-ar', String(rate), '-f', 'f32le', '-'], {
    maxBuffer: 1 << 30,
  })
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
}

// ---- 迷你 FFT(radix-2,in-place)----
function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
        const ncr = cr * wr - ci * wi
        ci = cr * wi + ci * wr; cr = ncr
      }
    }
  }
}

// 每 frame:16 個對數頻帶能量(60Hz~9kHz,音色/節奏)+ 12 維 chroma(和弦/調性,避免接到不同和弦)
const CHROMA_FFT = 4096
const CHROMA_W = 2 // chroma 權重(單位向量,差平方 0~2)
function features(mono) {
  const nF = Math.floor((mono.length - CHROMA_FFT) / HOP)
  const F = new Float32Array(nF * D)
  const edges = []
  for (let b = 0; b <= NB; b++) edges.push(Math.round((60 * Math.pow(9000 / 60, b / NB) * NFFT) / ASR))
  const hann = new Float32Array(NFFT).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT))
  const hannC = new Float32Array(CHROMA_FFT).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / CHROMA_FFT))
  const pc = new Int8Array(CHROMA_FFT / 2).fill(-1)
  for (let k = 1; k < CHROMA_FFT / 2; k++) {
    const f = (k * ASR) / CHROMA_FFT
    if (f >= 55 && f <= 2000) pc[k] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12
  }
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT)
  const reC = new Float64Array(CHROMA_FFT), imC = new Float64Array(CHROMA_FFT)
  const off = (CHROMA_FFT - NFFT) / 2 // 兩種窗中心對齊
  const ch = new Float64Array(12)
  for (let f = 0; f < nF; f++) {
    for (let i = 0; i < NFFT; i++) { re[i] = mono[f * HOP + off + i] * hann[i]; im[i] = 0 }
    fft(re, im)
    for (let b = 0; b < NB; b++) {
      let e = 0
      for (let k = edges[b]; k < Math.max(edges[b + 1], edges[b] + 1); k++) e += re[k] * re[k] + im[k] * im[k]
      F[f * D + b] = Math.log(1e-6 + e)
    }
    for (let i = 0; i < CHROMA_FFT; i++) { reC[i] = mono[f * HOP + i] * hannC[i]; imC[i] = 0 }
    fft(reC, imC)
    ch.fill(0)
    for (let k = 1; k < CHROMA_FFT / 2; k++) if (pc[k] >= 0) ch[pc[k]] += Math.sqrt(reC[k] * reC[k] + imC[k] * imC[k])
    let norm = 0
    for (let j = 0; j < 12; j++) norm += ch[j] * ch[j]
    norm = Math.sqrt(norm) + 1e-9
    for (let j = 0; j < 12; j++) F[f * D + NB + j] = (ch[j] / norm) * CHROMA_W
  }
  return { F, nF }
}

// 粗搜:找 (s, L) 讓「s 附近」跟「s+L 附近」的頻譜最像
function coarseSearch({ F, nF }, region, len) {
  const fps = ASR / HOP
  const Lmin = Math.round(len[0] * fps), Lmax = Math.round(len[1] * fps)
  const r0 = Math.max(Math.round(region[0] * fps), WIN), r1 = Math.min(Math.round(region[1] * fps), nF - WIN - 1)
  let best = { d: Infinity, s: 0, L: 0 }
  for (let s = r0; s + Lmin <= r1; s += 2) {
    for (let L = Lmin; L <= Lmax && s + L <= r1; L++) {
      let d = 0
      for (let k = -WIN; k < WIN; k += 2) {
        const a = (s + k) * D, b = (s + L + k) * D
        for (let j = 0; j < D; j++) { const x = F[a + j] - F[b + j]; d += x * x }
        if (d >= best.d) break
      }
      if (d < best.d) best = { d, s, L }
    }
  }
  return { ...best, dPerFrame: best.d / WIN }
}

// 細調(兩段):
//  ① 起音包絡(每 64 sample 一格 ≈1.45ms)在接縫前後各 4 秒做互相關 → 對準拍點(不受音符相位影響,
//     重複段不完全一樣的曲子也對得準)
//  ② 只在 ±64 sample 內用波形相關微調相位
function onsetEnv(mono) {
  const H = 64, n = Math.floor(mono.length / H)
  const e = new Float32Array(n), o = new Float32Array(n)
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < H; j++) { const v = mono[i * H + j]; s += v * v } e[i] = Math.log(1e-9 + s) }
  for (let i = 1; i < n; i++) o[i] = Math.max(0, e[i] - e[i - 1])
  return { o, H }
}
function waveCorr(mono, a, b, N) {
  let c = 0, ea = 0, eb = 0
  for (let i = 0; i < N; i++) { const x = mono[a + i], y = mono[b + i]; c += x * y; ea += x * x; eb += y * y }
  return c / Math.sqrt(ea * eb + 1e-12)
}
function fineTune(mono, env, s, Lc) {
  const { o, H } = env
  const sF = Math.round(s / H), LF = Math.round(Lc / H), W = Math.round((4 * SR) / H), R = Math.ceil(1600 / H)
  const score = (lf) => { let c = 0; for (let k = -W; k < W; k++) c += o[sF + k] * o[sF + lf + k]; return c }
  let bestF = LF, bestS = -Infinity
  const sc = {}
  for (let d = -R; d <= R; d++) { sc[d] = score(LF + d); if (sc[d] > bestS) { bestS = sc[d]; bestF = LF + d } }
  // 拋物線內插到 sub-frame
  const d0 = bestF - LF, y0 = sc[d0 - 1] ?? bestS, y2 = sc[d0 + 1] ?? bestS
  const den = y0 - 2 * bestS + y2
  const frac = den < 0 ? (0.5 * (y0 - y2)) / den : 0
  const Lenv = Math.round((bestF + frac) * H)
  // ② 波形微調
  const N = Math.round(0.25 * SR)
  let best = { c: waveCorr(mono, s, s + Lenv, N), L: Lenv }
  for (let d = -H; d <= H; d++) { const c = waveCorr(mono, s, s + Lenv + d, N); if (c > best.c) best = { c, L: Lenv + d } }
  return best
}

function interleave(Lch, Rch) {
  const out = new Float32Array(Lch.length * 2)
  for (let i = 0; i < Lch.length; i++) { out[2 * i] = Lch[i]; out[2 * i + 1] = Rch[i] }
  return out
}

function ffRaw(args, pcm) {
  return execFileSync(ffmpeg, ['-hide_banner', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', '-', ...args], {
    input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
    maxBuffer: 1 << 30,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

function loudnormStats(pcm) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', '-', '-af', `loudnorm=I=${TARGET_I}:TP=${TARGET_TP}:LRA=20:print_format=json`, '-f', 'null', '-'], {
    input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
    maxBuffer: 1 << 30,
    encoding: 'utf8',
  })
  const j = r.stderr.slice(r.stderr.lastIndexOf('{'), r.stderr.lastIndexOf('}') + 1)
  return JSON.parse(j)
}
function ebur(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const sum = r.stderr.slice(r.stderr.lastIndexOf('Summary:'))
  return { I: +sum.match(/I:\s+(-?[\d.]+)/)[1], LRA: +sum.match(/LRA:\s+(-?[\d.]+)/)[1], TP: +sum.match(/Peak:\s+(-?[\d.]+)/)[1] }
}

const loops = existsSync(LOOPS_TS) ? parseLoops(readFileSync(LOOPS_TS, 'utf8')) : {}
function parseLoops(txt) {
  const m = txt.match(/MUSIC_LOOPS[^=]*=\s*(\{[\s\S]*?\n\})/)
  try { return m ? JSON.parse(m[1]) : {} } catch { return {} }
}

for (const name of names) {
  const cfg = TRACKS[name]
  if (!cfg) { console.error(`unknown track: ${name}`); process.exit(1) }
  const file = join(SRC, cfg.src)
  if (!existsSync(file)) { console.error(`MISSING SOURCE: ${cfg.src}`); process.exit(1) }
  const t0 = Date.now()

  // 1) 找循環點
  let s44, L44, corr = null, dpf = null
  const stereo = decode(file, SR, 2)
  const n = stereo.length / 2
  const Lc = new Float32Array(n), Rc = new Float32Array(n), mono = new Float32Array(n)
  for (let i = 0; i < n; i++) { Lc[i] = stereo[2 * i]; Rc[i] = stereo[2 * i + 1]; mono[i] = (Lc[i] + Rc[i]) / 2 }
  if (cfg.fixed) {
    s44 = Math.round(cfg.fixed.start * SR); L44 = Math.round(cfg.fixed.len * SR)
  } else {
    const feat = features(decode(file, ASR, 1))
    const cs = coarseSearch(feat, cfg.region, cfg.len)
    dpf = cs.dPerFrame
    s44 = cs.s * HOP * (SR / ASR)
    const ft = fineTune(mono, onsetEnv(mono), s44, cs.L * HOP * (SR / ASR))
    L44 = ft.L; corr = ft.c
  }

  // 2) 造出「首尾相接」的循環段:開頭 XFADE 內,把 s+L 之後的內容淡出、s 之後的內容淡入
  //    兩邊波形相關高 → 線性淡化;相關低(音符不同相位)→ 等功率淡化,避免中間音量凹一下
  const equalPower = corr === null || corr < 0.6
  const loopL = new Float32Array(L44), loopR = new Float32Array(L44)
  for (let i = 0; i < L44; i++) {
    let l = Lc[s44 + i], r = Rc[s44 + i]
    if (i < XFADE) {
      const t = i / XFADE
      const wIn = equalPower ? Math.sin((t * Math.PI) / 2) : t
      const wOut = equalPower ? Math.cos((t * Math.PI) / 2) : 1 - t
      l = l * wIn + Lc[s44 + L44 + i] * wOut
      r = r * wIn + Rc[s44 + L44 + i] * wOut
    }
    loopL[i] = l; loopR[i] = r
  }
  const loop = interleave(loopL, loopR)

  // 3) 響度:用「循環兩次」量,第二遍 loudnorm linear(只做整體增益,不壓動態)
  const twice = new Float32Array(loop.length * 2); twice.set(loop); twice.set(loop, loop.length)
  const st = loudnormStats(twice)
  const ln = `loudnorm=I=${TARGET_I}:TP=${TARGET_TP}:LRA=20:linear=true:measured_I=${st.input_i}:measured_TP=${st.input_tp}:measured_LRA=${st.input_lra}:measured_thresh=${st.input_thresh}:offset=${st.target_offset}`

  // 4) 遊戲檔:[循環尾 PAD] + 循環 + [循環頭 PAD]
  const padded = new Float32Array((L44 + 2 * PAD) * 2)
  padded.set(loop.subarray((L44 - PAD) * 2), 0)
  padded.set(loop, PAD * 2)
  padded.set(loop.subarray(0, PAD * 2), (PAD + L44) * 2)
  const outPath = join(OUT, `${name}.mp3`)
  ffRaw(['-y', '-af', ln, '-ar', String(SR), '-ac', '2', '-b:a', BITRATE, outPath], padded)

  // 5) 試聽檔:循環三次,最後 2 秒淡出
  const x3 = new Float32Array(loop.length * 3); x3.set(loop); x3.set(loop, loop.length); x3.set(loop, loop.length * 2)
  const prevPath = join(PREVIEW, `${name}-x3.mp3`)
  const dur3 = (3 * L44) / SR
  ffRaw(['-y', '-af', `${ln},afade=t=out:st=${(dur3 - 2).toFixed(3)}:d=2`, '-ar', String(SR), '-ac', '2', '-b:a', '128k', prevPath], x3)

  const after = ebur(outPath)
  loops[name] = {
    src: `music/${name}.mp3`,
    loopStart: +(PAD / SR).toFixed(6),
    loopEnd: +((PAD + L44) / SR).toFixed(6),
  }
  const kb = statSync(outPath).size / 1024
  console.log(
    `${name.padEnd(11)} 取 ${(s44 / SR).toFixed(2)}s 起、長 ${(L44 / SR).toFixed(2)}s` +
      (cfg.bpm ? ` (${((L44 / SR) / (240 / cfg.bpm)).toFixed(2)} 小節)` : '') +
      (corr !== null ? `  接縫相關 ${corr.toFixed(3)} ${equalPower ? '等功率' : '線性'}  頻譜差 ${dpf.toFixed(2)}` : '  (fixed)') +
      `  | ${kb.toFixed(0)} KB  I=${after.I} LUFS TP=${after.TP} dBTP  (${((Date.now() - t0) / 1000).toFixed(1)}s)`,
  )
}

const body = JSON.stringify(loops, null, 2)
writeFileSync(
  LOOPS_TS,
  `// 由 scripts/build-music.mjs 產生,勿手改(重跑腳本會覆蓋)。\n` +
    `// loopStart / loopEnd 單位:秒,給 AudioBufferSourceNode.loopStart / loopEnd。\n` +
    `export const MUSIC_LOOPS: Record<string, { src: string; loopStart: number; loopEnd: number }> = ${body}\n`,
)
console.log(`→ ${LOOPS_TS}`)
