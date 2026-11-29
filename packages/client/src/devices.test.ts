import { describe, expect, it } from 'vitest'
import type { Device } from './contract'
import { grouped, ordered, paired, takes } from './devices'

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

describe('takes', () => {
  it('says whether revoking a device takes another with it', () => {
    expect(takes(devices, 'phone', 'laptop')).toBe(true)
    expect(takes(devices, 'phone', 'phone')).toBe(true)
    expect(takes(devices, 'tablet', 'phone')).toBe(false)
    expect(takes(devices, 'desk', 'laptop')).toBe(false)
  })
})

describe('ordered', () => {
  it('puts one device first, then the rest as they were paired', () => {
    expect(ordered(devices, 'tablet').map((d) => d.id)).toEqual(['tablet', 'desk', 'phone', 'laptop'])
  })
})

describe('grouped', () => {
  it('writes a code in fours', () => {
    expect(grouped('DQTWY5MKZ2ULWBYU')).toBe('DQTW Y5MK Z2UL WBYU')
    expect(grouped('ABCDE')).toBe('ABCD E')
    expect(grouped('ABCD')).toBe('ABCD')
  })
})
