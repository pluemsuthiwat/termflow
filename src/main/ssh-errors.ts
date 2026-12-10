// Connection errors in words a person can act on, the same for any device vendor.
// The original message stays at the end in parentheses, for searching or a bug report.
// Kept free of Electron so tests can load it.

export interface Target {
  host: string
  port: number
}

export function describeError(err: Error, to: Target, platform: string = process.platform): string {
  const code = (err as NodeJS.ErrnoException).code
  const level = (err as Error & { level?: string }).level
  const raw = err.message
  const where = `${to.host}:${to.port}`
  const explain = (text: string): string => `${text} (${raw})`

  if (raw === 'Connection lost before handshake')
    return explain(
      `${where} closed the connection before SSH started. Check that SSH is enabled on the device, that no access list or firewall rule turns this Mac's address away, and that it hasn't reached its limit of SSH sessions.`
    )
  if (level === 'client-timeout' || code === 'ETIMEDOUT')
    return explain(
      `No answer from ${where}. Check the address and port, that the device is up, and that nothing on the way (firewall, VPN, ACL) drops the traffic.`
    )
  if (code === 'ECONNREFUSED')
    return explain(`${where} refused the connection: nothing is accepting SSH on port ${to.port}. Check that SSH is enabled and the port is right.`)
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    // macOS blocks LAN connections from apps without Local Network permission and reports
    // it as "no route to host", even when the host answers ping from Terminal.
    const lan =
      platform === 'darwin'
        ? ' If this host is on your local network, allow Termflow in System Settings › Privacy & Security › Local Network, then try again.'
        : ''
    return explain(`No route to ${to.host}: check the address and this Mac's network or VPN.${lan}`)
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return explain(`Can't find a host called "${to.host}". Check the name, or use its IP address.`)
  if (code === 'ECONNRESET' || code === 'EPIPE')
    return explain(`${where} or something on the way reset the connection. Try again; if it keeps happening, check firewall or ACL rules for SSH.`)
  if (level === 'handshake' && /no matching/i.test(raw))
    return explain(
      `${where} and Termflow have no encryption method in common, so SSH can't start. The device may need newer SSH settings or firmware.`
    )
  if (level === 'client-authentication')
    return explain(`${where} did not accept the login. Check the username and the password or key.`)
  return raw
}
