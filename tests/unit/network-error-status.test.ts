import { describe, it, expect } from 'vitest'
import { NetworkError } from '../../src/errors.js'

describe('NetworkError.status', () => {
  it('is undefined by default', () => {
    expect(new NetworkError('boom').status).toBeUndefined()
  })
  it('accepts an HTTP status', () => {
    expect(new NetworkError('not found', { status: 404 }).status).toBe(404)
  })
})
