/**
 * The release job publishes to npm, so what the workflows run is part of the package's supply
 * chain. The rules are read straight from the YAML text, without a parser: the workflows keep
 * GitHub's usual two-space layout.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'

const dir = new URL('../../.github/workflows/', import.meta.url)
const workflows = readdirSync(dir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') }))

/** The steps of every job, each as its own block of text. */
function stepsOfEachJob(text: string): string[][] {
  return text
    .split(/^ {4}steps:\n/m)
    .slice(1)
    .map((job) =>
      job
        .split(/^ {6}- /m)
        .slice(1)
        .map((step) => step.replace(/\n {0,4}\S[\s\S]*$/, ''))
    )
}

/** The text of every job, by its key under `jobs:`. */
function jobsByName(text: string): Record<string, string> {
  const blocks = (text.split(/^jobs:\n/m)[1] ?? '').split(/^ {2}(?=[\w-]+:\n)/m).slice(1)
  return Object.fromEntries(blocks.map((block) => [block.slice(0, block.indexOf(':')), block]))
}

describe('GitHub workflows', () => {
  it('finds the workflows', () => {
    expect(workflows.map((w) => w.name).sort()).toEqual([
      'ci.yml',
      'codeql.yml',
      'live.yml',
      'mutation.yml',
    ])
  })

  describe.each(workflows)('$name', ({ text }) => {
    const jobs = stepsOfEachJob(text)

    it('references every action by full commit SHA with its version in a comment', () => {
      // The workflow of another OTSkit repository is no release: it has its own rule below.
      const uses = text
        .split('\n')
        .filter((line) => /^\s*(- )?uses:/.test(line) && !line.includes('uses: OTSkit/'))
      expect(uses.length).toBeGreaterThan(0)
      for (const line of uses) {
        expect(line).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
      }
    })

    it('grants no permissions at workflow level', () => {
      expect(text).toMatch(/^permissions: \{\}$/m)
    })

    it('starts every job by hardening the runner', () => {
      expect(jobs.length).toBeGreaterThan(0)
      for (const steps of jobs) {
        expect(steps[0]).toMatch(/uses: step-security\/harden-runner@/)
      }
    })

    it('never leaves the checkout token in the git config', () => {
      const checkouts = jobs.flat().filter((step) => step.includes('uses: actions/checkout@'))
      expect(checkouts.length).toBeGreaterThan(0)
      for (const step of checkouts) {
        expect(step).toMatch(/^ {10}persist-credentials: false$/m)
      }
    })

    it('holds no npm token: publishing authenticates with the workflow identity', () => {
      expect(text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/)
    })
  })

  describe('the job that tests the packages that depend on this one', () => {
    const jobs = jobsByName(workflows.find((w) => w.name === 'ci.yml')?.text ?? '')
    const job = jobs.ecosystem ?? ''

    it('calls the workflow of the server at one full commit SHA, with read access only', () => {
      expect(job).toMatch(
        /^ {4}uses: OTSkit\/OTSkit-MCP\/\.github\/workflows\/ecosystem\.yml@[0-9a-f]{40} # main$/m
      )
      expect(job).toMatch(/^ {4}permissions:\n {6}contents: read\n(?! {6})/m)
      expect(job).not.toMatch(/secrets/)
    })

    it('hands it the package this pull request would publish, packed from the checked build', () => {
      expect(job).toMatch(/^ {4}needs: build$/m)
      expect(job).toMatch(/^ {4}if: github\.event_name == 'pull_request'$/m)
      expect(job).toMatch(/^ {6}client-artifact: package$/m)
      expect(jobs.build).toMatch(
        /^ {8}run: mkdir "\$RUNNER_TEMP\/package" && npm pack --pack-destination "\$RUNNER_TEMP\/package"$/m
      )
      expect(jobs.build).toMatch(/uses: actions\/upload-artifact@[\s\S]*\n {10}name: package$/m)
    })

    it('is not waited for by the release', () => {
      expect(jobs.release).not.toMatch(/ecosystem/)
    })

    it('is not moved by Dependabot to a release that does not have the workflow', () => {
      const dependabot = readFileSync(
        new URL('../../.github/dependabot.yml', import.meta.url),
        'utf8'
      )
      expect(dependabot).toMatch(/^ {6}- dependency-name: "OTSkit\/OTSkit-MCP\*"$/m)
    })
  })

  describe('the job that publishes to npm', () => {
    const ci = workflows.find((w) => w.name === 'ci.yml')?.text ?? ''
    const jobs = jobsByName(ci)
    const publishers = Object.values(jobs).filter((job) =>
      /^ {6}- run: npx --no-install semantic-release$/m.test(job)
    )
    const job = publishers[0] ?? ''

    it('is the only one', () => {
      expect(publishers).toHaveLength(1)
    })

    it('runs only on a push to main', () => {
      expect(job).toMatch(
        /^ {4}if: github\.ref == 'refs\/heads\/main' && github\.event_name == 'push'$/m
      )
    })

    it('runs in the npm environment, which npm checks before trusting the workflow', () => {
      expect(job).toMatch(/^ {4}environment: npm$/m)
    })

    it('never overlaps another release and is never cancelled halfway', () => {
      expect(job).toMatch(/^ {4}concurrency:\n {6}group: release\n {6}cancel-in-progress: false$/m)
    })

    it('restores no dependency cache', () => {
      expect(job).not.toMatch(/^\s+cache:/m)
      expect(job).toMatch(/^ {10}package-manager-cache: false$/m)
    })

    it('installs dependencies without running their scripts', () => {
      expect(job).toMatch(/^ {6}- run: npm ci --ignore-scripts$/m)
      expect(job).not.toMatch(/^ {6}- run: npm ci$/m)
    })

    it('publishes the build the build job checked instead of building again', () => {
      expect(job).not.toMatch(/npm run build/)
      expect(job).toMatch(/uses: actions\/download-artifact@[\s\S]*\n {10}name: dist$/m)
      expect(jobs.build).toMatch(/uses: actions\/upload-artifact@[\s\S]*\n {10}name: dist$/m)
    })

    it('waits for the build and for the coverage thresholds', () => {
      const needs = /^ {4}needs: \[(.+)\]$/m.exec(job)?.[1]?.split(', ')
      expect(needs).toEqual(['build', 'coverage'])
      expect(jobs.coverage).toMatch(/^ {6}- run: npm run coverage$/m)
    })

    it('uses the Node.js version the build job checked semantic-release on', () => {
      const first = (text: string) => /^ {10}node-version: (.+)$/m.exec(text)?.[1]
      expect(first(job)).toBeDefined()
      expect(first(job)).toBe(first(jobs.build ?? ''))
      expect(jobs.build).toMatch(/^ {8}run: npx --no-install semantic-release --version$/m)
    })

    it('commits the lockfile with the version it publishes', () => {
      const release = readFileSync(new URL('../../.releaserc.json', import.meta.url), 'utf8')
      expect(release).toContain('"assets": ["CHANGELOG.md", "package.json", "package-lock.json"]')
    })
  })
})
