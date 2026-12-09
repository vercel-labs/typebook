// The reader a browser check reads: one project, served by this checkout's reader as
// `typebook dev` serves it, with the native compiler answering. It is started and
// stopped by an owner (fixture-server.ts), which also owns the project's directory:
// this process only reads it.
import type { AddressInfo } from 'node:net'
import { startDevelopmentReader } from '../src/development-reader.ts'

const [root, port = '0', revision] = process.argv.slice(2)
if (!root || !process.send) {
  console.error('browser-tests/server.ts is started by fixture-server.ts, with a project directory and a channel to its owner.')
  process.exit(2)
}

const assetsDir = process.env['TYPEBOOK_BROWSER_ASSETS']
const reader = await startDevelopmentReader({
  root,
  port: Number(port),
  host: '127.0.0.1',
  ...(revision !== undefined ? { revision } : {}),
  ...(assetsDir ? { assetsDir } : {}),
})
process.send({ ready: `http://127.0.0.1:${(reader.server.address() as AddressInfo).port}/` })

let closing = false
/**
 * Closes the reader and lets the process end. A reader that does not close
 * cleanly says why and exits with a failure, which its owner reports.
 */
async function close(): Promise<void> {
  if (closing) return
  closing = true
  try {
    await reader.close()
  } catch (error) {
    console.error('The reader did not close cleanly:', error)
    process.exitCode = 1
  }
  if (process.connected) process.disconnect()
}

process.on('message', (message) => {
  if (message === 'close') void close()
})
// An owner that is gone can ask for nothing: without it the reader and its compiler would stay.
process.on('disconnect', () => void close())
