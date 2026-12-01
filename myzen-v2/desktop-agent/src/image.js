const { PNG } = require('pngjs')
const jpeg = require('jpeg-js')

// Pure-JS screenshot post-processing (no native modules, so it works in Electron 27 / Node 18+ on Windows):
//   decode PNG -> area-average downscale to <= maxWidth -> optional blur -> JPEG, lowering quality and then width
//   until the file is <= maxKb. Blurring happens BEFORE encoding, so an unblurred copy never leaves this function.
const MIN_QUALITY = 30
const MIN_WIDTH = 320

function decode(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) {
    const png = PNG.sync.read(buf)
    return { data: png.data, width: png.width, height: png.height }
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true })
    return { data: Buffer.from(img.data), width: img.width, height: img.height }
  }
  throw new Error('unsupported image format (expected PNG or JPEG)')
}

// Area-average resize: each destination pixel is the mean of the source block it covers (good for text).
function resize(img, targetW) {
  if (img.width <= targetW) return img
  const targetH = Math.max(1, Math.round((img.height * targetW) / img.width))
  const out = Buffer.alloc(targetW * targetH * 4)
  const sx = img.width / targetW
  const sy = img.height / targetH
  for (let y = 0; y < targetH; y++) {
    const y0 = Math.floor(y * sy)
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) * sy)))
    for (let x = 0; x < targetW; x++) {
      const x0 = Math.floor(x * sx)
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((x + 1) * sx)))
      let r = 0, g = 0, b = 0
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * img.width + x0) * 4
        for (let xx = x0; xx < x1; xx++, i += 4) { r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2] }
      }
      const n = (y1 - y0) * (x1 - x0)
      const o = (y * targetW + x) * 4
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255
    }
  }
  return { data: out, width: targetW, height: targetH }
}

// Separable running-sum box blur, repeated (3 passes approximates a Gaussian). Edges clamp.
function boxBlur(img, radius, passes = 3) {
  const { width: w, height: h } = img
  let src = Buffer.from(img.data)
  let dst = Buffer.alloc(src.length)
  const size = radius * 2 + 1
  const pass = (horizontal) => {
    const lines = horizontal ? h : w
    const len = horizontal ? w : h
    const stride = horizontal ? 4 : w * 4
    const lineStride = horizontal ? w * 4 : 4
    for (let l = 0; l < lines; l++) {
      const base = l * lineStride
      for (let c = 0; c < 3; c++) {
        let sum = 0
        for (let k = -radius; k <= radius; k++) sum += src[base + Math.min(len - 1, Math.max(0, k)) * stride + c]
        for (let i = 0; i < len; i++) {
          dst[base + i * stride + c] = sum / size
          const add = Math.min(len - 1, i + radius + 1)
          const sub = Math.max(0, i - radius)
          sum += src[base + add * stride + c] - src[base + sub * stride + c]
        }
      }
      for (let i = 0; i < len; i++) dst[base + i * stride + 3] = 255
    }
    ;[src, dst] = [dst, src]
  }
  for (let p = 0; p < passes; p++) { pass(true); pass(false) }
  return { data: src, width: w, height: h }
}

function processScreenshot(input, { quality = 60, maxWidth = 1280, maxKb = 80, blur = false } = {}) {
  const q0 = Math.min(95, Math.max(MIN_QUALITY, Math.round(Number(quality)) || 60))
  const maxW = Math.max(MIN_WIDTH, Math.round(Number(maxWidth)) || 1280)
  const limit = Math.max(10, Number(maxKb) || 80) * 1024
  const src = decode(input)
  let width = Math.min(src.width, maxW)
  let q = q0
  let img = resize(src, width)
  if (blur) img = boxBlur(img, Math.max(4, Math.round(img.width / 160)))
  let out = jpeg.encode({ data: img.data, width: img.width, height: img.height }, q).data

  while (out.length > limit) {
    if (q > MIN_QUALITY) q = Math.max(MIN_QUALITY, q - 10)
    else if (width > MIN_WIDTH) {
      width = Math.max(MIN_WIDTH, Math.floor(width * 0.85))
      img = resize(src, width)
      if (blur) img = boxBlur(img, Math.max(4, Math.round(img.width / 160)))
    } else break
    out = jpeg.encode({ data: img.data, width: img.width, height: img.height }, q).data
  }
  return { buffer: Buffer.from(out), width: img.width, height: img.height, quality: q, blurred: !!blur, sourceWidth: src.width, sourceHeight: src.height }
}

module.exports = { processScreenshot, decode, resize, boxBlur }
