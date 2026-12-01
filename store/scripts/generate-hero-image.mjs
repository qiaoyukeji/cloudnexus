// 生成微软商店「超级英雄图」（1920×1080，16:9）。
//
// 用途：商店首页与搜索结果的顶部大图。对应合作伙伴中心「应用资产」页。
// 构图（按 store/listing/截图规范.md 的建议）：
//   背景：与应用品牌一致的蓝色渐变
//   主体：应用窗口实拍截图（总览页），带圆角与阴影
//   角标：应用图标
//
// 为什么不用第三方图像库：本仓库不引入新依赖（npm registry 在国内不可达），
// store/scripts/png.mjs 已提供纯 Node 的 PNG 编解码与缩放，
// 只需在此基础上做像素合成。文字标语不绘制 —— 缩到小尺寸时中文点阵文字
// 反而模糊，且微软只要求「不要放促销/评分类误导信息」，标语非必需。

import { readFileSync, writeFileSync, existsSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { decodePng, encodePng, resize, fillBackground } from './png.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const OUT_DIR = join(ROOT, 'store', 'listing', 'screenshots')

const W = 1920
const H = 1080

/** 品牌主色（与 store.config.json 的 backgroundColor 同源） */
const BRAND = [0x4b, 0x6e, 0xa9]
/** 深色端（渐变另一端） */
const BRAND_DARK = [0x1e, 0x2f, 0x4d]

function fail(msg) {
  console.error(`✗ ${msg}`)
  process.exitCode = 1
  throw new Error(msg)
}

/** 画竖直方向的线性渐变背景 */
function gradientBackground(width, height, top, bottom) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    // 加一点横向的径向提亮，让画面不呆板
    for (let x = 0; x < width; x++) {
      const t = y / (height - 1)
      const dx = (x - width * 0.32) / width
      const glow = Math.max(0, 1 - Math.abs(dx) * 2.6) * 0.18
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        const base = top[c] + (bottom[c] - top[c]) * t
        data[i + c] = Math.min(255, Math.round(base + 255 * glow * 0.16))
      }
      data[i + 3] = 255
    }
  }
  return { width, height, data }
}

/** 圆角矩形遮罩：把 src 的四角按圆角裁掉（背景色填充） */
function roundCorners(img, radius, bg) {
  const { width, height, data } = img
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // 计算到最近角心的距离
      let dx = 0
      let dy = 0
      if (x < radius) dx = radius - x
      else if (x >= width - radius) dx = x - (width - radius - 1)
      if (y < radius) dy = radius - y
      else if (y >= height - radius) dy = y - (height - radius - 1)
      if (dx === 0 && dy === 0) continue
      const d = Math.sqrt(dx * dx + dy * dy)
      if (d > radius) {
        const i = (y * width + x) * 4
        data[i] = bg[0]
        data[i + 1] = bg[1]
        data[i + 2] = bg[2]
        data[i + 3] = 255
      }
    }
  }
  return img
}

/** 画一圈 1px 描边，边缘更清晰 */
function stroke(img, color) {
  const { width, height, data } = img
  const put = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const i = (y * width + x) * 4
    data[i] = color[0]
    data[i + 1] = color[1]
    data[i + 2] = color[2]
    data[i + 3] = 255
  }
  for (let x = 0; x < width; x++) {
    put(x, 0)
    put(x, height - 1)
  }
  for (let y = 0; y < height; y++) {
    put(0, y)
    put(width - 1, y)
  }
  return img
}

/** 把 src（已缩放到 w×h）合成到 dst 的 (ox, oy) 位置，alpha 混合 */
function blit(dst, src, ox, oy) {
  const { width: dw, height: dh, data: dd } = dst
  const { width: sw, height: sh, data: sd } = src
  for (let y = 0; y < sh; y++) {
    const dy = oy + y
    if (dy < 0 || dy >= dh) continue
    for (let x = 0; x < sw; x++) {
      const dx = ox + x
      if (dx < 0 || dx >= dw) continue
      const si = (y * sw + x) * 4
      const alpha = sd[si + 3] / 255
      if (alpha === 0) continue
      const di = (dy * dw + dx) * 4
      const dstA = dd[di + 3] / 255
      const outA = alpha + dstA * (1 - alpha)
      if (outA === 0) continue
      for (let c = 0; c < 3; c++) {
        dd[di + c] = Math.round((sd[si + c] * alpha + dd[di + c] * dstA * (1 - alpha)) / outA)
      }
      dd[di + 3] = Math.round(outA * 255)
    }
  }
  return dst
}

/** 生成柔和投影：把 src 缩小并模糊后作为阴影底衬 */
function shadowMask(width, height, radius = 26) {
  const data = Buffer.alloc(width * height * 4)
  const cx = width / 2
  const cy = height / 2
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / (width / 2)
      const a = Math.max(0, 1 - d)
      const i = (y * width + x) * 4
      data[i] = 0
      data[i + 1] = 0
      data[i + 2] = 0
      data[i + 3] = Math.round(Math.pow(a, 2.2) * 120)
    }
  }
  return { width, height, data }
}

function main() {
  // 应用窗口实拍（总览页）——用真实界面，不画概念图
  const shotPath = join(OUT_DIR, '01-总览.png')
  if (!existsSync(shotPath)) {
    fail(
      `缺少应用窗口截图：${shotPath}\n` +
        '  请先运行 store/scripts/screenshot/run.sh 实拍各页面，再生成超级英雄图。'
    )
  }
  const iconPath = join(ROOT, 'build', 'icon.png')
  if (!existsSync(iconPath)) fail(`缺少源图标：${iconPath}`)

  const canvas = gradientBackground(W, H, BRAND, BRAND_DARK)

  // —— 主体：应用窗口 ——
  // 窗口缩到 1440 宽并整体下移，给左上角图标留出独立位置
  const shot = decodePng(readFileSync(shotPath))
  const winW = 1440
  const winH = Math.round((shot.height / shot.width) * winW)
  const win = roundCorners(resize(shot, winW, winH), 18, BRAND_DARK)
  stroke(win, [0xff, 0xff, 0xff])

  const winX = Math.round((W - winW) / 2)
  const winY = Math.round((H - winH) / 2 + 96)

  // 投影垫在窗口下方
  const shadow = shadowMask(winW + 160, winH + 160)
  blit(canvas, shadow, winX - 80, winY - 40)

  // —— 左上角标：应用图标（放在窗口之外，不被遮挡）——
  const icon = decodePng(readFileSync(iconPath))
  const iconSize = 132
  const iconScaled = resize(icon, iconSize, iconSize)
  const iconX = 96
  const iconY = 74
  blit(canvas, iconScaled, iconX, iconY)

  blit(canvas, win, winX, winY)

  const outPath = join(OUT_DIR, '07-超级英雄图-1920x1080.png')
  writeFileSync(outPath, encodePng(canvas))
  const size = readFileSync(outPath).length
  console.log(`✓ 超级英雄图已生成：${outPath}`)
  console.log(`  尺寸：${W}×${H}（16:9）`)
  console.log(`  体积：${(size / 1024).toFixed(0)} KB`)
}

main()
