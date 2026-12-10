// Local MOCK of POST /v1/evaluate for E2E tests (not NeuralTrust). Logs request shape, never the Authorization value.
import http from 'node:http'
import { appendFileSync } from 'node:fs'
const LOG = process.env.E2E_MOCK_LOG || 'mock-requests.jsonl'
http.createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    let j = {}
    try { j = JSON.parse(b) } catch {}
    const text = JSON.stringify(j.payload ?? '')
    let status = 'allow', extra = {}
    if (j.protocol === 'llm') {
      if (/BLOCKME/.test(text)) status = 'block'
      else if (/ASKME/.test(text)) status = 'ask'
      else if (/TRANSFORMME/.test(text)) { status = 'transform'; extra = { transformed_payload: { input: 'MASKED-BY-TRUSTGUARD' } } }
    } else if (j.direction === 'input' && /rm -rf|id_rsa/.test(text)) status = 'block'
    else if (j.direction === 'output' && /LEAK/.test(text)) status = 'block'
    const delay = /SLOWME/.test(text) ? 3000 : 0
    appendFileSync(LOG, JSON.stringify({ t: Date.now(), method: req.method, url: req.url, authBearer: /^Bearer tgk_/.test(req.headers.authorization || ''), protocol: j.protocol, direction: j.direction, consumer_id: j.consumer_id, session_id: j.session_id, attributes: j.attributes, payload: j.payload, status }) + '\n')
    setTimeout(() => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status, findings: status === 'allow' ? [] : [{ source: { kind: 'detector', detector_name: 'mock' }, signal: { type: 'mock_' + status } }], trace_id: 't', request_id: 'r', transformed_payload: null, ...extra }))
    }, delay)
  })
}).listen(Number(process.env.E2E_MOCK_PORT || 18099), '127.0.0.1', () => console.log('mock up'))
