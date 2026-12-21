// Refuses to publish while @otskit/core is anything but a version range of the registry.
// @otskit/client 1.0.0 went out depending on `file:../otskit-core` and could not be installed.
import { readFileSync } from 'node:fs'
import { argv, exit, stderr } from 'node:process'

const core = JSON.parse(readFileSync(argv[2] ?? 'package.json', 'utf8')).dependencies?.['@otskit/core']
if (!/^\^\d+\.\d+\.\d+$/.test(core ?? '')) {
  stderr.write(`Not publishable: @otskit/core is ${JSON.stringify(core)}, it must be a range such as ^1.0.0\n`)
  exit(1)
}
