/**
 * Registra todas las peticiones salientes envolviendo `request` de node:http y node:https, que
 * es por donde el cliente las envía en Node, para verificar que el hash original nunca aparece
 * en el body, URL, cabeceras o parámetros.
 */
import http from 'node:http'
import https from 'node:https'

/** Comprueba que needle no aparece en haystack como bytes crudos, hex ni base64. */
function appearsIn(needle, haystack) {
  if (!needle || !haystack) return false
  const needleBuf = Buffer.isBuffer(needle) ? needle : Buffer.from(needle)

  // Binary check first — catches raw-byte transmission that text search would miss.
  if (Buffer.isBuffer(haystack) || haystack instanceof Uint8Array) {
    const haystackBuf = Buffer.isBuffer(haystack) ? haystack : Buffer.from(haystack)
    if (haystackBuf.indexOf(needleBuf) !== -1) return true
  }

  const haystackStr = typeof haystack === 'string' ? haystack : Buffer.from(haystack).toString('utf8')
  const hexLower = needleBuf.toString('hex')
  const hexUpper = hexLower.toUpperCase()
  const b64 = needleBuf.toString('base64')
  return (
    haystackStr.includes(hexLower) ||
    haystackStr.includes(hexUpper) ||
    haystackStr.includes(b64)
  )
}

export class FetchRecorder {
  #requests = []
  #originals = [http, https].map(module => [module, module.request])

  constructor() {
    for (const [module, original] of this.#originals) {
      module.request = (options, ...rest) => {
        const outgoing = original.call(module, options, ...rest)
        const record = {
          url: `${options.protocol}//${options.hostname}${options.port ? `:${options.port}` : ''}${options.path}`,
          method: options.method ?? 'GET',
          headers: options.headers ?? {},
          body: undefined,
        }
        this.#requests.push(record)
        const end = outgoing.end
        outgoing.end = (body, ...more) => {
          record.body = body
          return end.call(outgoing, body, ...more)
        }
        return outgoing
      }
    }
  }

  /** Devuelve `request` de ambos módulos a su valor anterior. */
  restore() {
    for (const [module, original] of this.#originals) module.request = original
  }

  /**
   * Verifica que originalHashBytes no aparece en ninguna petición registrada.
   * Lanza si se encuentra.
   */
  assertHashNotLeaked(originalHashBytes) {
    if (this.#requests.length === 0) throw new Error('No request was recorded: nothing was checked')
    for (const req of this.#requests) {
      const locations = []
      if (appearsIn(originalHashBytes, req.url)) locations.push('URL')
      if (appearsIn(originalHashBytes, req.body)) locations.push('body')
      for (const [k, v] of Object.entries(req.headers)) {
        if (appearsIn(originalHashBytes, String(v))) locations.push(`header:${k}`)
      }
      if (locations.length > 0) {
        throw new Error(
          `Privacy violation: original hash appeared in HTTP request to ${req.url} in: ${locations.join(', ')}`
        )
      }
    }
  }

  get requests() { return [...this.#requests] }
}
