// The TrustSensor endpoint agent runs a local broker (TrustSensor's docs/broker.md). When it serves this hook on the
// device, the plugin evaluates through it: the agent authenticates the device to TrustGuard and states who ran the
// hook (the MDM email of the OS account), so the device needs no collector key. A broker that does not serve this hook
// here answers not_configured, and the plugin evaluates with its own key as before. No Orca imports, like evaluate.mjs.
import { lstatSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname } from 'node:path'

export const BROKER_PROTOCOL = 1
/** Hook type the TrustSensor broker evaluates for. */
export const BROKER_HOOK = 'orca'
// TrustGuard's answer (1 MiB, as for a direct call) plus the broker's envelope.
const MAX_ANSWER_BYTES = (1 << 20) + (64 << 10)

/** A broker that is absent or does not serve this hook here: evaluate with the collector key. */
export class NoBrokerError extends Error {
  constructor(message) {
    super(`no TrustSensor broker for this hook: ${message}`)
    this.name = 'NoBrokerError'
  }
}

/** Where the agent listens on this OS. */
export function defaultBrokerEndpoint(platform = process.platform) {
  switch (platform) {
    case 'win32':
      return '\\\\.\\pipe\\TrustSensor.Broker'
    case 'linux':
      return '/run/trustsensor/broker.sock'
    default:
      return '/var/run/trustsensor/broker.sock'
  }
}

/** Where to look for the broker: empty when the `broker` setting is off. */
export function brokerEndpoint(cfg, platform = process.platform) {
  if (cfg.broker === 'off') return ''
  return cfg.brokerEndpoint || defaultBrokerEndpoint(platform)
}

/**
 * Asks the broker at endpoint to evaluate body (the exact JSON body of POST /v1/evaluate) and resolves with
 * TrustGuard's `{ status, body }` as the broker relayed them. Rejects with NoBrokerError when there is no broker for
 * this hook here (evaluate with the key); any other rejection is the broker's failure, with a `kind` for failMode.
 * `opts.lstat` replaces fs.lstatSync for the owner checks (tests). Neither the request nor the answer is logged.
 */
export function viaBroker(endpoint, body, signal, opts = {}) {
  if (process.platform !== 'win32') {
    try {
      checkOwner(endpoint, opts.lstat ?? lstatSync)
    } catch (err) {
      return Promise.reject(err instanceof NoBrokerError ? err : new NoBrokerError(err?.message ?? String(err)))
    }
  }
  const line = `{"v":${BROKER_PROTOCOL},"op":"evaluate","hook":${JSON.stringify(BROKER_HOOK)},"body":${body}}\n`
  return new Promise((resolve, reject) => {
    let connected = false
    let settled = false
    let size = 0
    const chunks = []
    const sock = createConnection({ path: endpoint })
    const finish = (err, raw) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      sock.destroy()
      if (err) return reject(err)
      try {
        resolve(readAnswer(raw))
      } catch (e) {
        reject(e)
      }
    }
    // Destroying the socket ends a connect, write or read the deadline overtakes, on every OS.
    const onAbort = () => finish(failure('timeout', 'timeout'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })

    sock.on('connect', () => {
      connected = true
      sock.write(line)
    })
    sock.on('data', (chunk) => {
      const nl = chunk.indexOf(0x0a)
      const part = nl >= 0 ? chunk.subarray(0, nl) : chunk
      size += part.length
      if (size > MAX_ANSWER_BYTES) return finish(failure('broker', 'TrustSensor broker answer too large'))
      chunks.push(part)
      if (nl >= 0) finish(undefined, Buffer.concat(chunks))
    })
    sock.on('end', () => {
      if (size > 0) finish(undefined, Buffer.concat(chunks))
      else finish(failure('broker', 'TrustSensor broker closed the connection'))
    })
    sock.on('error', (err) => {
      // A socket or pipe nobody listens on (absent, stale, refused) is no broker.
      if (!connected) finish(new NoBrokerError(err.message))
      else finish(failure('broker', 'TrustSensor broker connection failed'))
    })
    sock.on('close', () => finish(failure('broker', 'TrustSensor broker closed the connection')))
  })
}

function readAnswer(raw) {
  let ans
  try {
    ans = JSON.parse(raw.toString('utf8'))
  } catch {
    throw failure('invalid_response', 'invalid response')
  }
  if (!ans || typeof ans !== 'object') throw failure('invalid_response', 'invalid response')
  if (ans.ok !== true) {
    switch (ans.error) {
      case 'not_configured':
      case 'unsupported':
        throw new NoBrokerError(typeof ans.message === 'string' && ans.message ? ans.message : ans.error)
      default: {
        const code = typeof ans.error === 'string' && /^[a-z_]{1,32}$/.test(ans.error) ? ans.error : 'error'
        throw failure(`broker_${code}`, `TrustSensor broker ${code}`)
      }
    }
  }
  return { status: typeof ans.status === 'number' ? ans.status : 0, body: ans.body }
}

function failure(kind, message) {
  return Object.assign(new Error(message), { kind })
}

// The broker's socket is used only if root (or this user) owns it and its directory, and no one else can write to
// that directory: no other user can stand in for the agent.
function checkOwner(path, lstat) {
  const euid = process.geteuid?.()
  const trusted = (st) => st.uid === 0 || st.uid === euid
  const dir = dirname(path)
  const d = lstat(dir)
  if (!d.isDirectory() || !trusted(d) || (d.mode & 0o022) !== 0) throw new NoBrokerError(`${dir} may be written by another user`)
  const s = lstat(path)
  if (!s.isSocket()) throw new NoBrokerError(`${path} is not a socket`)
  if (!trusted(s)) throw new NoBrokerError(`${path} is not root's`)
}
