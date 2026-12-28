import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

test.describe('save output and snippets', () => {
  /** The next save dialog answers with this file. */
  const saveTo = (app: Launched['app'], file: string) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog
    }, file)

  test('Save Output writes the whole scrollback, or only the selection', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'for i in 1 2 3; do echo row-$i; done')
    await expect(activeTerm(win)).toContainText('row-3')

    const all = path.join(os.tmpdir(), `termflow-all-${Date.now()}.txt`)
    await saveTo(app, all)
    await menu(app, 'Save Output…')
    await expect.poll(() => fs.existsSync(all)).toBe(true)
    const text = fs.readFileSync(all, 'utf8')
    expect(text).toMatch(/row-1\nrow-2\nrow-3\n/)
    expect(text).not.toContain('\x1b')

    // Double-click selects one word: only that is saved.
    const sel = path.join(os.tmpdir(), `termflow-sel-${Date.now()}.txt`)
    await saveTo(app, sel)
    // xterm's screen layer takes the pointer: click where the word is, as a person would.
    const word = (await activeTerm(win).getByText('row-2', { exact: true }).last().boundingBox())!
    await win.mouse.dblclick(word.x + 8, word.y + word.height / 2)
    await menu(app, 'Save Output…')
    await expect.poll(() => fs.existsSync(sel) && fs.readFileSync(sel, 'utf8')).toBe('row-2')
    fs.rmSync(all, { force: true })
    fs.rmSync(sel, { force: true })
  })

  test('snippets: add, send line by line, search, edit, delete; kept between launches', async () => {
    const dataDir = newDataDir()
    ui = await launchApp(dataDir, SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    const picker = win.getByRole('dialog', { name: 'Snippets' })

    await win.getByRole('button', { name: 'Snippets' }).click()
    await expect(picker).toContainText('No snippets yet')
    // Esc steps back from the form to the list, then closes.
    await picker.getByRole('button', { name: 'New snippet' }).click()
    await expect(picker.getByLabel('Snippet commands')).toBeVisible()
    await win.keyboard.press('Escape')
    await expect(picker.getByLabel('Snippet commands')).toHaveCount(0)
    await expect(picker).toContainText('No snippets yet')
    await picker.getByRole('button', { name: 'New snippet' }).click()
    await picker.getByLabel('Snippet name').fill('Two echoes')
    await picker.getByLabel('Snippet commands').fill('echo snip-$((2+3))\necho snip-$((4*4))')
    await picker.getByRole('button', { name: 'Save' }).click()
    await expect(picker.getByRole('option')).toHaveCount(1)
    await expect(picker.getByRole('option')).toContainText('echo snip-$((2+3)) (+1 more)')

    await picker.getByRole('option', { name: /Two echoes/ }).click()
    await expect(picker).toHaveCount(0)
    await expect(activeTerm(win)).toContainText('snip-5')
    await expect(activeTerm(win)).toContainText('snip-16')

    // ⌘J opens it again; search, then Enter sends the highlighted one.
    await menu(ui.app, 'Snippets…')
    await picker.getByRole('button', { name: 'New snippet' }).click()
    await picker.getByLabel('Snippet commands').fill('echo other-$((3*3))')
    await picker.getByRole('button', { name: 'Save' }).click()
    await expect(picker.getByRole('option')).toHaveCount(2)
    // No name given: the first line is its name.
    await expect(picker.getByRole('option', { name: /^echo other/ })).toHaveCount(1)
    // Nothing is highlighted until the pointer or an arrow key picks a row.
    await expect(picker.locator('.picker-item.active')).toHaveCount(0)
    await picker.getByRole('option', { name: /Two echoes/ }).hover()
    await expect(picker.locator('.picker-item.active')).toHaveText(/Two echoes/)
    await picker.getByLabel('Search snippets').focus()
    await win.keyboard.type('other')
    await expect(picker.locator('.picker-item.active')).toHaveCount(0)
    await expect(picker.getByRole('option')).toHaveCount(1)
    await win.keyboard.press('Enter')
    await expect(activeTerm(win)).toContainText('other-9')

    await menu(ui.app, 'Snippets…')
    await picker.getByRole('option', { name: /Two echoes/ }).hover()
    await picker.getByRole('button', { name: 'Edit Two echoes' }).click()
    await picker.getByLabel('Snippet name').fill('Renamed')
    await picker.getByRole('button', { name: 'Save' }).click()
    await expect(picker.getByRole('option', { name: /Renamed/ })).toHaveCount(1)
    await picker.getByRole('option', { name: /Renamed/ }).hover()
    // Cancel (or Esc) keeps it.
    await picker.getByRole('button', { name: 'Delete Renamed' }).click()
    await picker.getByRole('button', { name: 'Cancel' }).click()
    await expect(picker.getByRole('option')).toHaveCount(2)
    await picker.getByRole('button', { name: 'Delete Renamed' }).click()
    await win.keyboard.press('Escape')
    await expect(picker).toBeVisible()
    await expect(picker.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
    await picker.getByRole('option', { name: /Renamed/ }).hover()
    await picker.getByRole('button', { name: 'Delete Renamed' }).click()
    await picker.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(picker.getByRole('option')).toHaveCount(1)
    await win.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)

    await ui.app.close()
    ui = await launchApp(dataDir, SHELL)
    await ui.win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(ui.win)
    await ui.win.getByRole('button', { name: 'Snippets' }).click()
    await expect(ui.win.getByRole('dialog', { name: 'Snippets' }).getByRole('option')).toHaveText([/echo other/])
  })
})

test.describe('text size per pane', () => {
  test('⌘+ / ⌘− zoom the focused pane only; ⌥⌘+ / ⌥⌘− and Default Text Size act on every pane', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await menu(app, 'Split Right')
    await expect(win.locator('.pane:not([hidden])')).toHaveCount(2)
    await expect(win.locator('.pane .dot.ready')).toHaveCount(2)
    const sizes = () =>
      win.locator('.pane:not([hidden]) .xterm-rows').evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize))
    const hud = win.getByRole('status', { name: 'Text size' })
    await expect.poll(sizes).toEqual(['13px', '13px'])

    // The focused pane (the new one, on the right) grows alone.
    await menu(app, 'Bigger Text')
    await expect.poll(sizes).toEqual(['13px', '14.3px'])
    await expect(hud).toHaveText('110%')
    await menu(app, 'Bigger Text')
    await expect.poll(sizes).toEqual(['13px', '15.6px'])

    // All panes: one step from the shared size; the pane's own zoom is dropped.
    await menu(app, 'Bigger Text in All Panes')
    await expect.poll(sizes).toEqual(['14.3px', '14.3px'])
    await expect(hud).toHaveText('All panes110%')
    await menu(app, 'Smaller Text in All Panes')
    await expect.poll(sizes).toEqual(['13px', '13px'])

    await menu(app, 'Smaller Text')
    await expect.poll(sizes).toEqual(['13px', '11.7px'])
    await expect(hud).toHaveText('90%')
    await menu(app, 'Default Text Size')
    await expect.poll(sizes).toEqual(['13px', '13px'])
    await expect(hud).toHaveText('All panes100%')
  })
})

test.describe('address menu', () => {
  /** Right-click the last place `text` is shown on its own in the focused pane. */
  async function rightClick(win: Launched['win'], text: string): Promise<void> {
    const box = (await activeTerm(win).getByText(text, { exact: true }).last().boundingBox())!
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await win.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
  }

  test('right-click an address: copy it, ping it beside, or start a new host for it', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'echo 127.0.0.1')
    await expect(activeTerm(win).getByText('127.0.0.1', { exact: true }).last()).toBeVisible()

    await rightClick(win, '127.0.0.1')
    await expect(win.getByRole('menuitem')).toHaveText(['Copy 127.0.0.1', 'Ping 127.0.0.1 in a split', 'New host for 127.0.0.1…'])
    await win.getByRole('menuitem', { name: 'Copy 127.0.0.1' }).click()
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('127.0.0.1')

    // Ping opens a terminal beside this one, already running it.
    await rightClick(win, '127.0.0.1')
    await win.getByRole('menuitem', { name: 'Ping 127.0.0.1 in a split' }).click()
    await expect(win.locator('.pane:not([hidden])')).toHaveCount(2)
    await expect(win.locator('.pane.focused .pane-title')).toHaveText('ping 127.0.0.1')
    await expect(activeTerm(win)).toContainText('bytes from 127.0.0.1', { timeout: 15_000 })

    // No saved host at that address: the new-host form, address filled in.
    await win.locator('.pane', { has: win.locator('.pane-title', { hasText: /^Terminal$/ }) }).locator('.term-pane').click()
    await rightClick(win, '127.0.0.1')
    await win.getByRole('menuitem', { name: 'New host for 127.0.0.1…' }).click()
    await expect(win.locator('.modal label', { hasText: 'Host / IP' }).locator('input')).toHaveValue('127.0.0.1')
  })

  test('text that is not an address keeps the normal right-click', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win } = ui
    await win.getByRole('button', { name: 'New terminal' }).click()
    await expectReady(win)
    await typeLine(win, 'echo plainword')
    await expect(activeTerm(win).getByText('plainword', { exact: true }).last()).toBeVisible()
    await rightClick(win, 'plainword')
    await expect(win.getByRole('menuitem')).toHaveCount(0)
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

test.describe('open text files', () => {
  /** The next open dialog answers with these files. */
  const pick = (app: Launched['app'], files: string[]) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as typeof dialog.showOpenDialog
    }, files)
  const write = (name: string, data: string | Buffer): string => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'termflow-open-')), name)
    fs.writeFileSync(file, data)
    return file
  }

  test('the dialog starts in the folder last opened from, also after a restart', async () => {
    const dataDir = newDataDir()
    ui = await launchApp(dataDir, SHELL)
    const file = write('sw01.cfg', 'hostname SW01')
    /** Opens the dialog, answers it, and returns the folder it started in. */
    const open = async (answer: { canceled: boolean; filePaths: string[] }): Promise<string | undefined> => {
      const { app, win } = ui!
      await app.evaluate(({ dialog }, a) => {
        const g = globalThis as unknown as { startedIn?: string }
        g.startedIn = undefined
        dialog.showOpenDialog = (async (...args: unknown[]) => {
          g.startedIn = (args[args.length - 1] as { defaultPath?: string }).defaultPath
          return a
        }) as typeof dialog.showOpenDialog
      }, answer)
      const startedIn = () => app.evaluate(() => (globalThis as unknown as { startedIn?: string }).startedIn)
      await win.evaluate(() => (window as unknown as { shell: { openFiles(): Promise<unknown> } }).shell.openFiles())
      return startedIn()
    }
    const cancel = { canceled: true, filePaths: [] }
    const documents = await ui.app.evaluate(({ app }) => app.getPath('documents'))

    expect(await open(cancel)).toBe(documents)
    expect(await open({ canceled: false, filePaths: [file] })).toBe(documents)
    // Cancelling keeps the folder.
    expect(await open(cancel)).toBe(path.dirname(file))

    await ui.app.close()
    ui = await launchApp(dataDir, SHELL)
    expect(await open(cancel)).toBe(path.dirname(file))

    // A folder that is gone falls back to Documents.
    fs.rmSync(path.dirname(file), { recursive: true })
    expect(await open(cancel)).toBe(documents)
  })

  test('a config opens at its top in terminal green, read-only, and closes without asking', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    const lines = Array.from({ length: 25_000 }, (_, i) => `line ${i + 1}`)
    await pick(app, [write('sw01.cfg', ['hostname SW01', 'ip address 10.1.1.1', ...lines, 'the end'].join('\r\n'))])
    await win.locator('.dash-top').getByRole('button', { name: 'Open file' }).click()
    await expect(win.locator('.tab.active .tab-title')).toHaveText('sw01.cfg')
    // The first line is still there: long files are not cut to the usual scrollback.
    await expect(activeTerm(win)).toContainText('hostname SW01')
    const color = (text: string) => activeTerm(win).locator('span', { hasText: text }).last().evaluate((el) => getComputedStyle(el).color)
    expect(await color('hostname SW01')).toBe('rgb(60, 207, 110)')
    expect(await color('10.1.1.1')).toBe('rgb(226, 71, 159)')

    await win.keyboard.type('zzz')
    await win.keyboard.press('End')
    await expect(activeTerm(win)).toContainText('the end')
    await expect(activeTerm(win)).not.toContainText('zzz')
    await win.keyboard.press('Home')
    await expect(activeTerm(win)).toContainText('hostname SW01')

    await menu(app, 'Close Tab')
    await expect(win.locator('.tab:not(.home)')).toHaveCount(0)
    await expect(win.locator('.modal')).toHaveCount(0)
  })

  test('Thai (UTF-8, Windows-874, UTF-16) and control codes read as plain text', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    const files = [
      // Long, and opened behind the others: it must still show its top.
      write('utf8.txt', 'ไทย one\n' + 'more\n'.repeat(500)),
      write('win874.txt', Buffer.from([0xe4, 0xb7, 0xc2, 0x20, 0x74, 0x77, 0x6f])),
      write('utf16.txt', Buffer.from('\ufeffไทย three', 'utf16le')),
      write('codes.log', 'before\x1b[2J\x1b[?1049h\x1b[31m after')
    ]
    await pick(app, files)
    await menu(app, 'Open File…')
    await expect(win.locator('.tab:not(.home)')).toHaveCount(4)
    for (const [i, text] of ['ไทย one', 'ไทย two', 'ไทย three', 'before after'].entries()) {
      await win.locator('.tab:not(.home)').nth(i).click()
      await expect(activeTerm(win)).toContainText(text)
    }
  })

  test('a binary file is refused with a message; the others still open', async () => {
    ui = await launchApp(newDataDir(), SHELL)
    const { win, app } = ui
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        ;(globalThis as { shown?: unknown }).shown = args[args.length - 1]
        return { response: 0, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    await pick(app, [write('fw.bin', Buffer.from([1, 0, 2, 0])), write('notes', 'plain notes')])
    await menu(app, 'Open File…')
    await expect(win.locator('.tab:not(.home) .tab-title')).toHaveText(['notes'])
    const detail = await app.evaluate(() => (globalThis as { shown?: { detail?: string } }).shown?.detail)
    expect(detail).toBe('fw.bin: It is not a text file.')
  })
})
