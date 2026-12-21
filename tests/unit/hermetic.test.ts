/**
 * The suite never leaves the machine: a request no handler answers, or a name that is not this
 * machine, fails the test that caused it, also when the code under test swallows the failure.
 */
import { lookup } from 'node:dns'
import { describe, expect, it } from 'vitest'
import { nodeTransport } from '../../src/adapters/node-http.js'
import { unhandled } from '../mocks/server.js'

/** What the guard recorded: taking it out is what keeps these tests from failing themselves. */
const recorded = () => unhandled.splice(0)

describe('the guard against the real network', () => {
  it('records a fetch no handler answers, though the caller swallowed the failure', async () => {
    await fetch('https://nowhere.example/x').catch(() => undefined)
    expect(recorded()).toEqual(['GET https://nowhere.example/x'])
  })

  it('records a request of the Node transport no handler answers', async () => {
    const request = { url: 'https://nowhere.example/y', method: 'GET' as const, headers: {} }
    await nodeTransport()(request, 100).catch(() => undefined)
    expect(recorded()).toEqual(['GET https://nowhere.example/y'])
  })

  it('refuses to resolve a name that is not this machine, and records it', async () => {
    const error = await new Promise((done) => lookup('nowhere.example', done))
    expect(error).toMatchObject({ code: 'ENOTFOUND', hostname: 'nowhere.example' })
    expect(recorded()).toEqual(['DNS nowhere.example'])
  })

  it('still resolves this machine', async () => {
    const error = await new Promise((done) => lookup('localhost', done))
    expect(error).toBeNull()
  })
})
