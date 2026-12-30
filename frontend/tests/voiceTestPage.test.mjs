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

test('VoiceBar on /defense · D4.5 real vi-VN STT (interim, final, edit, stop, abort on turn/leave, anti-overlap, errors)', async t => {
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
    globalThis.__sttInstances = []
    globalThis.__sttStopCalls = 0
    globalThis.__sttAbortCalls = 0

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

    globalThis.SpeechRecognition = class ControllableSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
        globalThis.__sttInstances.push(this)
      }
      start() {
        this.onstart?.()
      }
      stop() {
        globalThis.__sttStopCalls += 1
        this.onend?.()
      }
      abort() {
        globalThis.__sttAbortCalls += 1
        this.onend?.()
      }
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO VoiceBar STT',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  const textarea = page.locator('textarea')
  await textarea.waitFor()

  // 1. Click "Nghe câu hỏi" -> speaks with vi-VN voice and shows speaking badge.
  await page.getByRole('button', { name: 'Nghe câu hỏi', exact: true }).click()
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), 1)
  assert.equal(await page.evaluate(() => globalThis.__speakCalls[0].lang), 'vi-VN')
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'speaking')

  // 2. Click Mic -> cancels TTS (anti-overlap), starts vi-VN STT, badge becomes listening.
  const cancelsBeforeMic = await page.evaluate(() => globalThis.__cancelCalls)
  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  assert.ok((await page.evaluate(() => globalThis.__cancelCalls)) > cancelsBeforeMic)
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'listening')
  const sttMeta = await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    return { lang: rec.lang, interimResults: rec.interimResults, continuous: rec.continuous }
  })
  assert.deepEqual(sttMeta, { lang: 'vi-VN', interimResults: true, continuous: true })

  // 3. Emit interim transcript -> displays live preview without overwriting textarea yet; check 320px/390px + dark mode.
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onresult?.({
      resultIndex: 0,
      results: { length: 1, 0: { isFinal: false, length: 1, 0: { transcript: 'Em xin trình bày' } } },
    })
  })
  await page.locator('[data-voice-interim]').waitFor()
  assert.match(await page.locator('[data-voice-interim]').innerText(), /Em xin trình bày/)
  assert.equal(await textarea.inputValue(), '')

  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Chuyển sang nền tối', exact: true }).click()
    }
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const overflow = await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.document.documentElement.clientWidth,
      )
      assert.equal(overflow, false, `VoiceBar interim overflow at ${theme} ${width}px`)
    }
  }

  // 4. Emit final transcript -> populates textarea so student can edit before sending.
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onresult?.({
      resultIndex: 0,
      results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: 'Em xin trình bày mục tiêu nghiên cứu.' } } },
    })
  })
  assert.equal(await textarea.inputValue(), 'Em xin trình bày mục tiêu nghiên cứu.')
  await textarea.fill('Em xin trình bày mục tiêu nghiên cứu đã chỉnh sửa.')
  assert.equal(await textarea.inputValue(), 'Em xin trình bày mục tiêu nghiên cứu đã chỉnh sửa.')

  // 5. Click Mic again -> stops cleanly, clears interim, returns to idle (badge hidden).
  const stopsBefore = await page.evaluate(() => globalThis.__sttStopCalls)
  await page.getByRole('button', { name: 'Dừng ghi âm', exact: true }).click()
  assert.ok((await page.evaluate(() => globalThis.__sttStopCalls)) > stopsBefore)
  assert.equal(await page.locator('[data-voice-state]').count(), 0)
  assert.equal(await page.locator('[data-voice-interim]').count(), 0)

  // 6. Start STT then send answer (turn change) -> automatically aborts STT.
  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'listening')
  const abortsBeforeTurn = await page.evaluate(() => globalThis.__sttAbortCalls)
  await page.getByRole('button', { name: 'Gửi câu trả lời', exact: true }).click()
  await page.locator('ol > li').nth(1).waitFor()
  assert.ok((await page.evaluate(() => globalThis.__sttAbortCalls)) > abortsBeforeTurn)

  // 7. Emit not-allowed error -> shows clear Vietnamese alert and error badge.
  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onerror?.({ error: 'not-allowed' })
    rec.onend?.()
  })
  const sttAlert = page.getByRole('alert')
  await sttAlert.waitFor()
  assert.match(await sttAlert.innerText(), /chưa được cấp quyền sử dụng micro/i)
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'error')

  // 8. Start STT then leave page -> automatically aborts STT on unmount.
  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  const abortsBeforeLeave = await page.evaluate(() => globalThis.__sttAbortCalls)
  await page.getByRole('link', { name: 'Trang chủ', exact: true }).click()
  await page.waitForURL(base)
  await page.getByRole('heading', { level: 1, name: /Vững vàng bảo vệ luận văn/ }).waitFor()
  assert.ok((await page.evaluate(() => globalThis.__sttAbortCalls)) > abortsBeforeLeave)

  assert.deepEqual(errors, [])
})

test('VoiceBar on /defense · unsupported STT browser shows clear Vietnamese notice without fake text', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(10000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    Object.defineProperty(globalThis, 'SpeechRecognition', { configurable: true, value: undefined })
    Object.defineProperty(globalThis, 'webkitSpeechRecognition', { configurable: true, value: undefined })
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO No STT',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  const textarea = page.locator('textarea')
  await textarea.waitFor()

  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  await page.getByText(/chưa hỗ trợ nhận diện giọng nói tiếng Việt/i).waitFor()
  assert.equal(await textarea.inputValue(), '')
  assert.deepEqual(errors, [])
})

test('DefensePage · D4.6 Auto-read vi-VN toggle, Barge-in on typing, STT abort on speaker click, and missing vi-VN warning', async t => {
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
    globalThis.__sttInstances = []
    globalThis.__sttAbortCalls = 0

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

    globalThis.SpeechRecognition = class ControllableSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
        globalThis.__sttInstances.push(this)
      }
      start() {
        this.onstart?.()
      }
      stop() {
        this.onend?.()
      }
      abort() {
        globalThis.__sttAbortCalls += 1
        this.onend?.()
      }
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.6 Auto-read',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  const textarea = page.locator('textarea#answer')
  await textarea.waitFor()

  // 1. "Vấn đáp tự động" defaults to aria-pressed="false" and never speaks automatically.
  const autoReadBtn = page.getByRole('button', { name: 'Vấn đáp tự động', exact: true })
  assert.equal(await autoReadBtn.getAttribute('aria-pressed'), 'false')
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), 0)

  // Check mobile 320px/390px + Light/Dark Mode zero horizontal overflow with Header toggle.
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') {
      await page.getByRole('button', { name: 'Chuyển sang nền tối', exact: true }).click()
    }
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const overflow = await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth > globalThis.document.documentElement.clientWidth,
      )
      assert.equal(overflow, false, `DefensePage D4.6 overflow at ${theme} ${width}px`)
    }
  }
  await page.setViewportSize({ width: 1280, height: 844 })

  // 2. Turn "Tự đọc" ON -> immediately reads turn 1 with vi-VN voice.
  await autoReadBtn.click()
  assert.equal(await autoReadBtn.getAttribute('aria-pressed'), 'true')
  await page.locator('[data-voice-state="speaking"]').waitFor()
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), 1)
  assert.equal(await page.evaluate(() => globalThis.__speakCalls[0].lang), 'vi-VN')

  // 3. Barge-in on typing: typing in textarea immediately cancels speech and exits speaking state.
  const cancelsBeforeType = await page.evaluate(() => globalThis.__cancelCalls)
  await textarea.fill('Em xin trả lời câu hỏi đầu tiên.')
  const cancelsAfterType = await page.evaluate(() => globalThis.__cancelCalls)
  assert.ok(cancelsAfterType > cancelsBeforeType, 'Barge-in typing must call speechSynthesis.cancel()')
  assert.equal(await page.locator('[data-voice-state]').count(), 0)
  // With autoRead ON and idle, the speaker button label is "Nghe lại".
  await page.getByRole('button', { name: 'Nghe lại', exact: true }).waitFor()

  // 4. Submit turn -> moves to turn 2 and auto-reads turn 2 automatically!
  await page.getByRole('button', { name: 'Gửi câu trả lời', exact: true }).click()
  await page.locator('ol > li').nth(1).waitFor()
  await page.locator('[data-voice-state="speaking"]').waitFor()
  const speakAfterTurn2 = await page.evaluate(() => globalThis.__speakCalls)
  assert.equal(speakAfterTurn2.length, 2, 'Auto-read must speak turn 2 automatically')
  assert.equal(speakAfterTurn2[1].lang, 'vi-VN')

  // 5. STT listening -> click speaker button ("Nghe lại") calls abort() on STT before speaking.
  await page.getByRole('button', { name: 'Nhập bằng giọng nói', exact: true }).click()
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'listening')
  const abortsBeforeSpeak = await page.evaluate(() => globalThis.__sttAbortCalls)
  await page.getByRole('button', { name: 'Nghe lại', exact: true }).click()
  assert.ok((await page.evaluate(() => globalThis.__sttAbortCalls)) > abortsBeforeSpeak, 'Speaker click must abort active STT')
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'speaking')

  // 6. Turn "Tự đọc" OFF -> stops reading immediately; when no vi-VN voice, turning ON shows warning and does NOT speak.
  const cancelsBeforeOff = await page.evaluate(() => globalThis.__cancelCalls)
  await autoReadBtn.click()
  assert.equal(await autoReadBtn.getAttribute('aria-pressed'), 'false')
  assert.ok((await page.evaluate(() => globalThis.__cancelCalls)) > cancelsBeforeOff)

  await page.evaluate(() => {
    globalThis.__mockVoices = [{ name: 'English US', lang: 'en-US' }]
  })
  const speaksBeforeMissingVi = await page.evaluate(() => globalThis.__speakCalls.length)
  await autoReadBtn.click()
  await page.getByText(/chưa có giọng đọc tiếng Việt \(vi-VN\)/i).waitFor()
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), speaksBeforeMissingVi)

  assert.deepEqual(errors, [])
})

test('DefensePage · D4.7 Hands-free full loop (auto-read -> auto-mic -> interim + 2s silence -> flush & auto-submit -> read turn 2)', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__speakCalls = []
    globalThis.__utterances = []
    globalThis.__cancelCalls = 0
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]
    globalThis.__sttInstances = []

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
          globalThis.__utterances.push(utterance)
          utterance.onstart?.()
        },
        cancel: () => {
          globalThis.__cancelCalls += 1
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    globalThis.SpeechRecognition = class ControllableSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
        globalThis.__sttInstances.push(this)
      }
      start() {
        this.onstart?.()
      }
      stop() {
        // Simulate Chrome/Edge emitting a late final right on stop() to verify no duplicate text.
        this.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: true, length: 1, 0: { transcript: 'Em xin trình bày câu trả lời chỉ ở interim.' } },
          },
        })
        this.onend?.()
      }
      abort() {
        this.onend?.()
      }
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.7 Hands-free 2s',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea#answer').waitFor()

  // Turn on "Vấn đáp tự động" -> auto-reads turn 1.
  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()
  assert.equal(await page.evaluate(() => globalThis.__speakCalls.length), 1)

  // Finish reading turn 1 naturally -> after ~250ms, STT opens automatically.
  await page.evaluate(() => {
    globalThis.__utterances.at(-1)?.onend?.()
  })
  await page.locator('[data-voice-state="listening"]').waitFor()

  // Student speaks ONLY interim (no isFinal yet) and pauses for 2s -> flushes interim & auto-submits!
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: 'Em xin trình bày câu trả lời chỉ ở interim.' } },
      },
    })
  })
  await page.locator('[data-voice-interim]').waitFor()

  // After 2s silence -> auto-submits turn 1 (without duplicate text), advances to turn 2, and auto-reads turn 2.
  await page.locator('ol > li').nth(1).waitFor({ timeout: 6000 })
  assert.equal(
    await page.locator('ol strong + p').first().textContent(),
    'Em xin trình bày câu trả lời chỉ ở interim.',
  )
  await page.locator('[data-voice-state="speaking"]').waitFor({ timeout: 5000 })
  const calls = await page.evaluate(() => globalThis.__speakCalls)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].lang, 'vi-VN')

  assert.deepEqual(errors, [])
})

test('DefensePage · D4.7 stopping mic or typing during 2s silence cancels auto-submit and preserves draft', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__utterances = []
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]
    globalThis.__sttInstances = []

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
          globalThis.__utterances.push(utterance)
          utterance.onstart?.()
        },
        cancel: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    globalThis.SpeechRecognition = class ControllableSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
        globalThis.__sttInstances.push(this)
      }
      start() {
        this.onstart?.()
      }
      stop() {
        this.onend?.()
      }
      abort() {
        this.onend?.()
      }
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.7 Stop/Type Cancel',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  const textarea = page.locator('textarea#answer')
  await textarea.waitFor()

  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()
  await page.evaluate(() => {
    globalThis.__utterances.at(-1)?.onend?.()
  })
  await page.locator('[data-voice-state="listening"]').waitFor()

  // Speak interim, then click red Stop Mic button before 2s expires -> flushes text, cancels auto-submit.
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: 'Em xin trình bày để kiểm tra dừng tay.' } },
      },
    })
  })
  await page.locator('[data-voice-interim]').waitFor()
  await page.getByRole('button', { name: 'Dừng ghi âm', exact: true }).click()
  assert.equal(await textarea.inputValue(), 'Em xin trình bày để kiểm tra dừng tay.')

  // Wait > 2.3s to confirm auto-submit was cancelled and draft remains editable.
  await page.waitForTimeout(2300)
  assert.equal(await page.locator('ol > li').count(), 1)
  await textarea.fill('Em xin trình bày để kiểm tra dừng tay và sửa thêm.')
  assert.equal(await textarea.inputValue(), 'Em xin trình bày để kiểm tra dừng tay và sửa thêm.')
  assert.deepEqual(errors, [])
})

test('D4.8 · Leaving route during Hands-free TTS/STT cleans up cancel/abort with no post-unmount submit', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__utterances = []
    globalThis.__cancelCalls = 0
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]
    globalThis.__sttInstances = []
    globalThis.__sttAbortCalls = 0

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
          globalThis.__utterances.push(utterance)
          utterance.onstart?.()
        },
        cancel: () => {
          globalThis.__cancelCalls += 1
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    globalThis.SpeechRecognition = class ControllableSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
        globalThis.__sttInstances.push(this)
      }
      start() {
        this.onstart?.()
      }
      stop() {
        this.onend?.()
      }
      abort() {
        globalThis.__sttAbortCalls += 1
        this.onend?.()
      }
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.8 Leave Route',
    })
    return api.createSession({ thesis_id })
  })

  // Case A: Leave while TTS is speaking -> calls speechSynthesis.cancel().
  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea#answer').waitFor()
  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()

  const cancelsBeforeLeave = await page.evaluate(() => globalThis.__cancelCalls)
  await page.getByRole('link', { name: 'Về trang tải tài liệu' }).click()
  await page.waitForURL(base)
  await page.getByRole('heading', { level: 1, name: /Vững vàng bảo vệ luận văn/ }).waitFor()
  assert.ok((await page.evaluate(() => globalThis.__cancelCalls)) > cancelsBeforeLeave)

  // Case B: Leave while STT is listening with interim speech -> calls stt.abort() and never submits after unmount.
  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea#answer').waitFor()
  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()
  await page.evaluate(() => {
    globalThis.__utterances.at(-1)?.onend?.()
  })
  await page.locator('[data-voice-state="listening"]').waitFor()
  await page.evaluate(() => {
    const rec = globalThis.__sttInstances.at(-1)
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: false, length: 1, 0: { transcript: 'Câu trả lời đang nói dở trước khi rời trang' } },
      },
    })
  })
  await page.locator('[data-voice-interim]').waitFor()

  const abortsBeforeLeave = await page.evaluate(() => globalThis.__sttAbortCalls)
  await page.getByRole('link', { name: 'Lịch sử', exact: true }).click()
  await page.waitForURL(base + 'history')
  await page.getByRole('heading', { level: 1, name: /Lịch sử/ }).waitFor()
  assert.ok((await page.evaluate(() => globalThis.__sttAbortCalls)) > abortsBeforeLeave)

  // Wait > 2.3s to verify silence timer was cleared on unmount and no submitTurn ran.
  await page.waitForTimeout(2300)
  const storedTurns = await page.evaluate(id => {
    const raw = JSON.parse(globalThis.sessionStorage.getItem('adc.demo.api') || '{}')
    return (raw.sessions || []).find(s => s.id === id)?.turns?.length ?? 0
  }, session.session_id)
  assert.equal(storedTurns, 1, 'Must not submit turn after unmounting DefensePage')
  assert.deepEqual(errors, [])
})

test('D4.8 · Hands-free mic not-allowed shows Vietnamese alert and stops loop without infinite retries', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__utterances = []
    globalThis.__mockVoices = [{ name: 'Microsoft HoaiMy Online', lang: 'vi-VN' }]
    globalThis.__sttStartCount = 0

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
          globalThis.__utterances.push(utterance)
          utterance.onstart?.()
        },
        cancel: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    globalThis.SpeechRecognition = class DeniedSpeechRecognition {
      constructor() {
        this.lang = ''
        this.interimResults = false
        this.continuous = false
        this.onstart = null
        this.onresult = null
        this.onerror = null
        this.onend = null
      }
      start() {
        globalThis.__sttStartCount += 1
        this.onerror?.({ error: 'not-allowed' })
        this.onend?.()
      }
      stop() {}
      abort() {}
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.8 Mic Denied',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea#answer').waitFor()
  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()
  await page.evaluate(() => {
    globalThis.__utterances.at(-1)?.onend?.()
  })

  const alert = page.getByRole('alert')
  await alert.waitFor()
  assert.match(await alert.innerText(), /chưa được cấp quyền sử dụng micro/i)
  assert.equal(await page.locator('[data-voice-state]').getAttribute('data-voice-state'), 'error')

  // Wait 1.2s and confirm STT was only attempted once (no infinite retry loop).
  await page.waitForTimeout(1200)
  assert.equal(await page.evaluate(() => globalThis.__sttStartCount), 1)
  assert.deepEqual(errors, [])
})

test('D4.8 · Ending session (COMPLETED) while in Hands-free removes toggle, cancels TTS/STT cleanly', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  await page.addInitScript(() => {
    globalThis.__cancelCalls = 0
    globalThis.__sttStartCount = 0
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
          utterance.onstart?.()
        },
        cancel: () => {
          globalThis.__cancelCalls += 1
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    })

    globalThis.SpeechRecognition = class SpySpeechRecognition {
      start() {
        globalThis.__sttStartCount += 1
      }
      stop() {}
      abort() {}
    }
  })

  await page.goto(base)
  const session = await page.evaluate(async () => {
    const api = (await import('/src/services/api.ts')).createApi('STUDENT', { latencyMs: 0, processingMs: 0 })
    const { thesis_id } = await api.uploadDocument({
      file: new globalThis.File(['%PDF-'], 'demo.pdf', { type: 'application/pdf' }),
      title: 'DEMO D4.8 Complete Session',
    })
    return api.createSession({ thesis_id })
  })

  await page.goto(base + 'defense/' + session.session_id)
  await page.locator('textarea#answer').waitFor()
  await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).click()
  await page.locator('[data-voice-state="speaking"]').waitFor()

  const cancelsBeforeEnd = await page.evaluate(() => globalThis.__cancelCalls)
  await page.getByRole('button', { name: 'Kết thúc phiên phản biện', exact: true }).click()
  await page.getByRole('button', { name: 'Xác nhận kết thúc', exact: true }).click()
  await page.getByText(/Chỉ đọc/).waitFor()

  assert.equal(await page.getByRole('button', { name: 'Vấn đáp tự động', exact: true }).count(), 0)
  assert.ok((await page.evaluate(() => globalThis.__cancelCalls)) > cancelsBeforeEnd)

  await page.waitForTimeout(500)
  assert.equal(await page.evaluate(() => globalThis.__sttStartCount), 0)
  assert.deepEqual(errors, [])
})

test('D4.8 · Mobile 320px/390px zero horizontal overflow sweep across main routes in Light & Dark Mode', async t => {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  t.after(() => page.close())
  page.setDefaultTimeout(15000)

  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })

  const studentRoutes = ['/', '/history', '/voice-test', '/result']
  for (const theme of ['light', 'dark']) {
    await page.goto(base)
    if (theme === 'dark') {
      const darkBtn = page.getByRole('button', { name: 'Chuyển sang nền tối', exact: true })
      if (await darkBtn.count()) await darkBtn.click()
    }
    for (const route of studentRoutes) {
      await page.goto(base + route.slice(1))
      await page.locator('main h1').first().waitFor()
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 })
        const overflow = await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth > globalThis.document.documentElement.clientWidth,
        )
        assert.equal(overflow, false, `Overflow on ${route} at ${theme} ${width}px`)
      }
    }
  }

  // Check Lecturer desk route as well.
  await page.getByRole('button', { name: 'Giảng viên', exact: true }).first().click()
  await page.waitForURL(base + 'lecturer')
  await page.locator('main h1').first().waitFor()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const overflow = await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth > globalThis.document.documentElement.clientWidth,
    )
    assert.equal(overflow, false, `Overflow on /lecturer at dark ${width}px`)
  }

  assert.deepEqual(errors, [])
})
