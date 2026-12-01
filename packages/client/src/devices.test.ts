import { describe, expect, it } from 'vitest'
import type { Device } from './contract'
import { about, beside, cascade, grouped, invitation, inWords, joined, left, ordered, paired, revoked } from './devices'

const at = (n: number) => new Date(Date.UTC(2026, 10, 29, 12, n)).toISOString()

// The terminal paired desk and phone; phone paired tablet, and tablet paired
// laptop, as revoking phone would revoke them both.
const devices: Device[] = [
  { id: 'tablet', label: 'tablet', created: at(3), paired_by: 'phone' },
  { id: 'desk', label: 'desk', created: at(1) },
  { id: 'laptop', label: 'laptop', created: at(4), paired_by: 'tablet' },
  { id: 'phone', label: 'phone', created: at(2) },
]

describe('paired', () => {
  it('is every device a device paired, however far down, never itself', () => {
    expect(paired(devices, 'phone').map((d) => d.id)).toEqual(['tablet', 'laptop'])
    expect(paired(devices, 'tablet').map((d) => d.id)).toEqual(['laptop'])
    expect(paired(devices, 'desk')).toEqual([])
  })

  it('ends on a pairing that comes round to the device', () => {
    const round: Device[] = [
      { id: 'a', label: 'a', created: at(1), paired_by: 'b' },
      { id: 'b', label: 'b', created: at(2), paired_by: 'a' },
    ]
    expect(paired(round, 'a').map((d) => d.id)).toEqual(['b'])
  })
})

describe('ordered', () => {
  it('puts one device first, then the rest as they were paired', () => {
    expect(ordered(devices, 'tablet').map((d) => d.id)).toEqual(['tablet', 'desk', 'phone', 'laptop'])
  })
})

describe('cascade', () => {
  it('names what goes with a device once the devices were read since the person asked', () => {
    expect(cascade(true, paired(devices, 'phone'), ', and so do')).toBe(
      ', and so do the devices it paired: tablet, laptop',
    )
    expect(cascade(true, [], ', and so do')).toBe('')
  })

  it('warns of any it paired until then', () => {
    expect(cascade(false, [], ', and')).toBe(', and any devices it paired')
  })
})

describe('revoked', () => {
  it('counts what went with the device', () => {
    expect(revoked('tablet', 0)).toBe('Revoked tablet.')
    expect(revoked('tablet', 1)).toBe('Revoked tablet, and 1 device it paired.')
    expect(revoked('tablet', 3)).toBe('Revoked tablet, and 3 devices it paired.')
  })
})

describe('inWords', () => {
  const now = Date.parse(at(0))
  const back = (s: number) => new Date(now - s * 1000).toISOString()

  it('says how long ago, as a person does', () => {
    expect(inWords(back(5), now)).toBe('just now')
    expect(inWords(back(59), now)).toBe('just now')
    expect(inWords(back(60), now)).toBe('1 min ago')
    expect(inWords(back(12 * 60 + 30), now)).toBe('12 min ago')
    expect(inWords(back(3 * 3600 + 5), now)).toBe('3 h ago')
    expect(inWords(back(86400), now)).toBe('1 day ago')
    expect(inWords(back(6 * 86400), now)).toBe('6 days ago')
  })

  it('names the day after a week, and its year when another, in one piece', () => {
    expect(inWords(back(10 * 86400), now)).toMatch(/^on [^ ]*19/)
    expect(inWords('2025-03-04T10:00:00Z', now)).toMatch(/^on [^ ]*2025$/)
  })

  it('says nothing of a time it cannot read, nor of one ahead of the clock', () => {
    expect(inWords('', now)).toBe('')
    expect(inWords(back(-30), now)).toBe('just now')
  })
})

describe('about', () => {
  const now = Date.parse(at(14))

  it('says when a device was paired, and by which, by its label', () => {
    expect(about(devices[0] as Device, devices, now)).toBe('Paired 11 min ago by phone')
    expect(about(devices[1] as Device, devices, now)).toBe('Paired 13 min ago')
  })

  it('names a pairer the list does not hold by its id, and when the device expires', () => {
    const d: Device = { id: 'x', label: 'x', created: at(13), paired_by: 'gone', expires: '2026-12-25T00:00:00Z' }
    expect(about(d, devices, now)).toMatch(/^Paired 1 min ago by gone ·\u00a0until\u00a0[^ ]*25/)
  })
})

describe('beside', () => {
  const row = (id: string): Device => ({ id, label: id, created: at(0) })
  const rows = ['a', 'b', 'c', 'd'].map(row)

  it('is the next device that stays, or else the one before', () => {
    expect(beside(rows, 'b', new Set(['b']))?.id).toBe('c')
    expect(beside(rows, 'b', new Set(['b', 'c']))?.id).toBe('d')
    expect(beside(rows, 'c', new Set(['c', 'd']))?.id).toBe('b')
    expect(beside(rows, 'd', new Set(['d', 'b', 'c']))?.id).toBe('a')
  })

  it('is none once every other went too', () => {
    expect(beside(rows, 'a', new Set(['a', 'b', 'c', 'd']))).toBeUndefined()
    expect(beside([row('a')], 'a', new Set(['a']))).toBeUndefined()
  })
})

describe('grouped', () => {
  it('writes a code in fours', () => {
    expect(grouped('DQTWY5MKZ2ULWBYU')).toBe('DQTW Y5MK Z2UL WBYU')
    expect(grouped('ABCDE')).toBe('ABCD E')
    expect(grouped('ABCD')).toBe('ABCD')
  })
})

describe('joined', () => {
  // A code made at 12:10 for a tablet, by the computer's clock.
  const made = { code: 'C', label: 'tablet', expires: at(20) }
  const by = (id: string, minute: number, label = 'tablet', pairer = 'phone'): Device => ({
    id,
    label,
    created: at(minute),
    paired_by: pairer,
  })

  it('is the device this one paired by that label while the code was good', () => {
    expect(joined(made, [by('early', 9), by('now', 12)], 'phone')?.id).toBe('now')
  })

  it('is none paired before or after, by another, or by another name', () => {
    expect(joined(made, [by('early', 9), by('late', 21)], 'phone')).toBeUndefined()
    expect(joined(made, [by('other', 12, 'tablet', 'desk')], 'phone')).toBeUndefined()
    expect(joined(made, [by('laptop', 12, 'laptop')], 'phone')).toBeUndefined()
  })
})

describe('left', () => {
  const made = { code: 'C', label: 'tablet', expires: at(20) }

  it('runs from all of a code’s life to none', () => {
    expect(left(made, Date.parse(at(10)))).toBe(1)
    expect(left(made, Date.parse(at(15)))).toBe(0.5)
    expect(left(made, Date.parse(at(20)))).toBe(0)
    expect(left(made, Date.parse(at(25)))).toBe(0)
    expect(left(made, Date.parse(at(10)) - invitation)).toBe(1)
  })
})
