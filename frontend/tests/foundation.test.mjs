import assert from 'node:assert/strict'
import test from 'node:test'
import { URL } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

test('Frontend Foundation · Chrome', async t => {
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  await vite.listen()
  t.after(() => vite.close())
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  const requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('request', req => {
    if (new URL(req.url()).pathname.startsWith('/api/')) requests.push(req.method())
  })
  const base = vite.resolvedUrls.local[0]
  const heading = async text => page.getByRole('heading', { level: 1, name: text, exact: true }).waitFor()
  const studentHome = async () => {
    await page.getByRole('heading', { level: 1, name: /Vững vàng bảo vệ luận văn\s+trước hội đồng phản biện/ }).waitFor()
    await page.getByRole('heading', { level: 2, name: 'Tài liệu bảo vệ', exact: true }).waitFor()
  }
  const open = async path => page.goto(new URL(path, base).href)
  const role = name => page.getByRole('button', { name, exact: true })
  async function selected(name, path) {
    await page.waitForURL(new URL(path, base).href)
    assert.equal(await role(name).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('[aria-pressed=true]').count(), 1)
  }
  await t.test('Navbar, default student, role navigation and refresh', async () => {
    await open('/')
    await studentHome()
    await selected('Sinh viên', '/')
    assert.ok(await page.getByRole('navigation').isVisible())
    await role('Giảng viên').click()
    await heading('Không gian giảng viên')
    await page.reload()
    await selected('Giảng viên', '/lecturer')
    await role('Sinh viên').click()
    await selected('Sinh viên', '/')
    await page.reload()
    await selected('Sinh viên', '/')
  })
  await t.test('Invalid stored role falls back to STUDENT', async () => {
    await page.evaluate(() => globalThis.localStorage.setItem('adc.demo.role', 'ADMIN'))
    await page.reload()
    await selected('Sinh viên', '/')
  })
  await t.test('Reserved routes and fallback', async () => {
    for (const [path, text] of [
      ['/result', 'Kết quả phản biện'], ['/voice-test', 'Kiểm tra micrô'],
      ['/lecturer', 'Không gian giảng viên'], ['/missing', 'Không tìm thấy trang'],
    ]) {
      await open(path)
      await heading(text)
    }
    await page.getByRole('link', { name: 'Về trang chính' }).click()
    await studentHome()
  })
  await t.test('Defense deep link retains the supplied route parameter on reload', async () => {
    const param = 'route-parameter-test'
    await open('/defense/' + param)
    await heading('Phiên phản biện')
    await page.reload()
    await heading('Phiên phản biện')
    assert.equal(new URL(page.url()).pathname, '/defense/' + param)
    assert.match(await page.getByRole('alert').innerText(), /không hợp lệ/)
  })
  await t.test('Desktop, tablet and mobile layouts fit the viewport', async () => {
    for (const width of [1440, 1280, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 850 })
      for (const path of ['/', '/defense/long-route-parameter-for-responsive-layout-testing', '/lecturer']) {
        await open(path)
        await page.locator('main h1').waitFor()
        await page.evaluate(() => globalThis.document.fonts.ready)
        assert.ok(await pOverflowCheck(page), path + ' ' + width)
        assert.ok(await role('Giảng viên').isVisible())
      }
    }
  })
  await t.test('No API calls, console errors or page exceptions', () => {
    assert.deepEqual(requests, [])
    assert.deepEqual(errors, [])
  })
})

async function pOverflowCheck(page) {
  return page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth)
}
