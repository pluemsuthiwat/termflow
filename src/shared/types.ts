export type AuthMethod = 'password' | 'key' | 'agent'
export type HostKind = 'ssh' | 'serial'

export interface SerialSettings {
  /** Callout device, e.g. /dev/cu.usbserial-A10K. */
  path: string
  baudRate: number
  dataBits: 5 | 6 | 7 | 8
  parity: 'none' | 'even' | 'odd'
  stopBits: 1 | 2
  flowControl: 'none' | 'rtscts' | 'xon'
  /** USB identity, used to find the cable again if macOS renames the path. */
  serialNumber?: string
  vendorId?: string
  productId?: string
}

export const DEFAULT_SERIAL: Omit<SerialSettings, 'path'> = {
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  flowControl: 'none'
}

/** One file a device read from (get) or wrote to (put) the TFTP server. */
export interface TftpTransfer {
  id: string
  /** Device IP. */
  peer: string
  /** Path inside the TFTP folder, as the device asked for it. */
  file: string
  direction: 'get' | 'put'
  bytes: number
  /** Total bytes when known (reads, or uploads that announce their size). */
  size?: number
  state: 'active' | 'done' | 'failed'
  error?: string
  started: number
  ended?: number
}

/** An IPv4 address of this Mac that devices can use. */
export interface TftpAddress {
  /** Device, e.g. "en0". */
  name: string
  address: string
  /** Subnet prefix length, e.g. 24. */
  prefix?: number
  /** "Wi-Fi", "USB 10/100/1000 LAN", "VPN", or the device name. */
  label: string
  kind: 'wifi' | 'wired' | 'vpn'
}

export interface TftpState {
  running: boolean
  port: number
  root: string
  /** The user's home folder, to show the root as "~/…". */
  home: string
  /** Why the server could not start. */
  error?: string
  /** macOS's own tftpd holds port 69; it can be turned off with an admin password. */
  builtinBlocking: boolean
  /** IPv4 addresses devices can reach this Mac on. */
  addresses: TftpAddress[]
  /** Newest first. */
  transfers: TftpTransfer[]
}

/** A serial port found on this Mac. */
export interface SerialPortInfo {
  path: string
  /** Short display name, e.g. "cu.usbserial-A10K". */
  name: string
  manufacturer?: string
  serialNumber?: string
  vendorId?: string
  productId?: string
}

export interface Host {
  id: string
  /** Missing on hosts saved before serial support: treat as 'ssh'. */
  kind?: HostKind
  /** Set when kind === 'serial'. SSH fields are then unused. */
  serial?: SerialSettings
  name: string
  host: string
  port: number
  username: string
  group: string
  auth: AuthMethod
  keyPath?: string
  /** Detected on connect: the device only agreed on old KEX/cipher/MAC/host-key algorithms. */
  legacy: boolean
  /** Write a plain-text session log to the logs directory. */
  logSession: boolean
  /** SSH: lines typed for the user after each login (and after a reconnect), one command per line. */
  loginCommands?: string
  /** ISO time of the last successful login. */
  lastConnectedAt?: string
}

/** Host as seen by the renderer: never contains secrets, only whether one is saved. */
export interface HostView extends Host {
  hasSecret: boolean
}

export interface HostInput extends Omit<Host, 'id'> {
  id?: string
  /** undefined = keep existing secret, '' = delete, otherwise replace. */
  secret?: string
}

/** A command (or several lines) the user saved to send with one click. */
export interface Snippet {
  id: string
  name: string
  /** One command per line. */
  text: string
}

/** hostId of a local shell session (the user's login shell on this Mac). */
export const LOCAL_HOST_ID = 'local'

export interface ConnectRequest {
  sessionId: string
  /** Saved host id, "port:<path>" for a quick serial session, or LOCAL_HOST_ID. */
  hostId: string
  /** Quick serial session without a saved host. */
  serial?: SerialSettings
  /** Quick serial session: write a session log (saved hosts use their own setting). */
  log?: boolean
  /** One-off password / passphrase entered at connect time. */
  secret?: string
  saveSecret?: boolean
  rows: number
  cols: number
}

/** Log in to a saved SSH host before its tab opens. */
export type LoginRequest = Pick<ConnectRequest, 'sessionId' | 'hostId' | 'secret' | 'saveSecret'>

/** Login error when the device rejected the password. */
export const AUTH_FAILED = 'Wrong username or password'
/** Login error when the user dismissed a host-key or device prompt. */
export const LOGIN_CANCELLED = 'Login cancelled'

export type PromptRequest =
  | {
      kind: 'hostkey'
      requestId: string
      sessionId: string
      host: string
      keyType: string
      fingerprint: string
      changed: boolean
      previous?: string
    }
  | {
      kind: 'keyboard'
      requestId: string
      sessionId: string
      title: string
      instructions: string
      prompts: { prompt: string; echo: boolean }[]
    }

export type PromptAnswer = { accept: boolean } | { answers: string[] | null }

export type SessionStatus =
  | { state: 'connecting' }
  | { state: 'ready'; logFile?: string }
  /**
   * `unplugged`: a console cable was pulled (or the device behind it rebooted).
   * `dropped`: a working SSH session ended without the user leaving (reboot, network): the tab reconnects by itself.
   */
  | { state: 'closed'; error?: string; unplugged?: boolean; dropped?: boolean }

/** Result of looking up the latest GitHub release. */
export type UpdateCheck =
  | { state: 'latest'; current: string; latest: string; checkedAt: string }
  | { state: 'available'; current: string; latest: string; checkedAt: string; notes: string; publishedAt?: string }
  | { state: 'error'; current: string; checkedAt: string; message: string }

/** Shown in the About dialog. */
export interface AppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  arch: string
  repoUrl: string
}

/** Menu items handled by the page; `arg` is a tab index (selectTab) or a direction (focusPane). */
export type MenuAction =
  | 'closeTab'
  | 'openFile'
  | 'tftp'
  | 'selectTab'
  | 'newHost'
  | 'home'
  | 'back'
  | 'search'
  | 'sendBreak'
  | 'toggleSidebar'
  | 'about'
  | 'checkUpdate'
  | 'splitRight'
  | 'splitDown'
  | 'highlightKeywords'
  | 'broadcast'
  | 'saveOutput'
  | 'fontBiggerAll'
  | 'fontSmallerAll'
  | 'snippets'
  | 'splitWith'
  | 'zoomPane'
  | 'evenOut'
  | 'focusPane'
  | 'find'
  | 'findNext'
  | 'findPrevious'
  | 'fontBigger'
  | 'fontSmaller'
  | 'fontReset'
  | 'fontDialog'

/** A text file picked by the user, cleaned of control codes; lines end in \n. */
export interface OpenedFile {
  path: string
  name: string
  text: string
}

export interface ShellApi {
  listHosts(): Promise<HostView[]>
  saveHost(input: HostInput): Promise<HostView>
  deleteHost(id: string): Promise<void>
  listGroups(): Promise<string[]>
  /** Group paths, e.g. "Site A/Building 1". */
  createGroup(name: string, parent?: string): Promise<void>
  /** Renames the last path segment; subgroups and hosts move along. */
  renameGroup(path: string, newName: string): Promise<void>
  /** Hosts and subgroups move up one level. */
  deleteGroup(path: string): Promise<void>
  openDataDir(): Promise<void>
  /** Open the session logs folder in Finder. */
  openLogsDir(): Promise<void>
  /** Show one log file selected in Finder. */
  revealLog(file: string): Promise<void>
  dataDir(): Promise<string>
  /** App version from package.json, e.g. "1.0.0". */
  version(): Promise<string>
  /** Local terminals among these that run a program (not just sitting at the prompt). */
  busyTerminals(ids: string[]): Promise<string[]>
  /** Whether a local terminal opens by itself when the window loads (tests turn it off). */
  openTerminalAtLaunch(): Promise<boolean>
  pickKeyFile(): Promise<string | null>
  appInfo(): Promise<AppInfo>
  checkForUpdate(): Promise<UpdateCheck>
  /** Open the release page found by the last check in the browser. */
  openReleasePage(): Promise<void>
  openRepoPage(): Promise<void>
  /** The check made shortly after launch found a newer release. */
  onUpdateAvailable(cb: (check: UpdateCheck) => void): () => void

  listSerialPorts(): Promise<SerialPortInfo[]>
  /** Fires when ports appear or disappear; `added` excludes ports present at startup. */
  onSerialPorts(cb: (ports: SerialPortInfo[], added: SerialPortInfo[]) => void): () => void
  sendBreak(sessionId: string): void
  /** Tick (or untick) View › Highlight Keywords to match the saved setting. */
  setKeywordsMenu(enabled: boolean): void

  /** Ask where to save terminal output, then write it; the saved path, or null when cancelled. */
  saveText(defaultName: string, text: string): Promise<string | null>
  /** Ask for text files and read them; empty when cancelled. Files that can't be shown are reported and left out. */
  openFiles(): Promise<OpenedFile[]>
  listSnippets(): Promise<Snippet[]>
  saveSnippet(s: Omit<Snippet, 'id'> & { id?: string }): Promise<Snippet[]>
  deleteSnippet(id: string): Promise<Snippet[]>

  /** Put text on the clipboard (the page itself has no clipboard access). */
  copyText(text: string): Promise<void>
  tftpState(): Promise<TftpState>
  tftpStart(): Promise<TftpState>
  tftpStop(): Promise<TftpState>
  /** Pick the TFTP folder in a Finder dialog; unchanged when cancelled. */
  tftpChooseRoot(): Promise<TftpState>
  tftpOpenRoot(): Promise<void>
  /** Turn off macOS's built-in tftpd (asks for an admin password), then start. */
  tftpDisableBuiltin(): Promise<TftpState>
  onTftp(cb: (state: TftpState) => void): () => void

  /** Authenticate without opening a shell; a tab then calls connect() with the same sessionId. */
  login(req: LoginRequest): Promise<void>
  connect(req: ConnectRequest): Promise<void>
  write(sessionId: string, data: string): void
  resize(sessionId: string, rows: number, cols: number): void
  close(sessionId: string): void

  onData(cb: (sessionId: string, data: Uint8Array) => void): () => void
  onStatus(cb: (sessionId: string, status: SessionStatus) => void): () => void
  onPrompt(cb: (req: PromptRequest) => void): () => void
  answerPrompt(requestId: string, answer: PromptAnswer): void
  onMenu(cb: (action: MenuAction, arg?: number | string) => void): () => void
}
