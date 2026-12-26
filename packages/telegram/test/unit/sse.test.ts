import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SSEFrame } from '../../src/sse.ts'
import { parseSSE } from '../../src/sse.ts'

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c))
      controller.close()
    },
  })
}

async function collect(chunks: string[]): Promise<SSEFrame[]> {
  const out: SSEFrame[] = []
  for await (const frame of parseSSE(streamOf(chunks))) out.push(frame)
  return out
}

describe('parseSSE', () => {
  it('parses event, id, multi-line data, comments and split chunks', async () => {
    const frames = await collect([
      '\uFEFF: keepalive comment\n',
      'event: ping\ndata: 1\n\n',
      'event: doc\nid: 42\r\nda',
      'ta: {"type":"snap',
      'shot"}\r\ndata: line2\r\n\r\n',
    ])
    assert.deepEqual(frames, [
      { event: 'ping', data: '1', id: undefined },
      { event: 'doc', data: '{"type":"snapshot"}\nline2', id: '42' },
    ])
  })

  it('handles CR split across chunk boundary before LF', async () => {
    const frames = await collect(['event: doc\r', '\nid: 7\r', '\ndata: ok\r', '\n\r', '\n'])
    assert.deepEqual(frames, [{ event: 'doc', data: 'ok', id: '7' }])
  })
})
