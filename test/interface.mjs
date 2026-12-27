/** 用真实的窗口、表单和快捷键验收规则页、代理设置和使用说明，不发出任何网络请求。 */
import assert from 'node:assert/strict'

const checkBubble = async (main, trigger) => {
  const tip = main.getByRole('tooltip')
  await trigger.hover()
  await tip.waitFor()
  const anchor = await trigger.boundingBox()
  const box = await tip.boundingBox()
  const size = await main.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert(box.x >= 0 && box.x + box.width <= size.width)
  assert(box.y >= 0 && box.y + box.height <= size.height)
  assert(box.y + box.height <= anchor.y || box.y >= anchor.y + anchor.height)
  return tip
}

/** 内容放不下时应由内部区域滚动，不能把页面撑宽。 */
const checkFit = async (locator) =>
  assert(await locator.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))

const closeDialog = async (main) => {
  await main.keyboard.press('Escape')
  await main.getByRole('dialog').waitFor({ state: 'detached' })
}

const checkRules = async ({ main, shot, button, resize, snapshot }) => {
  const dialog = main.getByRole('dialog')
  await main.getByRole('img', { name: '暂无代理规则' }).waitFor()
  assert.equal(await main.locator('.rule-item').count(), 0)
  assert.equal(await main.locator('.view--network:visible').count(), 0)
  for (const name of ['记录范围', '暂停记录', '网络工具', '导出摘要'])
    assert.equal(
      await main.locator('.workspace').getByRole('button', { name, exact: true }).count(),
      0,
      name + ' 不应出现在规则页'
    )
  await shot('rules-empty')

  await main.locator('.add-btn').click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('form').evaluate((form) => form.noValidate), true)
  await button('保存规则').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await main.getByLabel('原地址', { exact: true }).getAttribute('aria-invalid'), 'true')
  await shot('rule-error')
  const tip = await checkBubble(main, button('域名映射'))
  await main.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert(await dialog.isVisible(), 'Esc 应先关闭提示，再关闭弹窗')
  await button('URL 转发').click()
  await dialog.getByRole('button', { name: '填入示例', exact: true }).click()
  assert.equal(await main.getByLabel('目标网址', { exact: true }).inputValue(), 'http://localhost:5173/mock/')
  await shot('rule-forward')
  await closeDialog(main)

  await main.locator('.toolbar').getByRole('button', { name: '批量导入', exact: true }).click()
  await dialog.getByRole('button', { name: '填写表格', exact: true }).click()
  await dialog.getByRole('button', { name: '填入示例', exact: true }).click()
  await button('预览规则').click()
  await button('确认导入').waitFor()
  await shot('import-review')
  await closeDialog(main)
  assert.equal((await snapshot()).rules.length, 0, '取消导入不应写入规则')

  await resize(820, 560)
  await button('展开侧栏').waitFor()
  await checkFit(main.locator('.view--rule-list'))
  await checkFit(main.locator('.view--title-bar'))
  await shot('rules-small')
  await resize(1366, 768)
  await button('收起侧栏').waitFor()
  console.log('规则页空状态、新建与导入校验、提示气泡和窄窗口布局通过。')
}

const checkSettings = async ({ main, shot, button, resize, snapshot }) => {
  const dialog = main.getByRole('dialog')
  const toggle = main.getByRole('switch', { name: '允许 HTTPS' })
  await button('HTTPS 范围').click()
  const site = main.getByLabel('HTTPS 站点', { exact: true })
  await site.fill('http://other.test:5173')
  await main.getByRole('alert').filter({ hasText: 'localhost' }).waitFor()
  await site.fill('localhost:5173')
  await button('开启 HTTPS').click()
  await button('安装并继续').waitFor()
  await shot('https-install')
  await closeDialog(main)
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', '取消安装后 HTTPS 应保持关闭')
  await button('HTTPS 范围').click()
  assert.equal(await site.inputValue(), '', '取消后不应留下草稿')
  await closeDialog(main)

  await button('代理设置').click()
  const port = main.getByLabel('代理端口')
  await port.fill('99999')
  await dialog.getByRole('alert').filter({ hasText: '1024' }).waitFor()
  assert(await button('保存端口').isDisabled())
  await port.fill(String((await snapshot()).proxy.port))
  await button('完成').waitFor()
  await resize(820, 560)
  await checkFit(main.locator('.view--proxy-settings'))
  const tip = await checkBubble(main, button('手动设置说明'))
  await shot('settings-small')
  await main.mouse.move(20, 30)
  await tip.waitFor({ state: 'hidden' })
  await resize(1366, 768)
  await button('完成').click()
  await dialog.waitFor({ state: 'detached' })

  await button('使用说明').click()
  await dialog.waitFor()
  await main.getByText('快捷键', { exact: true }).click()
  await dialog.getByText(/F12/).waitFor()
  assert.equal(await main.locator('details[open]:visible').count(), 1)
  await shot('guide')
  await closeDialog(main)

  const isDark = () =>
    main.evaluate(() => document.documentElement.dataset.theme ?? document.documentElement.className)
  const before = await isDark()
  await main.keyboard.press('Control+Shift+L')
  assert.notEqual(await isDark(), before)
  await shot('dark')
  await main.keyboard.press('Control+Shift+L')
  for (const [key, name] of [
    ['2', '网络请求'],
    ['3', '控制台'],
    ['5', '手机调试'],
    ['1', '代理规则']
  ]) {
    await main.keyboard.press('Control+' + key)
    await main.locator('.tab-nav [aria-pressed="true"][aria-label="' + name + '"]').waitFor()
  }
  console.log('HTTPS 范围、代理设置、使用说明、主题和页面快捷键通过。')
}

export { checkRules, checkSettings, checkFit }
