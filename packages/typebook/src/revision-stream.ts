import type { ServerResponse } from 'node:http'
import { revisionStreamRenewalMs, revisionStreamRetryMs } from './reader-protocol.ts'

/** Release HTTP/1 connection slots regularly, including for older reader tabs. */
export function openRevisionStream(response: ServerResponse, state: { readonly revision: number; readonly lifetime: string }, closed: () => void): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
  // EventSource reconnects after a pause. Its ready event carries the current
  // revision and server lifetime, so restarting at revision zero cannot hide edits.
  // This identity belongs only to the live connection, never to cached page answers.
  response.write(`retry: ${revisionStreamRetryMs}\nevent: ready\ndata: ${JSON.stringify(state)}\n\n`)
  // Several visible tabs can otherwise occupy every browser connection and
  // prevent a page navigation from ever reaching this server.
  const renewal = setTimeout(() => response.end(), revisionStreamRenewalMs)
  renewal.unref()
  response.on('close', () => {
    clearTimeout(renewal)
    closed()
  })
}
