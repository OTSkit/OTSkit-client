/**
 * Transporte Bitcoin local para Suite A.
 * No hace peticiones de red. Los datos vienen del manifiesto.
 *
 * Responde a las dos rutas que EsploraClient pide al verificar:
 *   GET /block-height/{height}  → hash del bloque (hex 64)
 *   GET /block/{hash}/header    → cabecera cruda de 80 bytes en hex
 * Cualquier otra petición lanza.
 */
export const LOCAL_BITCOIN_URL = 'http://bitcoin.invalid'

export function makeLocalBitcoinTransport(fixture) {
  const { expected_block_height, expected_block_hash, expected_raw_header } = fixture
  const routes = new Map([
    [`${LOCAL_BITCOIN_URL}/block-height/${expected_block_height}`, expected_block_hash],
    [`${LOCAL_BITCOIN_URL}/block/${expected_block_hash}/header`, expected_raw_header],
  ])

  return {
    async request(_base, { url, method }) {
      const body = method === 'GET' ? routes.get(url) : undefined
      if (body === undefined) throw new Error(`LocalBitcoin: unexpected request ${method} ${url}`)
      return { status: 200, headers: {}, data: new TextEncoder().encode(body) }
    },
  }
}
