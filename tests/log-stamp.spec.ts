import { expect, test } from '@playwright/test'
import { fileStampOf, lineStamper, stampOf } from '../src/main/log-stamp'

test.describe('session log time stamps', () => {
  test('local time, zero-padded', () => {
    expect(stampOf(new Date(2026, 0, 5, 2, 4, 7))).toBe('[2026-01-05 02:04:07] ')
    // File names use the same local time.
    expect(fileStampOf(new Date(2026, 0, 5, 2, 4, 7))).toBe('2026-01-05-02-04-07')
  })

  test('each line is stamped once, at the time it started to arrive; blank lines stay blank', () => {
    let t = new Date(2026, 11, 11, 2, 14, 7)
    const stamp = lineStamper(() => t)
    let log = stamp('%LINK-3-UPDOWN: Gi1/0/5, changed state to down\nCore-SW1#')
    t = new Date(2026, 11, 11, 2, 14, 39)
    // The rest of the prompt line arrives later: no second stamp in the middle of it.
    log += stamp('show clock\n\n02:14:39.123 UTC Fri Dec 11 2026\n')
    log += stamp('')
    expect(log).toBe(
      '[2026-12-11 02:14:07] %LINK-3-UPDOWN: Gi1/0/5, changed state to down\n' +
        '[2026-12-11 02:14:07] Core-SW1#show clock\n' +
        '\n' +
        '[2026-12-11 02:14:39] 02:14:39.123 UTC Fri Dec 11 2026\n'
    )
  })
})
