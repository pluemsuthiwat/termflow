import { expect, test } from '@playwright/test'
import os from 'node:os'
import { activeTerm, confirmClose, expectReady, launchApp, menu, newDataDir, typeLine, type Launched } from './helpers'

// A plain shell so the test doesn't depend on the user's zsh setup.
const SHELL = { TERMFLOW_LOCAL_SHELL: '/bin/sh' }
let ui: Launched | undefined

test.afterEach(async () => {
  await ui?.app.close().catch(() => {})
  ui = undefined
})

test.describe('local terminal', () => {
  test('a terminal opens by itself at launch; the dashboard is still one click away', async () => {
    ui = await launchApp(newDataDir(), { ...SHELL, TERMFLOW_NO_LAUNCH_TERMINAL: undefined })
    const { win } = ui
    await expectReady(win)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(1)
    await expect(win.locator('.tab.active .tab-title')).toHaveText('Terminal')
    await typeLine(win, 'echo launched-$((1+1))')
    await expect(activeTerm(win)).toContainText('launched-2')

    await win.getByRole('button', { name: /Dashboard/ }).click()
    await expect(win.locator('.dashboard')).toBeVisible()
  })

  test('+ opens a shell in the home folder with a sized, colour terminal', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await expect(win.locator('.tab.active .tab-title')).toHaveText('Terminal')

    await typeLine(win, 'echo "sum=$((40+2)) term=$TERM"; pwd; echo "size=$(stty size)."')
    await expect(activeTerm(win)).toContainText('sum=42 term=xterm-256color')
    await expect(activeTerm(win)).toContainText(os.homedir())
    // The pty got the pane's real size, not 0x0.
    await expect(activeTerm(win)).toContainText(/size=[1-9]\d* [1-9]\d*\./)
    // UTF-8 line editing: backspace removes a whole character (e.g. Thai), not one byte.
    await typeLine(win, 'echo "flag=$(stty -a | grep -o -- "-*iutf8")."')
    await expect(activeTerm(win)).toContainText('flag=iutf8.')

    // A second one is numbered like a second session to a host.
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expect(win.locator('.tab.active .tab-title')).toHaveText('Terminal (2)')
  })

  test('exit ends the shell; Enter starts a new one', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'exit 3')
    await expect(activeTerm(win)).toContainText('Shell ended: Shell exited with code 3')
    await expect(win.locator('.tab.active .dot.closed')).toBeVisible()

    await win.keyboard.press('Enter')
    await expectReady(win)
    await typeLine(win, 'echo again-$((1+1))')
    await expect(activeTerm(win)).toContainText('again-2')
  })

  test('Split Right on a local pane opens another local shell beside it', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await menu(app, 'Split Right')
    await expect(win.locator('.pane:not([hidden])')).toHaveCount(2)
    await expect(win.locator('.tab-count')).toHaveText('2')
    await typeLine(win, 'echo right-$((2*3))')
    await expect(activeTerm(win)).toContainText('right-6')
  })

  test('status words are coloured; View › Highlight Keywords turns it off and is remembered', async () => {
    const dataDir = newDataDir()
    ui = await launchApp(dataDir, SHELL)
    const { win, app } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    // Octal escapes, so the typed command itself has no keywords in it.
    const word = (w: string) => activeTerm(win).locator('span', { hasText: new RegExp(`^${w}$`) }).last()
    const colorOf = (w: string) => word(w).evaluate((el) => getComputedStyle(el).color)
    await typeLine(win, "printf 'one \\144own two \\165p\\n'")
    await expect(word('down')).toBeVisible()
    expect(await colorOf('down')).toBe('rgb(255, 92, 87)')
    expect(await colorOf('up')).toBe('rgb(0, 255, 102)')

    await menu(app, 'Highlight Keywords')
    // The menu click reaches the page over IPC: wait until it has taken effect.
    await expect.poll(() => win.evaluate(() => localStorage.getItem('terminal.keywords'))).toBe('off')
    await win.waitForTimeout(100)
    await typeLine(win, "printf 'three \\144own\\n'")
    await expect(activeTerm(win)).toContainText('three down')
    // Plain terminal text again.
    expect(await colorOf('three down')).toBe('rgb(60, 207, 110)')
    const checked = () =>
      app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('highlightKeywords')!.checked)
    expect(await checked()).toBe(false)

    await app.close()
    ui = await launchApp(dataDir, SHELL)
    await expect.poll(() => ui!.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('highlightKeywords')!.checked)).toBe(false)
  })

  test('the split picker opens a local shell beside a local pane, on the chosen side', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await win.getByRole('button', { name: 'Split', exact: true }).click()
    const picker = win.getByRole('dialog', { name: 'Split with' })
    // No greyed-out "Same device" for a local pane: Terminal is the first row.
    await expect(picker.getByRole('option', { name: /Same device/ })).toHaveCount(0)
    await expect(picker.getByRole('option').first()).toContainText('Terminal')
    await picker.getByRole('button', { name: 'Down' }).click()
    await win.keyboard.type('term')
    await win.keyboard.press('Enter')
    await expect(win.locator('.pane:not([hidden])')).toHaveCount(2)
    await expect(win.locator('.tab-count')).toHaveText('2')
    const [top, bottom] = await Promise.all(
      ['Terminal', 'Terminal (2)'].map((t) =>
        win.locator('.pane', { has: win.locator('.pane-title', { hasText: new RegExp(`^${t.replace(/[()]/g, '\\$&')}$`) }) }).boundingBox()
      )
    )
    expect(top!.y).toBeLessThan(bottom!.y)
    await expectReady(win)
    await typeLine(win, 'echo below-$((3*3))')
    await expect(activeTerm(win)).toContainText('below-9')
  })
})

test.describe('closing local shells', () => {
  test.skip(process.platform !== 'darwin', 'macOS only')

  test('closing a shell running a program asks first: tab ✕, pane ✕ and ⌘W; Cancel keeps it', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    const modal = win.locator('.modal')
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'sleep 600')

    await win.locator('.tab.active .tab-close').click()
    await expect(modal.locator('h2')).toHaveText('Close Terminal?')
    await expect(modal).toContainText('still connected. Closing ends it.')
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal).toHaveCount(0)
    await expect(win.locator('.tab.active .dot.ready')).toBeVisible()
    // Esc cancels too.
    await menu(app, 'Close Tab')
    await expect(modal).toBeVisible()
    await win.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(1)

    // Two panes in one tab: the tab's ✕ lists both.
    await menu(app, 'Split Right')
    await expect(win.locator('.pane.focused .pane-header .dot.ready')).toBeVisible()
    await typeLine(win, 'sleep 600')
    await win.locator('.tab.active .tab-close').click()
    await expect(modal.locator('h2')).toHaveText('Close 2 sessions?')
    await expect(modal.locator('.close-list li')).toHaveCount(2)
    await modal.getByRole('button', { name: 'Cancel' }).click()

    // A pane's own ✕ asks about that pane only.
    await win.locator('.pane.focused').getByRole('button', { name: 'Close pane' }).click()
    await expect(modal.locator('h2')).toHaveText('Close Terminal (2)?')
    await confirmClose(win)
    await expect(win.locator('.pane-header')).toHaveCount(0)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(1)
  })

  test('a shell sitting at its prompt closes without asking; a busy one beside it is the only one asked about', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    const modal = win.locator('.modal')
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await menu(app, 'Close Tab')
    await expect(modal).toHaveCount(0)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(0)

    // Idle + busy in one tab: the question names the busy one only.
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await menu(app, 'Split Right')
    await expect(win.locator('.pane.focused .pane-header .dot.ready')).toBeVisible()
    await typeLine(win, 'sleep 600')
    await win.locator('.tab.active .tab-close').click()
    await expect(modal.locator('h2')).toHaveText('Close Terminal (2)?')
    await confirmClose(win)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(0)

    // Back at the prompt after a program ends: no question again.
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'sleep 600')
    // Let sleep start, so Ctrl+C stops it rather than the line being typed.
    await win.waitForTimeout(500)
    await win.keyboard.press('Control+C')
    await win.waitForTimeout(300)
    await typeLine(win, 'echo back-$((1+1))')
    await expect(activeTerm(win)).toContainText('back-2')
    await win.locator('.tab.active .tab-close').click()
    await expect(modal).toHaveCount(0)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(0)
  })

  test('a shell that has ended closes without asking', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'exit')
    await expect(win.locator('.tab.active .dot.closed')).toBeVisible()
    await win.locator('.tab.active .tab-close').click()
    await expect(win.locator('.modal')).toHaveCount(0)
    await expect(win.locator('.tab:not(.home)')).toHaveCount(0)
  })
})
