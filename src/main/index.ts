import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions
} from 'electron'
import dgram from 'node:dgram'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { LOCAL_HOST_ID, type ConnectRequest, type HostInput, type LoginRequest, type MenuAction, type OpenedFile, type PromptAnswer } from '../shared/types'
import * as local from './local'
import { readTextFile } from './open-file'
import * as serial from './serial'
import { attach } from './session-io'
import * as ssh from './ssh'
import * as store from './store'
import * as tftp from './tftp'
import * as update from './update'

// Lets tests (or a second profile) use a separate data directory.
if (process.env.TERMFLOW_DATA_DIR) app.setPath('userData', process.env.TERMFLOW_DATA_DIR)

// A packaged app refuses remote debugging: it would let any local program drive the
// page and its API (saved logins). Only test packages (npm run dist:test) allow it.
function isTestPackage(): boolean {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).termflowTestBuild === true
  } catch {
    return false
  }
}
if (
  app.isPackaged &&
  (app.commandLine.hasSwitch('remote-debugging-port') || app.commandLine.hasSwitch('remote-debugging-pipe')) &&
  !isTestPackage()
) {
  console.error('Remote debugging is disabled in Termflow.')
  app.exit(1)
}

// ---- web content lockdown ----
// The preload gives the page access to saved hosts and sessions, so only our own
// page may ever load in a window, and only it may talk to the main process.

// The dev server URL is honoured only in development: a packaged app always loads its own files.
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const APP_URL = DEV_URL || pathToFileURL(path.join(__dirname, '../renderer/index.html')).href

/** Same document as the app page (query and #hash ignored). */
function isAppUrl(url: string): boolean {
  try {
    const a = new URL(url)
    const b = new URL(APP_URL)
    return a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname
  } catch {
    return false
  }
}

/** Open http(s) links in the browser; nothing else (file:, smb:, custom app schemes...). */
function openExternalSafely(url: string): void {
  try {
    if (['https:', 'http:'].includes(new URL(url).protocol)) void shell.openExternal(url)
  } catch {
    // not a URL
  }
}

app.on('web-contents-created', (_e, contents) => {
  // Links, dropped files, redirects: never replace the app page.
  const stay = (e: Electron.Event, url: string): void => {
    if (!isAppUrl(url)) e.preventDefault()
  }
  contents.on('will-navigate', stay)
  contents.on('will-redirect', stay)
  contents.on('will-attach-webview', (e) => e.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
})

/** Only the app page's top frame may call into the main process. */
function trusted(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = e.senderFrame
  return !!frame && frame.parent === null && isAppUrl(frame.url)
}

function handle<A extends unknown[]>(channel: string, fn: (...args: A) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error('Request refused')
    return fn(...(args as A))
  })
}

function on<A extends unknown[]>(channel: string, fn: (...args: A) => void): void {
  ipcMain.on(channel, (e, ...args) => {
    if (trusted(e)) fn(...(args as A))
  })
}

/**
 * Closing the window (⌘Q or the close button) ends every session: ask first when any is open.
 * Tests turn this off with TERMFLOW_NO_QUIT_CONFIRM so closing the app never waits on a dialog.
 */
function confirmCloseWithSessions(win: BrowserWindow): void {
  let confirmed = false
  let asking = false
  win.on('close', (e) => {
    if (confirmed || process.env.TERMFLOW_NO_QUIT_CONFIRM === '1') return
    const open = [...ssh.active(), ...serial.active(), ...local.active(), ...tftp.active()]
    if (!open.length) return
    e.preventDefault()
    if (asking) return
    asking = true
    const n = open.length
    dialog
      .showMessageBox(win, {
        type: 'warning',
        message: n === 1 ? 'Quit Termflow? 1 session is still open.' : `Quit Termflow? ${n} sessions are still open.`,
        detail: `${open.join('\n')}\n\nQuitting disconnects ${n === 1 ? 'it' : 'all of them'}.`,
        buttons: ['Quit', 'Cancel'],
        defaultId: 0,
        cancelId: 1
      })
      .then(({ response }) => {
        asking = false
        if (response !== 0 || win.isDestroyed()) return
        confirmed = true
        win.close()
      })
  })
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    title: 'Termflow',
    backgroundColor: '#14161a',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Inspecting the page would expose the same API; development builds only.
      devTools: !app.isPackaged
    }
  })
  attach(win.webContents)
  // Start watching for console cables once the page can receive the first scan.
  win.webContents.on('did-finish-load', () => serial.startWatching())
  // One quiet check after launch; a newer release only marks the version chip.
  if (app.isPackaged && !process.env.TERMFLOW_NO_UPDATE_CHECK) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        const check = await update.checkForUpdate()
        if (check.state === 'available' && !win.isDestroyed()) win.webContents.send('update:available', check)
      }, 5000)
    )
  }

  confirmCloseWithSessions(win)
  win.loadURL(APP_URL)
}

handle('hosts:list', () => store.listHostViews())
handle('hosts:save', (input: HostInput) => store.saveHost(input))
handle('hosts:delete', (id: string) => store.deleteHost(id))
handle('groups:list', () => store.listGroups())
handle('groups:create', (name: string, parent?: string) => store.createGroup(name, parent))
handle('groups:rename', (path: string, newName: string) => store.renameGroup(path, newName))
handle('groups:delete', (name: string) => store.deleteGroup(name))
handle('app:dataDir', () => store.dataDir())
handle('app:version', () => app.getVersion())
handle('local:busy', (ids: string[]) => local.busy(ids))
handle('app:openTerminalAtLaunch', () => process.env.TERMFLOW_NO_LAUNCH_TERMINAL !== '1')
handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  arch: process.arch,
  repoUrl: update.REPO_URL
}))
handle('app:openRepo', () => update.openRepoPage())
handle('update:check', () => update.checkForUpdate())
handle('update:openRelease', () => update.openReleasePage())
handle('app:openDataDir', () => shell.openPath(store.dataDir()))
handle('app:openLogsDir', () => {
  // The folder only exists after the first logged session.
  store.ensurePrivateDir(store.logsDir())
  return shell.openPath(store.logsDir())
})
handle('app:revealLog', (file: string) => {
  // Only reveal files inside our logs folders.
  const dir = path.dirname(path.resolve(file))
  if (store.LOG_KINDS.some((k) => dir === path.resolve(store.logsDirFor(k)))) shell.showItemInFolder(file)
})
handle('app:pickKeyFile', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Choose private key',
    defaultPath: path.join(os.homedir(), '.ssh'),
    properties: ['openFile', 'showHiddenFiles']
  })
  if (res.canceled || !res.filePaths[0]) return null
  const picked = res.filePaths[0]
  return picked.startsWith(os.homedir() + path.sep) ? '~' + picked.slice(os.homedir().length) : picked
})

// Sessions are SSH, serial or a local shell; serial ones are quick port sessions or saved serial hosts.
const isSerialRequest = (req: ConnectRequest): boolean =>
  !!req.serial || store.getHost(req.hostId)?.kind === 'serial'

handle('ssh:login', (req: LoginRequest) => ssh.login(req))
handle('ssh:connect', (req: ConnectRequest) =>
  req.hostId === LOCAL_HOST_ID ? local.connect(req) : isSerialRequest(req) ? serial.connect(req) : ssh.connect(req)
)
on('ssh:write', (id: string, data: string) =>
  local.has(id) ? local.write(id, data) : serial.has(id) ? serial.write(id, data) : ssh.write(id, data)
)
on('ssh:resize', (id: string, rows: number, cols: number) => (local.has(id) ? local.resize(id, rows, cols) : ssh.resize(id, rows, cols)))
on('ssh:close', (id: string) => {
  ssh.close(id)
  serial.close(id)
  local.close(id)
})
handle('serial:list', () => serial.listPorts())
on('serial:break', (id: string) => void serial.sendBreak(id))
// The renderer keeps the setting; the menu tick follows it.
on('menu:keywords', (enabled: boolean) => {
  const item = Menu.getApplicationMenu()?.getMenuItemById('highlightKeywords')
  if (item) item.checked = !!enabled
})
on('ssh:answer', (requestId: string, answer: PromptAnswer) => ssh.answerPrompt(requestId, answer))

// TFTP: the folder is only ever picked here, in a dialog of the main process.
handle('app:copyText', (text: string) => clipboard.writeText(String(text).slice(0, 4096)))
handle('snippets:list', () => store.listSnippets())
handle('snippets:save', (s: { id?: string; name: string; text: string }) => store.saveSnippet(s))
handle('snippets:delete', (id: string) => store.deleteSnippet(id))
handle('app:saveText', async (defaultName: string, text: string) => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const name = String(defaultName).replace(/[/\\:]+/g, '_').slice(0, 120) || 'terminal.txt'
  const opts = { title: 'Save terminal output', defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'Text', extensions: ['txt'] }] }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return null
  fs.writeFileSync(res.filePath, String(text), { mode: 0o600 })
  return res.filePath
})
// Like the TFTP folder, files are only ever picked here: the page can't name a path to read.
handle('file:open', async () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  // No type filter: configs come with any extension, or none.
  // Its own last folder: macOS shares one between all of the app's dialogs.
  const opts: Electron.OpenDialogOptions = {
    title: 'Open text file',
    defaultPath: store.openFileDir(),
    properties: ['openFile', 'multiSelections', 'showHiddenFiles']
  }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || !res.filePaths[0]) return []
  store.setOpenFileDir(path.dirname(res.filePaths[0]))
  const opened: OpenedFile[] = []
  const failed: string[] = []
  for (const file of res.filePaths) {
    try {
      opened.push(await readTextFile(file))
    } catch (err) {
      failed.push(`${path.basename(file)}: ${(err as Error).message}`)
    }
  }
  if (failed.length) {
    const box: Electron.MessageBoxOptions = {
      type: 'warning',
      message: failed.length === 1 ? 'This file can’t be opened.' : `${failed.length} files can’t be opened.`,
      detail: failed.join('\n')
    }
    // Not awaited: files that did open show right away.
    void (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
  }
  return opened
})
handle('tftp:state', () => tftp.state())
handle('tftp:start', () => tftp.start())
handle('tftp:stop', () => tftp.stop())
handle('tftp:disableBuiltin', () => tftp.disableBuiltin())
handle('tftp:openRoot', () => {
  fs.mkdirSync(store.tftpRoot(), { recursive: true })
  return shell.openPath(store.tftpRoot())
})
handle('tftp:chooseRoot', async () => {
  const res = await dialog.showOpenDialog({
    title: 'Choose TFTP folder',
    defaultPath: store.tftpRoot(),
    buttonLabel: 'Use Folder',
    properties: ['openDirectory', 'createDirectory']
  })
  return res.canceled || !res.filePaths[0] ? tftp.state() : tftp.setRoot(res.filePaths[0])
})

function buildMenu(): void {
  const toRenderer = (action: MenuAction, arg?: number | string) => () =>
    (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0])?.webContents.send('menu', action, arg)
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { label: 'About Termflow', click: toRenderer('about') },
        { label: 'Check for Updates…', click: toRenderer('checkUpdate') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Shell',
      submenu: [
        { label: 'Home', accelerator: 'CmdOrCtrl+0', click: toRenderer('home') },
        { label: 'Back', accelerator: 'CmdOrCtrl+[', click: toRenderer('back') },
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+\\', click: toRenderer('toggleSidebar') },
        { label: 'New Host…', accelerator: 'CmdOrCtrl+N', click: toRenderer('newHost') },
        { label: 'Open File…', accelerator: 'CmdOrCtrl+O', click: toRenderer('openFile') },
        { label: 'Search Hosts', accelerator: 'CmdOrCtrl+K', click: toRenderer('search') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: toRenderer('closeTab') },
        { label: 'Send Break', accelerator: 'CmdOrCtrl+B', click: toRenderer('sendBreak') },
        { label: 'TFTP Server…', click: toRenderer('tftp') },
        { type: 'separator' },
        { label: 'Split With…', accelerator: 'CmdOrCtrl+T', click: toRenderer('splitWith') },
        { label: 'Split Right', accelerator: 'CmdOrCtrl+D', click: toRenderer('splitRight') },
        { label: 'Split Down', accelerator: 'CmdOrCtrl+Shift+D', click: toRenderer('splitDown') },
        { label: 'Select Pane Left', accelerator: 'CmdOrCtrl+Alt+Left', click: toRenderer('focusPane', 'left') },
        { label: 'Select Pane Right', accelerator: 'CmdOrCtrl+Alt+Right', click: toRenderer('focusPane', 'right') },
        { label: 'Select Pane Above', accelerator: 'CmdOrCtrl+Alt+Up', click: toRenderer('focusPane', 'up') },
        { label: 'Select Pane Below', accelerator: 'CmdOrCtrl+Alt+Down', click: toRenderer('focusPane', 'down') },
        { label: 'Zoom Pane', accelerator: 'CmdOrCtrl+Shift+Enter', click: toRenderer('zoomPane') },
        { label: 'Even Out Panes', click: toRenderer('evenOut') },
        { label: 'Broadcast Input', accelerator: 'CmdOrCtrl+Shift+I', click: toRenderer('broadcast') },
        { type: 'separator' },
        { label: 'Snippets…', accelerator: 'CmdOrCtrl+J', click: toRenderer('snippets') },
        { label: 'Save Output…', accelerator: 'CmdOrCtrl+S', click: toRenderer('saveOutput') },
        { type: 'separator' },
        ...Array.from({ length: 9 }, (_, i) => ({
          label: `Tab ${i + 1}`,
          accelerator: `CmdOrCtrl+${i + 1}`,
          click: toRenderer('selectTab', i)
        }))
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: toRenderer('find') },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: toRenderer('findNext') },
        { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: toRenderer('findPrevious') }
      ]
    },
    // Not the stock View menu: its ⌘+/⌘−/⌘0 zoom the whole page, and ⌘0 is Home.
    {
      label: 'View',
      submenu: [
        { label: 'Bigger Text', accelerator: 'CmdOrCtrl+Plus', click: toRenderer('fontBigger') },
        // ⌘= without Shift on US keyboards.
        { label: 'Bigger Text ', accelerator: 'CmdOrCtrl+=', click: toRenderer('fontBigger'), visible: false },
        { label: 'Smaller Text', accelerator: 'CmdOrCtrl+-', click: toRenderer('fontSmaller') },
        { label: 'Bigger Text in All Panes', accelerator: 'CmdOrCtrl+Alt+Plus', click: toRenderer('fontBiggerAll') },
        { label: 'Bigger Text in All Panes ', accelerator: 'CmdOrCtrl+Alt+=', click: toRenderer('fontBiggerAll'), visible: false },
        { label: 'Smaller Text in All Panes', accelerator: 'CmdOrCtrl+Alt+-', click: toRenderer('fontSmallerAll') },
        { label: 'Default Text Size', click: toRenderer('fontReset') },
        { label: 'Terminal Font…', click: toRenderer('fontDialog') },
        {
          id: 'highlightKeywords',
          label: 'Highlight Keywords',
          type: 'checkbox',
          checked: true,
          // Colour down/up/err-disabled and the like in terminal output.
          click: (item) => toRenderer('highlightKeywords', item.checked ? 1 : 0)()
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// macOS has no API to ask for Local Network access: it asks the first time the app sends to
// the LAN. Without the grant, SSH to LAN hosts fails with EHOSTUNREACH. Send one empty mDNS
// query on start so the prompt comes up front; once the user has answered, this changes nothing. Dev and test builds skip it.
function requestLocalNetworkAccess(): void {
  if (process.platform !== 'darwin' || !app.isPackaged || isTestPackage()) return
  const sock = dgram.createSocket('udp4')
  const close = () => {
    try {
      sock.close()
    } catch {}
  }
  sock.on('error', close)
  sock.send(Buffer.alloc(12), 5353, '224.0.0.251', close)
}

app.whenReady().then(() => {
  // Folders made by older versions (or by hand) were world-readable: tighten on every start.
  store.ensurePrivateDir(store.dataDir())
  for (const dir of [store.logsDir(), ...store.LOG_KINDS.map(store.logsDirFor)]) if (fs.existsSync(dir)) store.ensurePrivateDir(dir)
  // The app needs no web permissions (camera, notifications, geolocation, ...).
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  buildMenu()
  createWindow()
  requestLocalNetworkAccess()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  ssh.closeAll()
  serial.closeAll()
  local.closeAll()
  tftp.stop()
  app.quit()
})
