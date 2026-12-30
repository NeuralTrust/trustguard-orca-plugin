// Pure helpers for the NeuralTrust TrustGuard Orca plugin. No Orca imports, so they can be
// unit-tested in plain Node. Contract: https://docs.neuraltrust.ai/trustguard/api/evaluate
import { NoBrokerError, brokerEndpoint, viaBroker } from './broker.mjs'

export const DEFAULT_DATA_URL = 'https://trustguard.neuraltrust.ai'

export const SOURCE_APPLICATION = 'orca-plugin'
// Orca's limit for a deny reason, in UTF-16 units. It discards a longer one and shows its own error.
const MAX_DENY = 500

const ASK_TEXT = 'A TrustGuard policy requires approval for this action, and Orca has no approval dialog, so it was blocked'

// Runs of spaces and of characters that show nothing (control, format, blank glyphs): they could carry text to the
// model that the person does not see.
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{13441}\u{13442}\u{16FE4}\u{1D159}]+/gu

/**
 * Evaluates one request: through the TrustSensor broker when it serves this hook on the device, else with
 * POST {dataUrl}/v1/evaluate and the collector key. Any non-200 (including 429), network error, timeout or broker
 * failure throws an Error whose `kind` is `http_<status>`, `timeout`, `network`, `invalid_response` or `broker_…`;
 * the caller applies failMode. No key and no broker throws kind `no_key`. Never includes the key or a body.
 * `brokerOpts` is for tests (see broker.mjs).
 */
export async function evaluate(cfg, body, fetchImpl = fetch, brokerOpts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs)
  try {
    const raw = JSON.stringify(body)
    const endpoint = brokerEndpoint(cfg)
    if (endpoint) {
      const answer = await viaBroker(endpoint, raw, controller.signal, brokerOpts).catch((err) => {
        if (err instanceof NoBrokerError) return undefined
        throw err
      })
      if (answer) return fromBroker(answer)
    }
    if (!cfg.apiKey) throw Object.assign(new Error('no collector key and no TrustSensor broker'), { kind: 'no_key' })
    const res = await fetchImpl(`${cfg.dataUrl.replace(/\/+$/, '')}/v1/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: raw,
      signal: controller.signal
    })
    const text = (await res.text()).slice(0, 1 << 20)
    if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { kind: `http_${res.status}` })
    return JSON.parse(text)
  } catch (err) {
    if (err?.kind) throw err
    if (err?.name === 'AbortError') throw Object.assign(new Error('timeout'), { kind: 'timeout' })
    throw Object.assign(new Error(err instanceof SyntaxError ? 'invalid response' : 'network error'), { kind: err instanceof SyntaxError ? 'invalid_response' : 'network' })
  } finally {
    clearTimeout(timer)
  }
}

// TrustGuard's answer through the broker is handled as its HTTP answer.
function fromBroker({ status, body }) {
  if (status !== 200) throw Object.assign(new Error(`HTTP ${status}`), { kind: `http_${status}` })
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('invalid response'), { kind: 'invalid_response' })
  return body
}

function base(cfg, ctx) {
  return {
    direction: 'input',
    // Left out when the event belongs to no session.
    ...(cfg.sessionScope === 'terminal' && ctx.sessionId ? { session_id: ctx.sessionId } : {}),
    consumer_id: cfg.consumerId,
    attributes: {
      source: { application: SOURCE_APPLICATION },
      orca: {
        agent: ctx.agent ?? 'unknown',
        hook: ctx.hook,
        ...(ctx.inputKind ? { input_kind: ctx.inputKind } : {}),
        ...(ctx.workspaceId ? { workspace_id: ctx.workspaceId } : {})
      }
    }
  }
}

/** Prompt Orca is about to submit to an agent: an LLM user message, input phase. */
export function promptRequest(cfg, event) {
  return {
    ...base(cfg, { agent: event.agent, hook: event.hook ?? 'agent.prompt.before', inputKind: event.inputKind, sessionId: event.terminalId }),
    protocol: 'llm',
    payload: { input: event.prompt }
  }
}

/** Tool call: shell commands as {input}, everything else as an MCP tools/call (same as the Claude Code plugin). */
export function toolRequest(cfg, event) {
  const isShell = /^(bash|shell|run_shell_command|execute_bash)$/i.test(event.tool)
  const command = isShell && event.input && typeof event.input === 'object' ? event.input.command : undefined
  const common = base(cfg, { agent: event.agent, hook: 'agent.tool.before', workspaceId: event.workspaceId, sessionId: event.terminalId })
  if (isShell && typeof command === 'string') {
    return { ...common, protocol: 'all', payload: { input: command }, attributes: { ...common.attributes, tool: { name: event.tool, command } } }
  }
  const short = event.tool.split('__').pop() || event.tool
  return {
    ...common,
    protocol: 'mcp',
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: short, arguments: event.input ?? {} } }
  }
}

/** Tool result (output direction), monitor only: Orca does not wait for agent.tool.after. */
export function toolResultRequest(cfg, event) {
  const text = typeof event.output === 'string' ? event.output : JSON.stringify(event.output ?? '')
  const common = base(cfg, { agent: event.agent, hook: 'agent.tool.after', workspaceId: event.workspaceId, sessionId: event.terminalId })
  return {
    ...common,
    direction: 'output',
    protocol: 'mcp',
    payload: { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: text.slice(0, 200_000) }] } },
    attributes: { ...common.attributes, tool: { name: event.tool.split('__').pop() || event.tool } }
  }
}

/** Throws if the findings cannot be read (not a list, or a null before the first block): failMode then applies. */
function findingsOf(res) {
  const findings = res.findings ?? []
  findings.find((x) => x.outcome?.action === 'block')
  return findings
}

/** Names the finding behind a mask. A control that did not run found nothing, so it is skipped. */
function labelOf(res) {
  const ran = findingsOf(res).filter((x) => x?.not_executed !== true)
  const f = ran.find((x) => x?.outcome?.action === 'block') ?? ran[0]
  const what = f?.signal?.type || f?.source?.gate_name || f?.source?.detector_name
  return what ? ` (${what})` : ''
}

/**
 * `<prefix>: <reason>` within MAX_DENY, or `generic` when TrustGuard gives no reason. The reason is the first
 * evidence.public_reason with something to show among the findings whose action is the status. A control that did not run
 * is skipped.
 */
function withReason(res, status, prefix, generic) {
  for (const f of findingsOf(res)) {
    if (f?.not_executed === true || f?.outcome?.action !== status || typeof f.evidence?.public_reason !== 'string') continue
    const reason = f.evidence.public_reason.replace(UNSEEN, ' ').trim()
    // The cut may fall inside a surrogate pair or after a space.
    if (reason) return `${prefix}: ${reason}`.slice(0, MAX_DENY).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
  }
  return generic
}

/**
 * Verdict -> decision. block -> deny; ask -> cfg.askAction, with its mask if it carries one; transform ->
 * rewritten text when the caller can use it, else deny; report/allow/skip -> allow. Unknown status -> allow (advisory).
 */
export function decide(cfg, res, { canTransform }) {
  const status = String(res?.status ?? 'allow')
  const mask = () => {
    const masked = res.transformed_payload?.input
    if (canTransform && typeof masked === 'string') return { kind: 'transform', text: masked, status }
    return { kind: 'deny', reason: `Sensitive data detected by NeuralTrust TrustGuard${labelOf(res)}`.slice(0, MAX_DENY), status }
  }
  switch (status) {
    case 'block':
      return { kind: 'deny', reason: withReason(res, status, 'TrustGuard blocked this action', 'Blocked by NeuralTrust TrustGuard'), status }
    case 'ask':
      if (cfg.askAction === 'deny') {
        return { kind: 'deny', reason: withReason(res, status, ASK_TEXT, ASK_TEXT), status }
      }
      // Another Control can mask the text that the ask lets through.
      return res.transformed_payload ? mask() : { kind: 'allow', status }
    case 'transform':
      return mask()
    default:
      return { kind: 'allow', status }
  }
}

/** Env for agents routed through a TrustGate LLM application (documented for Claude Code and Gemini CLI only). */
export function gatewayEnv(agent, baseUrl, key, endUser) {
  // The console shows the URL with a final /v1 (OpenAI clients). These agents add their own version path, so it goes.
  const url = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '').replace(/\/+$/, '')
  if (agent === 'claude') {
    return {
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_AUTH_TOKEN: key,
      ...(endUser ? { ANTHROPIC_CUSTOM_HEADERS: `X-NeuralTrust-End-User: ${endUser}` } : {})
    }
  }
  if (agent === 'gemini') {
    return {
      GOOGLE_GEMINI_BASE_URL: url,
      GEMINI_API_KEY: key,
      ...(endUser ? { GEMINI_CLI_CUSTOM_HEADERS: `X-NeuralTrust-End-User: ${endUser}` } : {})
    }
  }
  return {}
}

/**
 * Orca puts the prompt of an agent that takes it on the command line INTO `agent.launch.before`'s `command`
 * (e.g. `claude --flags -- 'the prompt'`), and does not run `agent.prompt.before` for it. This pulls the
 * trailing prompt out of a POSIX-shell command line: the last word, when it follows `--` or a known prompt flag.
 * Returns null when it cannot tell (no prompt, PowerShell/cmd quoting, unknown shape): callers then skip.
 * Argv agents that Orca launches with no `--` (`<cmd> [options] '<prompt>'`) are recognised by `agent`: the last
 * word is their prompt when Orca quoted it, it is not an option, and the word before it is not an option that may
 * take it as its value.
 */
const PROMPT_FLAGS = new Set(['--', '-p', '--prompt', '-i', '--prompt-interactive', '-q', '--query', '--message', '-m', '--prefill'])
const ARGV_AGENTS = new Set(['cursor', 'droid', 'pi', 'omp', 'codebuddy', 'openclaude', 'command-code'])
// Switches Orca adds for those agents (permission, update and settings flags): they take no value.
const ARGV_SWITCHES = new Set(['--yolo', '--force', '--auto-review', '--dangerously-skip-permissions', '--trust', '--disable-auto-update', '--no-extensions', '--no-skills', '--no-prompt-templates'])
export function extractLaunchPrompt(command, agent) {
  const words = shellWords(command)
  if (!words || words.length < 2) return null
  const last = words[words.length - 1]
  const prev = words[words.length - 2]
  if (PROMPT_FLAGS.has(prev)) return last.trim() ? last : null
  if (!ARGV_AGENTS.has(agent) || !last.trim() || !/['"]\s*$/.test(command) || /^-\S*$/.test(last)) return null
  return prev.startsWith('-') && !ARGV_SWITCHES.has(prev) && !/^--[^=]+=/.test(prev) ? null : last
}

/** Minimal POSIX word splitter ('…' with the '\'' idiom, "…", backslash). Null on an unbalanced quote or unsupported syntax. */
export function shellWords(input) {
  const out = []
  let cur = ''
  let has = false
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (c === "'") {
      const j = input.indexOf("'", i + 1)
      if (j < 0) return null
      cur += input.slice(i + 1, j)
      has = true
      i = j
    } else if (c === '"') {
      let j = i + 1
      let buf = ''
      for (; j < input.length && input[j] !== '"'; j++) {
        if (input[j] === '\\' && /["\\$`]/.test(input[j + 1] ?? '')) j++
        buf += input[j]
      }
      if (j >= input.length) return null
      cur += buf
      has = true
      i = j
    } else if (c === '\\') {
      if (i + 1 >= input.length) return null
      cur += input[++i]
      has = true
    } else if (/\s/.test(c)) {
      if (has) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += c
      has = true
    }
  }
  if (has) out.push(cur)
  return out
}
