import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

let vite, browser, base

before(async () => {
  vite = await createServer({
    cacheDir: 'node_modules/.vite-voice-test',
    server: { host: '127.0.0.1', port: 0 },
  })
  await vite.listen()
  base = vite.resolvedUrls.local[0]
  browser = await chromium.launch({ channel: 'chrome', headless: true })
})

after(async () => {
  await browser?.close()
  await vite?.close()
})

test('VoiceTestPage · layout, 320px/390px mobile, Light/Dark mode, mic permission error, strict vi-VN TTS', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(10000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  // Stub getUserMedia to simulate NotAllowedError and stub speechSynthesis with en-US only first.
  await page.addInitScript(() => {
    globalThis.__speakCalls = []
    globalThis.__cancelCalls = 0
    globalThis.__mockVoices = [{ name: 'English US', lang: 'en-US' }]
    globalThis.__voiceListeners = []

    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
      },
    })

    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: class MockSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text
          this.lang = ''
          this.voice = null
          this.rate = 1
          this.onstart = null
          this.onend = null
          this.onerror = null
        }
      },
    })

    Object.defineProperty(globalThis, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => globalThis.__mockVoices,
        speak: utterance => {
          globalThis.__speakCalls.push({ text: utterance.text, lang: utterance.lang })
          utterance.onstart?.()
        },
        cancel: () => {
          globalThis.__cancelCalls += 1
        },
        addEventListener: (event, fn) => {
          if (event === 'voiceschanged') globalThis.__voiceListeners.push(fn)
        },
        removeEventListener: (event, fn) => {
          if (event === 'voiceschanged') {
            globalThis.__voiceListeners = globalThis.__voiceListeners.filter(l => l !== fn)
          }
        },
      },
    })
  })

  await page.goto(base + 'voice-test')
  await page.getByRole('heading', { level: 1, name: 'Kiểm tra micrô', exact: true }).waitFor()

  // Voice state badge stays hidden when idle (never list all 6 states).
  assert.equal(await page.locator('[data-voice-state]').count(), 0)

  // Responsive layout & zero horizontal overflow across Light and Dark modes.
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Chuyển sang nền tối', exact: true }).click()
    }
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme)

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      const overflow = await page.evaluate(() => {
        return globalThis.document.documentElement.scrollWidth > globalThis.document.documentElement.clientWidth
      })
      assert.equal(overflow, false, `horizontal overflow at ${theme} ${width}px`)
    }

    // Desktop 1280px has 2 columns (Mic + Speaker side-by-side).
    await page.setViewportSize({ width: 1280, height: 844 })
    const desktopCols = await page.locator('main [data-slot="card"]').evaluateAll(cards =>
      new Set(cards.map(c => Math.round(c.getBoundingClientRect().left))).size,
    )
    assert.equal(desktopCols, 2, 'desktop should show 2 columns')

    // Mobile 390px stacks into 1 column.
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileCols = await page.locator('main [data-slot="card"]').evaluateAll(cards =>
      new Set(cards.map(c => Math.round(c.getBoundingClientRect().left))).size,
    )
    assert.equal(mobileCols, 1, 'mobile should stack into 1 column')
  }

  // Strict vi-VN rule: with only en-US voice, clicking sample button MUST NOT speak.
  await page.getByRole('button', { name: 'Nghe thử câu hỏi mẫu' }).click()
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), 0)
  await page.getByText(/chưa có giọng đọc tiếng Việt \(vi-VN\)/i).first().waitFor()

  // Mic permission error shows alert, address-bar guide, and Retry button.
  await page.getByRole('button', { name: 'Bắt đầu ghi thử (5 giây)' }).click()
  const alert = page.getByRole('alert')
  await alert.waitFor()
  const alertText = await alert.innerText()
  assert.match(alertText, /quyền sử dụng micrô/i)
  assert.match(alertText, /thanh địa chỉ/i)
  await alert.getByRole('button', { name: 'Thử lại' }).waitFor()
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'error')

  // When a vi-VN voice arrives via voiceschanged, UI updates to show it and speaking uses vi-VN.
  await page.evaluate(() => {
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]
    for (const listener of globalThis.__voiceListeners) listener()
  })
  await page.getByText(/Giọng tiếng Việt khả dụng:.*Microsoft HoaiMy Online \(vi-VN\)/).waitFor()
  await page.getByRole('button', { name: 'Nghe thử câu hỏi mẫu' }).click()
  const speakCalls = await page.evaluate(() => globalThis.__speakCalls)
  assert.equal(speakCalls.length, 1)
  assert.equal(speakCalls[0].lang, 'vi-VN')

  // Leaving the page cancels speechSynthesis.
  const cancelsBefore = await page.evaluate(() => globalThis.__cancelCalls)
  await page.getByRole('link', { name: 'Về trang tải tài liệu' }).click()
  await page.waitForURL(base)
  await page.getByRole('heading', { level: 1, name: /Vững vàng bảo vệ luận văn/ }).waitFor()
  const cancelsAfter = await page.evaluate(() => globalThis.__cancelCalls)
  assert.ok(cancelsAfter > cancelsBefore, 'speechSynthesis.cancel() called on unmount')

  assert.deepEqual(errors, [])
})

test('VoiceBar on /defense · vi-VN TTS and Mic mô phỏng cancels speech to prevent overlap', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(10000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__speakCalls = []
    globalThis.__cancelCalls = 0
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]

    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: class MockSpeechSynthesisUtterance {
        constructor(text) {
          this.text = text
          this.lang = ''
          this.voice = null
          this.rate = 1
          this.onstart = null
          this.onend = null
          this.onerror = null
        }
      },
    })

    Object.defineProperty(globalThis, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => globalThis.__mockVoices,
        speak: utterance => {
          globalThis.__speakCalls.push({ text: utterance.text, lang: utterance.lang })
          utterance.onstart?.()
        },
        cancel: () => {
          globalThis.__cancelCalls += 1
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO VoiceBar',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea').waitFor()

  // Click "Nghe câu hỏi" -> speaks with vi-VN voice and shows speaking badge.
  await page.getByRole('button', { name: 'Nghe câu hỏi', exact: true }).click()
  const speakCalls = await page.evaluate(() => globalThis.__speakCalls)
  assert.equal(speakCalls.length, 1)
  assert.equal(speakCalls[0].lang, 'vi-VN')
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'speaking')

  // Click "Mic mô phỏng" -> automatically calls speechSynthesis.cancel() and inserts transcript.
  const cancelsBeforeMic = await page.evaluate(() => globalThis.__cancelCalls)
  await page.getByRole('button', { name: 'Mic mô phỏng', exact: true }).click()
  const cancelsAfterMic = await page.evaluate(() => globalThis.__cancelCalls)
  assert.ok(cancelsAfterMic > cancelsBeforeMic, 'speechSynthesis.cancel() called when Mic clicked')
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'idle')
  assert.match(await page.locator('textarea').inputValue(), /^\[Voice Mock\]/)

  assert.deepEqual(errors, [])
})
