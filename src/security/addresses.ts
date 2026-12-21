/**
 * Which addresses the SDK connects to when private destinations are not allowed: only ordinary
 * public unicast ones. Node-only (node:net).
 *
 * The blocks are the ones the IANA special-purpose registries list as not globally reachable
 * (https://www.iana.org/assignments/iana-ipv4-special-registry/, read 2026-12-21), plus
 * multicast. Where a block holds a few reachable anycast or overlay addresses (192.0.0.9,
 * ORCHIDv2 inside 2001::/23) the whole block is refused: no calendar or explorer lives there.
 * In IPv6 only 2000::/3 is allocated as global unicast
 * (https://www.iana.org/assignments/ipv6-address-space/), so nothing outside it is taken.
 */
import { BlockList, isIP } from 'node:net'

const refused4 = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space (carrier-grade NAT)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast (deprecated)
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 3], // multicast, reserved and broadcast
] as const) {
  refused4.addSubnet(network, prefix, 'ipv4')
}

const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')

const refused6 = new BlockList()
for (const [network, prefix] of [
  ['2001::', 23], // IETF protocol assignments: Teredo, benchmarking, ORCHID
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: carries an IPv4 address
  ['3fff::', 20], // documentation
] as const) {
  refused6.addSubnet(network, prefix, 'ipv6')
}

const mapped = new BlockList()
mapped.addSubnet('::ffff:0:0', 96, 'ipv6')

export function isPublicAddress(address: string, family: 4 | 6): boolean {
  // BlockList answers "not in the list" for text that is no address: that must not read as public.
  if (isIP(address) !== family) return false
  if (family === 4) return !refused4.check(address, 'ipv4')
  // BlockList matches an IPv4-mapped address against the IPv4 rules.
  if (mapped.check(address, 'ipv6')) return !refused4.check(address, 'ipv6')
  return global6.check(address, 'ipv6') && !refused6.check(address, 'ipv6')
}
