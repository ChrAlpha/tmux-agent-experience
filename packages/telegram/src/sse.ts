// Minimal, zero-dependency Server-Sent Events parser for GET /v2/watch.

export interface SSEFrame {
  event: string
  data: string
  id: string | undefined
}

// parseSSE yields one SSEFrame per dispatched event from a byte stream.
export async function* parseSSE(stream: ReadableStream<Uint8Array>): AsyncGenerator<SSEFrame> {
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8')
  let buf = ''
  let firstChunk = true
  let event = 'message'
  let data: string[] = []
  let id: string | undefined
  let hasField = false

  const flush = (): SSEFrame | undefined => {
    if (!hasField && data.length === 0) {
      event = 'message'
      return undefined
    }
    const frame: SSEFrame = { event, data: data.join('\n'), id }
    event = 'message'
    data = []
    hasField = false
    return frame
  }

  const processLine = (line: string): SSEFrame | undefined => {
    if (line === '') return flush()
    if (line.startsWith(':')) return undefined
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    hasField = true
    switch (field) {
      case 'event':
        event = value || 'message'
        break
      case 'data':
        data.push(value)
        break
      case 'id':
        if (!value.includes('\0')) id = value
        break
    }
    return undefined
  }

  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      if (firstChunk) {
        firstChunk = false
        if (buf.startsWith('\uFEFF')) buf = buf.slice(1)
      }
      let start = 0
      for (let i = 0; i < buf.length; i++) {
        const ch = buf[i]
        if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && i + 1 === buf.length) break // wait for possible \n
          const line = buf.slice(start, i)
          if (ch === '\r' && buf[i + 1] === '\n') i++
          start = i + 1
          const frame = processLine(line)
          if (frame) yield frame
        }
      }
      buf = buf.slice(start)
    }
    buf += decoder.decode()
    if (buf.length > 0) {
      const trailing = buf.endsWith('\r') ? buf.slice(0, -1) : buf
      const frame = processLine(trailing)
      if (frame) yield frame
    }
    const final = flush()
    if (final) yield final
  } finally {
    reader.releaseLock()
  }
}
