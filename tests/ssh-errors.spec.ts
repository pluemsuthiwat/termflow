import { expect, test } from '@playwright/test'
import { describeError } from '../src/main/ssh-errors'

const to = { host: '10.1.1.1', port: 22 }
const err = (message: string, extra: { code?: string; level?: string } = {}) => Object.assign(new Error(message), extra)

test.describe('connection errors in plain words', () => {
  test('closed before SSH started: what to check, original message kept', () => {
    const text = describeError(err('Connection lost before handshake', { level: 'protocol' }), to)
    expect(text).toMatch(/^10\.1\.1\.1:22 closed the connection before SSH started\./)
    expect(text).toContain('SSH is enabled')
    expect(text).toContain('limit of SSH sessions')
    expect(text).toMatch(/\(Connection lost before handshake\)$/)
  })

  test('common network failures', () => {
    expect(describeError(err('Timed out while waiting for handshake', { level: 'client-timeout' }), to)).toMatch(/^No answer from 10\.1\.1\.1:22\./)
    expect(describeError(err('connect ECONNREFUSED 10.1.1.1:22', { code: 'ECONNREFUSED' }), to)).toMatch(
      /^10\.1\.1\.1:22 refused the connection: nothing is accepting SSH on port 22\..*\(connect ECONNREFUSED 10\.1\.1\.1:22\)$/
    )
    expect(describeError(err('getaddrinfo ENOTFOUND core-sw', { code: 'ENOTFOUND' }), { host: 'core-sw', port: 22 })).toMatch(
      /^Can't find a host called "core-sw"\./
    )
    expect(describeError(err('read ECONNRESET', { code: 'ECONNRESET' }), to)).toMatch(/reset the connection/)
    expect(describeError(err('Handshake failed: no matching cipher', { level: 'handshake' }), to)).toMatch(/no encryption method in common/)
    expect(describeError(err('All configured authentication methods failed', { level: 'client-authentication' }), to)).toMatch(
      /did not accept the login.*\(All configured authentication methods failed\)$/
    )
  })

  test('no route: the Local Network hint only on macOS', () => {
    const e = err('connect EHOSTUNREACH 10.1.1.1:22', { code: 'EHOSTUNREACH' })
    expect(describeError(e, to, 'darwin')).toContain('Local Network')
    expect(describeError(e, to, 'linux')).not.toContain('Local Network')
  })

  test('anything else is shown as it was', () => {
    expect(describeError(err('Private key file not found: ~/.ssh/x'), to)).toBe('Private key file not found: ~/.ssh/x')
  })
})
