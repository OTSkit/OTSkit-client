import { describe, it, expect } from 'vitest'
import { isIP } from 'node:net'
import { isPublicAddress } from '../../src/security/addresses.js'

const check = (address: string) => isPublicAddress(address, isIP(address) as 4 | 6)

describe('isPublicAddress', () => {
  it('takes an ordinary public IPv4 address', () => {
    expect(check('8.8.8.8')).toBe(true)
  })

  // First address, last address and the neighbours just outside each IPv4 block.
  it.each([
    ['0.0.0.0', '0.255.255.255', undefined, '1.0.0.0'],
    ['10.0.0.0', '10.255.255.255', '9.255.255.255', '11.0.0.0'],
    ['100.64.0.0', '100.127.255.255', '100.63.255.255', '100.128.0.0'],
    ['127.0.0.0', '127.255.255.255', '126.255.255.255', '128.0.0.0'],
    ['169.254.0.0', '169.254.255.255', '169.253.255.255', '169.255.0.0'],
    ['172.16.0.0', '172.31.255.255', '172.15.255.255', '172.32.0.0'],
    ['192.0.0.0', '192.0.0.255', '191.255.255.255', '192.0.1.0'],
    ['192.0.2.0', '192.0.2.255', '192.0.1.255', '192.0.3.0'],
    ['192.88.99.0', '192.88.99.255', '192.88.98.255', '192.88.100.0'],
    ['192.168.0.0', '192.168.255.255', '192.167.255.255', '192.169.0.0'],
    ['198.18.0.0', '198.19.255.255', '198.17.255.255', '198.20.0.0'],
    ['198.51.100.0', '198.51.100.255', '198.51.99.255', '198.51.101.0'],
    ['203.0.113.0', '203.0.113.255', '203.0.112.255', '203.0.114.0'],
    ['224.0.0.0', '255.255.255.255', '223.255.255.255', undefined],
  ])('refuses the IPv4 block %s to %s and nothing around it', (first, last, before, after) => {
    expect([check(first), check(last)]).toEqual([false, false])
    const around = [before, after].filter((address) => address !== undefined)
    expect(around.map(check)).toEqual(around.map(() => true))
  })

  it('takes an ordinary public IPv6 address', () => {
    expect(check('2606:4700:4700::1111')).toBe(true)
  })

  // Only 2000::/3 is allocated as global unicast; everything else is refused wholesale.
  it.each([
    '::',
    '::1',
    '::7f00:1', // IPv4-compatible, deprecated
    '64:ff9b::7f00:1', // NAT64: reaches 127.0.0.1 behind a gateway
    '64:ff9b:1::7f00:1',
    '100::1', // discard-only
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::',
    '5f00::1', // segment routing
    'fc00::1',
    'fd00:ec2::254', // AWS metadata
    'fe80::1',
    'fec0::1', // site-local, deprecated
    'ff02::1',
  ])('refuses %s, outside the global unicast space', (address) => {
    expect(check(address)).toBe(false)
  })

  // Special blocks inside 2000::/3: first, last and the neighbours just outside.
  it.each([
    [
      '2001::',
      '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff',
      '2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      '2001:200::',
    ],
    [
      '2001:db8::',
      '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
      '2001:db7:ffff:ffff:ffff:ffff:ffff:ffff',
      '2001:db9::',
    ],
    [
      '2002::',
      '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      '2001:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      '2003::',
    ],
    [
      '3fff::',
      '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
      '3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      '3fff:1000::',
    ],
  ])('refuses the IPv6 block %s to %s and nothing around it', (first, last, before, after) => {
    expect([check(first), check(last)]).toEqual([false, false])
    expect([check(before), check(after)]).toEqual([true, true])
  })

  it('judges an IPv4-mapped address by the IPv4 address it carries', () => {
    expect(check('::ffff:8.8.8.8')).toBe(true)
    expect(check('::ffff:808:808')).toBe(true)
    expect(check('::ffff:127.0.0.1')).toBe(false)
    expect(check('::ffff:a9fe:a9fe')).toBe(false)
  })

  it('judges the same address the same however it is written', () => {
    expect(check('FD00:EC2:0:0:0:0:0:254')).toBe(false)
    expect(check('2606:4700:4700:0:0:0:0:1111')).toBe(true)
  })

  it.each(['', 'example.com', '8.8.8.8 ', '1.2.3.4.5', '010.0.0.1'])(
    'refuses %j: what is not an address of the family is not a public one',
    (text) => {
      expect([isPublicAddress(text, 4), isPublicAddress(text, 6)]).toEqual([false, false])
    }
  )

  it('refuses an address given under the other family', () => {
    expect([isPublicAddress('2606:4700:4700::1111', 4), isPublicAddress('8.8.8.8', 6)]).toEqual([
      false,
      false,
    ])
  })
})
