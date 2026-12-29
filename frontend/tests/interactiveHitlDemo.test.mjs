import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, mkdir } from 'node:fs/promises'
import { URL } from 'node:url'
import { env } from 'node:process'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const doc = await readFile(new URL('../../docs/API_CONTRACT.md', import.meta.url), 'utf8')
const section = doc.slice(doc.indexOf('### 4.5.'), doc.indexOf('## 5.'))
const sample = JSON.parse(section.slice(section.indexOf('{', section.indexOf('**Response')), section.lastIndexOf('}') + 1))

const demoId = 'd0000004-0000-4000-8000-000000000001'
const regularId = 'd0000001-0000-4000-8000-000000000001'
const demoKey = 'adc.demo.review.v1.hitl-practice.' + demoId
const regularKey = 'adc.demo.review.v1.record.' + regularId
const shotDir = env.DEMO09_SHOTS

test('Interactive HITL demo · full UI E2E in Chrome', async t => {
  if (shotDir) await mkdir(shotDir, { recursive: true })
  const vite = await createServer({
    cacheDir: 'node_modules/.vite-demo09-test',
    server: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => vite.close())
  await vite.listen()

  const browser = await chromium.launch({ channel: 'chrome' })
  t.after(() => browser.close())
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  context.setDefaultTimeout(12000)
  const page = await context.newPage()
  const base = vite.resolvedUrls.local[0]
  const main = page.locator('main')
  const button = name => page.getByRole('button', { name, exact: true })
  const independentPanel = page.locator('section[aria-labelledby="independent-title"]')
  const aiPanel = page.locator('section[aria-label="Đánh giá sơ bộ của AI"]')
  const feedbackPanel = page.locator('section[aria-labelledby="feedback-title"]')
  const dialog = page.getByRole('dialog')

  async function setTheme(theme, viaDom = false) {
    if (viaDom) {
      await page.evaluate(mode => {
        globalThis.document.documentElement.classList.toggle('dark', mode === 'dark')
        globalThis.document.documentElement.dataset.theme = mode
      }, theme)
      await page.evaluate(() => new Promise(resolve => globalThis.setTimeout(resolve, 320)))
    } else {
      const label = theme === 'dark' ? 'Chuyển sang nền tối' : 'Chuyển sang nền sáng'
      const toggle = page.getByRole('button', { name: label })
      if (await toggle.count()) await toggle.first().click()
    }
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
  }

  async function checkLayoutAndShot(name, fullPage = true) {
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      for (const theme of ['light', 'dark']) {
        await setTheme(theme, !fullPage)
        await page.evaluate(() => globalThis.document.fonts.ready)
        const overflow = await page.locator('html, main, main section, main article, main dialog')
          .evaluateAll(nodes => nodes
            .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
            .map(el => el.tagName + ':' + el.className))
        assert.deepEqual(overflow, [], `${name} overflow at ${width} ${theme}`)
        if (shotDir) {
          await page.screenshot({
            fullPage,
            path: `${shotDir}/${name}-${theme}-${width}.png`,
          })
        }
      }
    }
    await setTheme('light', !fullPage)
    await page.setViewportSize({ width: 1440, height: 900 })
  }

  // 01. Open /lecturer and select Lecturer role.
  await page.goto(base + 'lecturer')
  await page.getByRole('button', { name: 'Giảng viên', exact: true }).first().click()
  const folders = main.locator('li a')
  assert.equal(await folders.count(), 4)
  // Balanced 2x2 grid on desktop.
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.equal(await folders.evaluateAll(links => new Set(links.map(el => el.offsetLeft)).size), 2)
  await main.getByText('Thực hành duyệt', { exact: true }).waitFor()
  await checkLayoutAndShot('01-desk-4-folders')

  // Save a private draft on a regular session to verify reset never affects it.
  await folders.filter({ hasText: 'Sinh viên 01' }).click()
  await page.getByLabel('Nhận xét dành cho sinh viên').fill('Ghi chú phiên thường')
  await button('Lưu nhận xét').click()
  await page.getByText('Quay lại danh sách').click()
  await folders.first().waitFor()
  // Regular session must NOT have reset demo button.
  await folders.filter({ hasText: 'Sinh viên 01' }).click()
  assert.equal(await button('Đặt lại phiên demo').count(), 0)
  await page.getByText('Quay lại danh sách').click()
  await folders.first().waitFor()

  // 03. Open DEMO HITL session.
  await folders.filter({ hasText: 'Thực hành duyệt' }).click()
  await page.waitForURL(base + 'lecturer?sessionId=' + demoId)
  await main.getByText('Phiên thực hành - Dữ liệu mẫu phục vụ trình diễn quy trình đánh giá.').waitFor()
  // 04. Verify AI assessment is hidden before lock and independent scores are blank.
  assert.equal(await aiPanel.locator('dl, h3').count(), 0)
  assert.equal(await independentPanel.locator('input[type=radio]:checked').count(), 0)
  await checkLayoutAndShot('02-demo-session-independent')

  // 05. Enter valid independent assessment scores & note.
  for (const [code, item] of Object.entries(sample.dimensions)) {
    await independentPanel.locator(`input[name="${code}"][value="${item.score}"]`).locator('..').click()
  }
  await independentPanel.getByLabel('Nhận xét D1', { exact: true }).fill('Sinh viên trình bày rõ mục tiêu đề tài.')
  await independentPanel.getByLabel('Nhận xét tổng quan độc lập').fill('Đánh giá độc lập trước khi xem AI.')
  // 06. Save assessment.
  await button('Lưu đánh giá').click()
  await independentPanel.getByRole('status').filter({ hasText: 'Đã lưu' }).waitFor()
  assert.equal(await aiPanel.locator('dl, h3').count(), 0)

  // 07. Lock assessment via dialog.
  await button('Khóa đánh giá độc lập').click()
  await dialog.getByRole('heading', { name: 'Khóa đánh giá độc lập?' }).waitFor()
  await button('Xác nhận khóa').click()
  await independentPanel.getByText('Đã khóa đánh giá độc lập').waitFor()
  // 08. Verify AI assessment appears unchanged from §4.5 with clean placeholder presentation.
  await aiPanel.getByText('Đánh giá AI mẫu chỉ phục vụ minh họa quy trình.').waitFor()
  await aiPanel.getByText(sample.dimensions.D5.rationale).waitFor()
  assert.equal(await aiPanel.getByText('Chưa có diễn giải', { exact: true }).count(), 4)
  assert.equal(await aiPanel.getByText('Chưa có dữ liệu', { exact: true }).count(), 4)
  assert.ok(!(await aiPanel.textContent()).includes(sample.overall_feedback))
  await checkLayoutAndShot('03-ai-revealed-after-lock')

  // 09. Enter lecturer feedback and lecturer identity.
  const comment = 'Nhận xét chính thức từ phiên thực hành DEMO HITL.\nSinh viên cần bổ sung phần giới hạn nghiên cứu.'
  const overrideReason = 'Điều chỉnh mức D1 lên 4 sau khi đối chiếu biên bản hỏi đáp.'
  await feedbackPanel.getByLabel('Nhận xét dành cho sinh viên').fill(comment)
  await button('Lưu nhận xét').click()
  await feedbackPanel.getByRole('status').filter({ hasText: 'Đã lưu' }).waitFor()

  // Select final scores (10. override D1 from AI score 3 to 4).
  for (const [code, item] of Object.entries(sample.dimensions)) {
    await feedbackPanel.getByLabel('Mức cuối dự kiến ' + code).selectOption(String(item.score))
  }
  await feedbackPanel.getByLabel('Mức cuối dự kiến D1').selectOption('4')
  await feedbackPanel.getByLabel('Mã giảng viên').fill('GV-DEMO-01')
  await feedbackPanel.getByLabel('Tên hiển thị').fill('TS. Nguyễn Văn Mẫu (DEMO)')
  const submit = feedbackPanel.getByRole('button', { name: 'Xác nhận kết quả' })
  assert.ok(await submit.isDisabled())
  await feedbackPanel.getByText('Cần nhập lý do hiệu chỉnh vì mức cuối khác với đánh giá AI.').waitFor()
  await feedbackPanel.getByLabel('Lý do hiệu chỉnh').fill(overrideReason)
  assert.ok(await submit.isEnabled())
  await checkLayoutAndShot('04-feedback-and-comparison')

  // 11. Open confirmation dialog.
  await submit.click()
  await dialog.getByRole('heading', { name: 'Xác nhận kết quả phản biện?' }).waitFor()
  await checkLayoutAndShot('05-confirm-approval-dialog', false)

  // 12. Confirm in dialog.
  await dialog.getByRole('button', { name: 'Xác nhận kết quả' }).click()
  // 13. Verify red stamp ĐÃ DUYỆT and success banner.
  await main.getByText('Đã xác nhận kết quả thành công.').waitFor()
  await main.getByText('ĐÃ DUYỆT', { exact: true }).waitFor()
  await main.getByText('Kết quả trình diễn · Dữ liệu mẫu Thực hành duyệt').waitFor()
  // 14. Verify all editing is locked (only the compact reset button and transcript toggles remain visible in detail view).
  assert.equal(await main.locator('input:visible, textarea:visible, select:visible').count(), 0)
  assert.equal(await main.locator('button:visible', { hasText: 'Lưu đánh giá' }).count(), 0)
  assert.equal(await main.locator('button:visible', { hasText: 'Khóa đánh giá độc lập' }).count(), 0)
  assert.equal(await main.locator('button:visible', { hasText: 'Xác nhận kết quả' }).count(), 0)
  assert.equal(await main.locator('button:visible', { hasText: 'Yêu cầu xem lại' }).count(), 0)
  assert.equal(await button('Đặt lại phiên demo').count(), 1)
  await checkLayoutAndShot('06-approved-with-stamp')

  // 15. Reload and verify result persists cleanly without replaying approval banner.
  await page.reload()
  await main.getByText('ĐÃ DUYỆT', { exact: true }).waitFor()
  await main.getByText(comment.split('\n')[0]).waitFor()
  assert.equal(await main.getByText('Đã xác nhận kết quả thành công.').count(), 0)

  // Check Lecturer desk list updated to Đã duyệt 1.
  await page.getByText('Quay lại danh sách').click()
  await page.getByText('Đã duyệt 1', { exact: true }).waitFor()
  await page.getByText('Chờ duyệt 2', { exact: true }).waitFor()
  await folders.filter({ hasText: 'Thực hành duyệt' }).click()
  await main.getByText('ĐÃ DUYỆT', { exact: true }).waitFor()

  // 16 & 17. Click "Xem kết quả sinh viên", then switch to Student role and open ResultPage for the demo session.
  await main.getByRole('link', { name: 'Xem kết quả sinh viên' }).click()
  await page.waitForURL(base + 'result?sessionId=' + demoId)
  await main.getByText('ĐÃ DUYỆT', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: 'Sinh viên', exact: true }).first().click()
  await page.getByRole('link', { name: 'Kết quả', exact: true }).first().click()
  await page.waitForURL(base + 'result')
  await main.getByRole('combobox').selectOption(demoId)
  await page.waitForURL(base + 'result?sessionId=' + demoId)
  // 18. Verify student sees official published result, stamp, comment, lecturer, and NO internal drafts/override reason/reset button.
  await main.getByText('ĐÃ DUYỆT', { exact: true }).first().waitFor()
  await main.getByText(comment.split('\n')[0]).waitFor()
  await main.getByText('TS. Nguyễn Văn Mẫu (DEMO)').waitFor()
  await main.getByText('Phiên thực hành - Dữ liệu mẫu phục vụ trình diễn quy trình đánh giá.').waitFor()
  assert.ok(!(await main.textContent()).includes(overrideReason))
  assert.ok(!(await main.textContent()).includes('Đánh giá độc lập trước khi xem AI.'))
  assert.equal(await main.locator('button, input, textarea').count(), 0)
  await checkLayoutAndShot('07-student-result-approved')

  // Verify storage separation: DEMO HITL stored under hitl-practice prefix, regular under record prefix.
  const storageKeys = await page.evaluate(() => Object.keys(globalThis.localStorage))
  assert.ok(storageKeys.includes(demoKey))
  assert.ok(storageKeys.includes(regularKey))

  // 19. Return to Lecturer role and DEMO HITL detail.
  await page.getByRole('button', { name: 'Giảng viên', exact: true }).first().click()
  await page.goto(base + 'lecturer?sessionId=' + demoId)
  await main.getByText('ĐÃ DUYỆT', { exact: true }).waitFor()

  // 20. Open reset demo dialog, test Cancel first, then confirm reset.
  await button('Đặt lại phiên demo').click()
  await dialog.getByRole('heading', { name: 'Đặt lại phiên thực hành?' }).waitFor()
  await checkLayoutAndShot('08-reset-demo-dialog', false)
  await button('Hủy').click()
  await main.getByText('ĐÃ DUYỆT', { exact: true }).waitFor()
  await button('Đặt lại phiên demo').click()
  await dialog.getByRole('button', { name: 'Đặt lại phiên demo' }).click()

  // 21. Verify practice session is reset to PENDING, AI hidden, can practice again.
  await main.getByText('Đã đặt lại phiên demo. Bạn có thể thực hành lại từ đầu.').waitFor()
  assert.equal(await aiPanel.locator('dl, h3').count(), 0)
  assert.equal(await independentPanel.locator('input[type=radio]:checked').count(), 0)
  assert.equal(await page.evaluate(k => globalThis.localStorage.getItem(k), demoKey), null)

  // 22. Verify the other 3 sessions were completely untouched.
  const regularRecord = await page.evaluate(k => JSON.parse(globalThis.localStorage.getItem(k)), regularKey)
  assert.equal(regularRecord.record.draft.comment, 'Ghi chú phiên thường')
  await page.getByText('Quay lại danh sách').click()
  await page.getByText('Tất cả 4', { exact: true }).waitFor()
  await page.getByText('Chờ duyệt 3', { exact: true }).waitFor()
  await page.getByText('Đã duyệt 0', { exact: true }).waitFor()
})
