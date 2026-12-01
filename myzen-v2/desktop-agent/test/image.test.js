const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const jpeg = require('jpeg-js')
const { PNG } = require('pngjs')
const { processScreenshot } = require('../src/image')
const { makeCore } = require('./helpers')

// A fake desktop: window chrome, text-like stripes and some noise, so it is not trivially compressible.
function desktopPng(w, h, noise = 40) {
  const png = new PNG({ width: w, height: h })
  let seed = 7
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const text = y % 18 < 9 && x > 80 && x < w - 80 && ((x * 7 + y * 3) % 11 < 5)
      const base = y < 40 ? 40 : text ? 30 : 235 - ((x / w) * 30)
      const v = Math.max(0, Math.min(255, base + (rnd() - 0.5) * noise))
      png.data[i] = v; png.data[i + 1] = v; png.data[i + 2] = Math.min(255, v + 10); png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}
const decodeJpeg = (b) => jpeg.decode(b, { useTArray: true })

test('compression: 1920x1080 is downscaled to <=1280 wide, JPEG, <=80 KB', () => {
  const src = desktopPng(1920, 1080)
  const r = processScreenshot(src, { quality: 60, maxWidth: 1280, maxKb: 80 })
  assert.deepEqual([...r.buffer.subarray(0, 2)], [0xff, 0xd8])
  assert.ok(r.width <= 1280, `width ${r.width}`)
  assert.ok(r.buffer.length <= 80 * 1024, `size ${r.buffer.length}`)
  assert.ok(r.buffer.length < src.length / 5, 'much smaller than the source PNG')
  const out = decodeJpeg(r.buffer)
  assert.equal(out.width, r.width)
  assert.equal(Math.round((out.height / out.width) * 100), Math.round((1080 / 1920) * 100), 'aspect ratio kept')
  assert.equal(r.blurred, false)
})

test('compression: quality and max width settings are honoured; small images are not upscaled', () => {
  const src = desktopPng(1600, 900, 10)
  const a = processScreenshot(src, { quality: 90, maxWidth: 800, maxKb: 500 })
  const b = processScreenshot(src, { quality: 35, maxWidth: 800, maxKb: 500 })
  assert.equal(a.width, 800)
  assert.ok(a.buffer.length > b.buffer.length, 'lower quality -> smaller file')
  const small = processScreenshot(desktopPng(300, 200), { maxWidth: 1280 })
  assert.equal(small.width, 300)
  const tight = processScreenshot(src, { quality: 90, maxWidth: 1280, maxKb: 15 })
  assert.ok(tight.buffer.length <= 15 * 1024 || tight.width <= 320, 'size target drives quality then width down')
})

test('blur: output is far smoother than the unblurred version', () => {
  const sd = (img) => {
    let sum = 0, sq = 0, n = 0
    for (let i = 0; i < img.data.length; i += 4) { const v = img.data[i]; sum += v; sq += v * v; n++ }
    const m = sum / n
    return Math.sqrt(sq / n - m * m)
  }
  const png = new PNG({ width: 400, height: 300 })
  for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
    const i = (y * 400 + x) * 4
    const v = ((x >> 2) + (y >> 2)) % 2 ? 255 : 0 // fine checkerboard = "text"
    png.data[i] = png.data[i + 1] = png.data[i + 2] = v; png.data[i + 3] = 255
  }
  const src = PNG.sync.write(png)
  const sharp = decodeJpeg(processScreenshot(src, { blur: false }).buffer)
  const r = processScreenshot(src, { blur: true })
  assert.equal(r.blurred, true)
  assert.ok(sd(decodeJpeg(r.buffer)) < sd(sharp) * 0.2, 'blurred image has <20% of the contrast')
})

test('rejects non-images (fail closed)', () => {
  assert.throws(() => processScreenshot(Buffer.from('not an image')), /unsupported image/)
})

const shotsCore = (screens = {}, extra = {}) => {
  const ctx = makeCore({ settings: { screenshots: { enabled: true, teams: ['Engineering'], intervalMinutes: 10, maxKb: 80, ...screens }, ...extra } })
  ctx.core.screenshots.capturer = async () => desktopPng(1600, 900)
  return ctx
}

test('capture pipeline: stored file is a compressed JPEG with size and blurred flag in the queued metadata', async () => {
  const { core, dir } = shotsCore()
  await core.login('deena.s@barm.in', 'x')
  core.punch('in')
  const file = await core.screenshots.maybeCapture()
  assert.match(file, /\.jpg$/)
  const bytes = fs.readFileSync(path.join(dir, 'screenshots', file))
  assert.ok(bytes.length <= 80 * 1024)
  assert.ok(decodeJpeg(bytes).width <= 1280)
  const row = core.store.data.screenshots[0]
  assert.equal(row.size, bytes.length)
  assert.equal(row.blurred, false)
})

test('blur is applied from env, from org config and per team; env cannot weaken the org setting', async () => {
  const org = (cfg) => ({ ...cfg })
  const run = async (screens, config, dept = 'Engineering') => {
    const { core } = shotsCore(screens)
    core.cloud.enabled = true
    core.cloud.login = async () => ({ data: { token: 't', employee: { id: 'e', name: 'E', email: 'e@x.in', department: dept }, rules: [], consent: { version: '1', accepted: true }, config: { screenshots_enabled: 'true', screenshot_teams: '["*"]', ...config } } })
    core.cloud.acceptConsent = async () => ({ data: { ok: true } })
    core.cloud.history = async () => ({ data: {} })
    core.cloud.sync = async () => ({ data: { ok: true } })
    await core.login('e@x.in', 'p')
    core.punch('in')
    await core.screenshots.maybeCapture()
    return core.store.data.screenshots[0].blurred
  }
  assert.equal(await run({}, org({})), false)
  assert.equal(await run({}, org({ screenshot_blur: 'on' })), true, 'org switch')
  assert.equal(await run({}, org({ screenshot_blur_teams: '["Engineering"]' })), true, 'per-team')
  assert.equal(await run({}, org({ screenshot_blur_teams: '["Sales"]' })), false, 'other team unaffected')
  assert.equal(await run({ blur: true }, org({})), true, 'SCREENSHOT_BLUR=true on this PC')
  assert.equal(await run({ blur: false }, org({ screenshot_blur: 'on' })), true, 'SCREENSHOT_BLUR=false cannot remove an org requirement')
})

test('org quality/max-width settings reach the encoder; env overrides them', async () => {
  const { core } = shotsCore()
  core.cloud.enabled = true
  core.cloud.login = async () => ({ data: { token: 't', employee: { id: 'e', name: 'E', email: 'e@x.in', department: 'Engineering' }, rules: [], consent: { version: '1', accepted: true }, config: { screenshot_quality: '45', screenshot_max_width: '1000' } } })
  core.cloud.acceptConsent = async () => ({ data: { ok: true } })
  core.cloud.history = async () => ({ data: {} })
  core.cloud.sync = async () => ({ data: { ok: true } })
  await core.login('e@x.in', 'p')
  assert.deepEqual(core.screenshots.imageOptions(), { quality: 45, maxWidth: 1000, maxKb: 80, blur: false })
  core.screenshots.settings.screenshots.quality = 70
  core.screenshots.settings.screenshots.maxWidth = 640
  assert.deepEqual(core.screenshots.imageOptions(), { quality: 70, maxWidth: 640, maxKb: 80, blur: false })
})
