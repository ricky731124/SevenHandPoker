// 主畫面主題的圖(themes.ts):Gemini 原圖 → 網頁用 webp + Logo 掃光遮罩。
//
//   node scripts/theme-art.mjs <id> <主圖> [寬版圖] --logo x,y,w,h [--logo-wide x,y,w,h] [--preview]
//
// 產出:
//   public/themes/{id}.webp、public/themes/{id}-wide.webp   背景圖(不透明,quality 84)
//   public/fx/logo-mask-{id}.webp、logo-mask-{id}-wide.webp  跟 Logo 框一樣大的遮罩(白 = Logo,透明 = 其他)
//   --preview:遮罩疊在圖上的預覽另存 _art_src/{id}/_preview/,不寫 public
//
// 遮罩做法:從 Logo 框的四邊往內 flood fill「天空色」(偏藍、偏暗、或偏白的雪花),填不到的就是 Logo;
// 再只留「不碰框邊」的區塊(碰到框邊的是房子、樹這類背景),最後外擴 1px 讓光蓋到描邊。
// 原圖放 _art_src/{id}/(不進 git)。預設主題的 title.webp / logo-mask.webp 是更早手工做的,不走這支。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import ffmpeg from 'ffmpeg-static'
import { load, writePng } from './imglib.mjs'

const argv = process.argv.slice(2)
const flag = (n) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1].split(',').map(Number) : null
}
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && argv[i - 1] !== '--preview'))
const [ID, MAIN, WIDE] = pos
const PREVIEW = argv.includes('--preview')
if (!ID || !MAIN || !flag('--logo')) {
  console.error('用法: node scripts/theme-art.mjs <id> <主圖> [寬版圖] --logo x,y,w,h [--logo-wide x,y,w,h] [--preview]')
  process.exit(1)
}
const ROOT = process.cwd()
const PREV = path.join(ROOT, '_art_src', ID, '_preview')
fs.mkdirSync(path.join(ROOT, 'public', 'themes'), { recursive: true })
if (PREVIEW) fs.mkdirSync(PREV, { recursive: true })

/** 不是 Logo 的顏色(天空、光暈、遠景):可以 flood 過去。Logo 本身 = 飽和的紅 / 金 / 綠、白雪、深咖啡描邊。 */
function isSky(r, g, b) {
  const lum = 0.3 * r + 0.59 * g + 0.11 * b
  const red = r > 140 && r > g * 1.6 && r > b * 1.6
  const gold = r > 170 && g > 110 && b < g * 0.7
  const white = lum > 205 && b > r * 0.85
  const green = g > 80 && g > r * 1.25 && g > b * 1.15
  const outline = lum < 75 && r > b + 12
  return !(red || gold || white || green || outline)
}

function logoMask(img, [bx, by, bw, bh]) {
  const W = img.width
  const px = (x, y) => {
    const i = ((by + y) * W + (bx + x)) * 4
    return [img.data[i], img.data[i + 1], img.data[i + 2]]
  }
  const reached = new Uint8Array(bw * bh)
  const stack = []
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= bw || y >= bh) return
    const k = y * bw + x
    if (reached[k]) return
    const [r, g, b] = px(x, y)
    if (!isSky(r, g, b)) return
    reached[k] = 1
    stack.push(k)
  }
  for (let x = 0; x < bw; x++) { push(x, 0); push(x, bh - 1) }
  for (let y = 0; y < bh; y++) { push(0, y); push(bw - 1, y) }
  while (stack.length) {
    const k = stack.pop()
    const x = k % bw, y = (k / bw) | 0
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1)
  }
  // 沒被 flood 到的 = 候選;分區塊,碰框邊的丟掉(房子、樹),太小的丟掉(雪花)
  const lab = new Int32Array(bw * bh).fill(-1)
  const keep = new Uint8Array(bw * bh)
  let id = 0
  for (let s = 0; s < bw * bh; s++) {
    if (reached[s] || lab[s] >= 0) continue
    const comp = [s]
    lab[s] = id
    let edge = false
    for (let q = 0; q < comp.length; q++) {
      const k = comp[q]
      const x = k % bw, y = (k / bw) | 0
      if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1) edge = true
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue
        const nk = ny * bw + nx
        if (reached[nk] || lab[nk] >= 0) continue
        lab[nk] = id
        comp.push(nk)
      }
    }
    if (!edge && comp.length > 400) for (const k of comp) keep[k] = 1
    id++
  }
  // 外擴 1px
  const out = new Uint8Array(bw * bh)
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      let on = 0
      for (let dy = -1; dy <= 1 && !on; dy++)
        for (let dx = -1; dx <= 1 && !on; dx++) {
          const nx = x + dx, ny = y + dy
          if (nx >= 0 && ny >= 0 && nx < bw && ny < bh && keep[ny * bw + nx]) on = 1
        }
      out[y * bw + x] = on
    }
  return out
}

function maskImage(m, w, h) {
  const data = new Uint8Array(w * h * 4)
  for (let k = 0; k < w * h; k++) {
    data[k * 4] = data[k * 4 + 1] = data[k * 4 + 2] = 255
    data[k * 4 + 3] = m[k] ? 255 : 0
  }
  return { data, width: w, height: h }
}

function previewImage(img, m, [bx, by, bw, bh]) {
  const data = new Uint8Array(bw * bh * 4)
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const si = ((by + y) * img.width + bx + x) * 4, di = (y * bw + x) * 4
      const on = m[y * bw + x]
      data[di] = on ? 255 : img.data[si] * 0.35
      data[di + 1] = on ? img.data[si + 1] * 0.5 : img.data[si + 1] * 0.35
      data[di + 2] = on ? img.data[si + 2] * 0.5 : img.data[si + 2] * 0.35
      data[di + 3] = 255
    }
  return { data, width: bw, height: bh }
}

function webp(src, dst, args) {
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, ...args, dst])
  console.log(`${(fs.statSync(dst).size / 1024).toFixed(0).padStart(5)} KB  ${path.relative(ROOT, dst)}`)
}

function one(src, box, suffix) {
  const img = load(src)
  const m = logoMask(img, box)
  const name = `${ID}${suffix}`
  if (PREVIEW) {
    writePng(path.join(PREV, `mask${suffix}.png`), previewImage(img, m, box))
    console.log(`${img.width}×${img.height}  預覽 → _art_src/${ID}/_preview/mask${suffix}.png`)
    return
  }
  webp(src, path.join(ROOT, 'public', 'themes', `${name}.webp`), ['-c:v', 'libwebp', '-quality', '84', '-compression_level', '6'])
  const tmp = path.join(ROOT, '_art_src', ID, `_mask${suffix}.png`)
  writePng(tmp, maskImage(m, box[2], box[3]))
  webp(tmp, path.join(ROOT, 'public', 'fx', `logo-mask-${name}.webp`), ['-c:v', 'libwebp', '-lossless', '1', '-pix_fmt', 'yuva420p'])
  fs.unlinkSync(tmp)
  console.log(`${img.width}×${img.height}  logo box [${box.join(', ')}]`)
}

one(MAIN, flag('--logo'), '')
if (WIDE) one(WIDE, flag('--logo-wide') ?? flag('--logo'), '-wide')
