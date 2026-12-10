import { expect, test } from '@playwright/test'
import { Highlighter, type HighlightColors } from '../src/renderer/src/highlight'

// Distinct colours so the output can be read back as tags: "[bad]down[/]".
const COLORS: HighlightColors = { ip: '#010101', bad: '#020202', good: '#030303', warn: '#040404' }
const TAGS: Record<string, string> = { '1': 'ip', '2': 'bad', '3': 'good', '4': 'warn' }

function readable(raw: string): string {
  return raw
    .replace(/\x1b\[(?:1;)?38;2;(\d);\1;\1m/g, (_, n) => `[${TAGS[n]}]`)
    .replace(/\x1b\[(?:22;)?39m/g, '[/]')
}

/** Feed chunks (as streamed output) and return everything written once held text is out. */
async function run(chunks: string[], keywords = true): Promise<string> {
  let out = ''
  const dec = new TextDecoder()
  const h = new Highlighter(COLORS, (d) => (out += dec.decode(d)), keywords)
  for (const c of chunks) h.push(new TextEncoder().encode(c))
  await new Promise((r) => setTimeout(r, 40))
  h.dispose()
  return readable(out)
}

const one = (text: string, keywords = true): Promise<string> => run([text + '\r\n'], keywords)

test.describe('keyword highlighting', () => {
  test('interface status: down and up/down red, up/up and up green, admin down yellow', async () => {
    expect(await one('Gi1/0/1   10.1.1.1  YES manual up                    up')).toBe(
      'Gi1/0/1   [ip]10.1.1.1[/]  YES manual [good]up[/]                    [good]up[/]\r\n'
    )
    expect(await one('Gi1/0/2   unassigned  YES unset  down                  down')).toBe(
      'Gi1/0/2   unassigned  YES unset  [bad]down[/]                  [bad]down[/]\r\n'
    )
    expect(await one('Gi1/0/3   unassigned  YES unset  administratively down down')).toBe(
      'Gi1/0/3   unassigned  YES unset  [warn]administratively down[/] [bad]down[/]\r\n'
    )
    expect(await one('Te1/1 is up/up, Te1/2 is up/down, Te1/3 is down/down')).toBe(
      'Te1/1 is [good]up/up[/], Te1/2 is [bad]up/down[/], Te1/3 is [bad]down/down[/]\r\n'
    )
  })

  test('port status, neighbours and messages', async () => {
    expect(await one('Gi0/1  uplink  connected  1  a-full  a-1000')).toBe('Gi0/1  uplink  [good]connected[/]  1  a-full  a-1000\r\n')
    expect(await one('Gi0/2          notconnect 1  auto   auto')).toBe('Gi0/2          [warn]notconnect[/] 1  auto   auto\r\n')
    expect(await one('Gi0/3          err-disabled 1 auto auto')).toBe('Gi0/3          [bad]err-disabled[/] 1 auto auto\r\n')
    expect(await one('2.2.2.2  1  FULL/DR  00:00:33  10.0.12.2  Gi0/0')).toBe(
      '[ip]2.2.2.2[/]  1  [good]FULL[/]/DR  00:00:33  [ip]10.0.12.2[/]  Gi0/0\r\n'
    )
    expect(await one('BGP state = Established, up for 01:02:03')).toBe('BGP state = [good]Established[/], [good]up[/] for 01:02:03\r\n')
    expect(await one("% Invalid input detected at '^' marker.")).toBe("[bad]% Invalid input detected[/] at '^' marker.\r\n")
    expect(await one('% Incomplete command.')).toBe('[bad]% Incomplete command[/].\r\n')
    expect(await one('Request timed out. Destination host unreachable')).toBe('Request [bad]timed out[/]. Destination host [bad]unreachable[/]\r\n')
    expect(await one('ssh: connect to host x port 22: Connection refused')).toBe('ssh: connect to host x port 22: Connection [bad]refused[/]\r\n')
    expect(await one('Permission denied, error 5, login failed')).toBe('Permission [bad]denied[/], [bad]error[/] 5, login [bad]failed[/]\r\n')
    expect(await one('%WARNING: half-duplex on Gi0/4')).toBe('%[warn]WARNING[/]: [warn]half-duplex[/] on Gi0/4\r\n')
  })

  test('error counters are red only above zero', async () => {
    expect(await one('     0 input errors, 0 CRC, 0 frame, 0 overrun')).toBe('     0 input errors, 0 CRC, 0 frame, 0 overrun\r\n')
    expect(await one('     12 input errors, 7 CRC, 0 frame')).toBe('     [bad]12 input errors[/], [bad]7 CRC[/], 0 frame\r\n')
    expect(await one('     0 output errors, 3 collisions')).toBe('     0 output errors, 3 collisions\r\n')
  })

  test('whole words only; plain "full" and other words stay as they are', async () => {
    const plain = 'shutdown download uptime backup setup-up disconnected errors full duplex'
    expect(await one(plain)).toBe(plain + '\r\n')
  })

  test('keywords off: only addresses are coloured', async () => {
    expect(await one('Vlan1 10.0.0.1 is down, line protocol is up', false)).toBe('Vlan1 [ip]10.0.0.1[/] is down, line protocol is up\r\n')
  })

  test('a word split across chunks is still coloured; text the device coloured is left alone', async () => {
    expect(await run(['Gi0/1 is dow', 'n, line protocol is ', 'up\r\n'])).toBe('Gi0/1 is [bad]down[/], line protocol is [good]up[/]\r\n')
    expect(await run(['admin', 'istratively ', 'down\r\n'])).toBe('[warn]administratively down[/]\r\n')
    expect(await run(['\x1b[31mlink down\x1b[0m then down\r\n'])).toBe('\x1b[31mlink down\x1b[0m then [bad]down[/]\r\n')
    // Inside a full-screen app nothing is touched.
    expect(await run(['\x1b[?1049hdown 1.2.3.4\x1b[?1049l\r\n'])).toBe('\x1b[?1049hdown 1.2.3.4\x1b[?1049l\r\n')
  })

  test('addresses keep their rules', async () => {
    expect(await one('ping 8.8.8.8. from 10.0.0.0/24 to v1.2.3.4 or 1.2.3.4.5 or 300.1.1.1 or 1.2.3.4/245')).toBe(
      'ping [ip]8.8.8.8[/]. from [ip]10.0.0.0/24[/] to v1.2.3.4 or 1.2.3.4.5 or 300.1.1.1 or 1.2.3.4/245\r\n'
    )
    expect(await run(['addr 192.168', '.1.20 ok\r\n'])).toBe('addr [ip]192.168.1.20[/] ok\r\n')
  })

  test('typed keys are written at once, never held', async () => {
    let out = ''
    const h = new Highlighter(COLORS, (d) => (out += new TextDecoder().decode(d)))
    h.push(new TextEncoder().encode('d'))
    expect(out).toBe('d')
    h.dispose()
  })
})
