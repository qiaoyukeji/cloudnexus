// 极简 PNG 编解码器（仅依赖 Node 内置 zlib，无第三方图像库）
// 用途：从 512×512 源图标生成微软商店要求的各尺寸资产。
// 仅支持 8bit RGBA（colorType 6）非隔行图的解码，编码输出 8bit RGBA。
import { deflateSync, inflateSync } from 'zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** 计算 crc32（PNG 分块校验用） */
const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

/** 构造一个 PNG 分块 */
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

/**
 * 解码 PNG 为 RGBA 像素缓冲。
 * @param {Buffer} buf PNG 文件字节
 * @returns {{ width: number, height: number, data: Buffer }} data 为 RGBA8，长度 width*height*4
 */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('不是合法的 PNG 文件')

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idatParts = []

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const data = buf.subarray(offset + 8, offset + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idatParts.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + len
  }

  if (bitDepth !== 8) throw new Error(`暂只支持 8bit 位深，当前为 ${bitDepth}`)
  // colorType：0=灰度、2=RGB、4=灰度+A、6=RGBA
  // 统一转成 RGBA 输出 —— 后续合成逻辑只认 RGBA。
  if (![0, 2, 4, 6].includes(colorType)) {
    throw new Error(`暂只支持 灰度/RGB/RGBA（colorType 0/2/4/6），当前为 ${colorType}`)
  }
  if (interlace !== 0) throw new Error('暂不支持隔行（Adam7）图像')

  const raw = inflateSync(Buffer.concat(idatParts))
  const srcChannels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4
  const bpp = srcChannels
  const stride = width * bpp
  const src = Buffer.alloc(height * stride)

  // 逐行反滤波（PNG 的 5 种 filter 类型）
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const line = raw.subarray(pos, pos + stride)
    pos += stride
    const cur = src.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? src.subarray((y - 1) * stride, y * stride) : null

    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev ? prev[x] : 0
      const c = prev && x >= bpp ? prev[x - bpp] : 0
      const v = line[x]
      let value
      switch (filter) {
        case 0: value = v; break
        case 1: value = v + a; break
        case 2: value = v + b; break
        case 3: value = v + ((a + b) >> 1); break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
          value = v + pred
          break
        }
        default: throw new Error(`未知的 PNG filter 类型：${filter}`)
      }
      cur[x] = value & 0xff
    }
  }

  // 统一展开为 RGBA8
  const out = Buffer.alloc(height * width * 4)
  for (let i = 0; i < width * height; i++) {
    const si = i * srcChannels
    const di = i * 4
    if (srcChannels === 1) {
      out[di] = out[di + 1] = out[di + 2] = src[si]
      out[di + 3] = 255
    } else if (srcChannels === 2) {
      out[di] = out[di + 1] = out[di + 2] = src[si]
      out[di + 3] = src[si + 1]
    } else if (srcChannels === 3) {
      out[di] = src[si]
      out[di + 1] = src[si + 1]
      out[di + 2] = src[si + 2]
      out[di + 3] = 255
    } else {
      out[di] = src[si]
      out[di + 1] = src[si + 1]
      out[di + 2] = src[si + 2]
      out[di + 3] = src[si + 3]
    }
  }

  return { width, height, data: out }
}

/**
 * 编码 RGBA 像素为 PNG。
 * @param {{ width: number, height: number, data: Buffer }} img
 * @returns {Buffer}
 */
export function encodePng(img) {
  const { width, height, data } = img
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter type None，编码简单且体积可接受
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/**
 * 双线性缩放（带 alpha 预乘，避免透明边缘发黑）。
 * @param {{ width: number, height: number, data: Buffer }} img
 * @param {number} targetW 目标宽
 * @param {number} targetH 目标高
 */
export function resize(img, targetW, targetH) {
  const { width: sw, height: sh, data: src } = img
  const out = Buffer.alloc(targetW * targetH * 4)
  const scaleX = sw / targetW
  const scaleY = sh / targetH

  for (let y = 0; y < targetH; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * scaleY - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(sh - 1, y0 + 1)
    const wy = fy - y0

    for (let x = 0; x < targetW; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * scaleX - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(sw - 1, x0 + 1)
      const wx = fx - x0

      let r = 0
      let g = 0
      let b = 0
      let a = 0

      for (let dy = 0; dy <= 1; dy++) {
        const yy = dy === 0 ? y0 : y1
        const wy2 = dy === 0 ? 1 - wy : wy
        for (let dx = 0; dx <= 1; dx++) {
          const xx = dx === 0 ? x0 : x1
          const w = (dx === 0 ? 1 - wx : wx) * wy2
          if (w === 0) continue
          const i = (yy * sw + xx) * 4
          // 预乘 alpha 后累加：分子分母必须同为 0~1 尺度，否则颜色会被整体压暗
          const alpha = src[i + 3] / 255
          r += src[i] * alpha * w
          g += src[i + 1] * alpha * w
          b += src[i + 2] * alpha * w
          a += alpha * w
        }
      }

      const o = (y * targetW + x) * 4
      if (a > 0.0001) {
        out[o] = Math.min(255, Math.round(r / a))
        out[o + 1] = Math.min(255, Math.round(g / a))
        out[o + 2] = Math.min(255, Math.round(b / a))
        out[o + 3] = Math.min(255, Math.round(a * 255))
      }
    }
  }

  return { width: targetW, height: targetH, data: out }
}

/**
 * 以「填满」方式缩放并居中裁切（cover）。
 * 源图是方形，目标是宽幅时，填满宽度后垂直裁掉多余部分，
 * 保留中央横向条带（云形 + 四厂商色圆点），得到宽幅 logo 条。
 * @param {{ width: number, height: number, data: Buffer }} img
 * @param {number} targetW
 * @param {number} targetH
 */
export function cover(img, targetW, targetH) {
  const { width: sw, height: sh, data: src } = img
  const scale = Math.max(targetW / sw, targetH / sh)
  const scaledW = Math.max(targetW, Math.round(sw * scale))
  const scaledH = Math.max(targetH, Math.round(sh * scale))
  const scaled = resize(img, scaledW, scaledH)
  const ox = Math.floor((scaledW - targetW) / 2)
  const oy = Math.floor((scaledH - targetH) / 2)

  const out = Buffer.alloc(targetW * targetH * 4)
  for (let y = 0; y < targetH; y++) {
    for (let x = 0; x < targetW; x++) {
      const si = ((oy + y) * scaledW + (ox + x)) * 4
      const di = (y * targetW + x) * 4
      out[di] = scaled.data[si]
      out[di + 1] = scaled.data[si + 1]
      out[di + 2] = scaled.data[si + 2]
      out[di + 3] = scaled.data[si + 3]
    }
  }
  return { width: targetW, height: targetH, data: out }
}

/**
 * 在指定区域铺纯色（用于生成非方形资产的背景）。
 * @param {{ width: number, height: number, data: Buffer }} img
 * @param {[number, number, number, number]} rgba
 */
export function fillBackground(img, rgba) {
  const { width, height, data } = img
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgba[0]
    data[i * 4 + 1] = rgba[1]
    data[i * 4 + 2] = rgba[2]
    data[i * 4 + 3] = rgba[3]
  }
  return img
}

/**
 * 把 src 图按比例缩放后居中贴到 dst（可指定背景色）。
 * @param {{ width: number, height: number, data: Buffer }} dst
 * @param {{ width: number, height: number, data: Buffer }} src
 * @param {[number, number, number, number]} bg
 */
export function drawCentered(dst, src, bg) {
  fillBackground(dst, bg)
  const ratio = Math.min(dst.width / src.width, dst.height / src.height)
  const w = Math.max(1, Math.round(src.width * ratio))
  const h = Math.max(1, Math.round(src.height * ratio))
  const scaled = resize(src, w, h)
  const ox = Math.floor((dst.width - w) / 2)
  const oy = Math.floor((dst.height - h) / 2)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4
      const alpha = scaled.data[si + 3] / 255
      if (alpha === 0) continue
      const di = ((oy + y) * dst.width + (ox + x)) * 4
      const dstAlpha = dst.data[di + 3] / 255
      const outAlpha = alpha + dstAlpha * (1 - alpha)
      if (outAlpha === 0) continue
      for (let c = 0; c < 3; c++) {
        dst.data[di + c] = Math.round(
          (scaled.data[si + c] * alpha + dst.data[di + c] * dstAlpha * (1 - alpha)) / outAlpha
        )
      }
      dst.data[di + 3] = Math.round(outAlpha * 255)
    }
  }
  return dst
}
