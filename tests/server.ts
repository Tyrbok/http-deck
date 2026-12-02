import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'

export async function withServer(
  handler: RequestListener,
  run: (url: string) => Promise<void>
) {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}
