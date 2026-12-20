/**
 * Explorador Bitcoin local para Suite A.
 * No sale a la red: un servidor HTTP en 127.0.0.1 responde con los datos del manifiesto.
 *
 * Responde a las dos rutas que EsploraClient pide al verificar:
 *   GET /block-height/{height}  → hash del bloque (hex 64)
 *   GET /block/{hash}/header    → cabecera cruda de 80 bytes en hex
 * Cualquier otra petición recibe 404.
 */
import { createServer } from 'node:http'

/** Arranca el explorador de un fixture. Devuelve su URL base y cómo cerrarlo. */
export async function startLocalBitcoin(fixture) {
  const { expected_block_height, expected_block_hash, expected_raw_header } = fixture
  const routes = new Map([
    [`/block-height/${expected_block_height}`, expected_block_hash],
    [`/block/${expected_block_hash}/header`, expected_raw_header],
  ])

  const server = createServer((req, res) => {
    const body = req.method === 'GET' ? routes.get(req.url) : undefined
    res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'text/plain' })
    res.end(body ?? '')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
