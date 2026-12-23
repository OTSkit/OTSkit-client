/**
 * MSW server setup for Node.js environment
 */
import { setupServer } from 'msw/node'
import { handlers } from './handlers.js'

// This configures a request-mocking server with the given request handlers.
export const server = setupServer(...handlers)

/**
 * What tried to leave the machine during the current test: "METHOD url" of a request no handler
 * answers, "DNS name" of a name that is not this machine. vitest.setup.ts fails the test over it.
 */
export const unhandled: string[] = []

server.events.on('request:unhandled', ({ request }) => {
  unhandled.push(`${request.method} ${request.url}`)
})

/**
 * Starts answering in place of the network. A request without a handler fails instead of going
 * out; msw alone stops there, and code that turns the failure into a result would hide it.
 */
export function listen(): void {
  server.listen({ onUnhandledFrame: 'error' })
}
