// NeuralTrust TrustGuard plugin for Orca (https://orca.dev). Hooks: agent.prompt.before, agent.launch.before,
// agent.tool.before / agent.tool.after. See README.md for what each hook covers. Where the TrustSensor endpoint agent
// serves the hook, evaluations go through its local broker with no collector key (broker.mjs).
import { DEFAULT_DATA_URL, decide, evaluate, extractLaunchPrompt, gatewayEnv, promptRequest, toolRequest, toolResultRequest } from './evaluate.mjs'

export default function activate(orca) {
  async function load() {
    const s = (await orca.settings.get()) ?? {}
    const apiKey = await orca.secrets.get('collector_key') // tgk_..., never logged
    const login = process.env.USER || process.env.USERNAME || process.env.LOGNAME || 'unknown'
    return {
      dataUrl: String(s.dataUrl || DEFAULT_DATA_URL),
      apiKey: apiKey || '',
      // Default fail-closed: a timeout, network error, 429/5xx or unparsable answer denies the action.
      failMode: s.failMode === 'open' ? 'open' : 'closed',
      sessionScope: s.sessionScope === 'terminal' ? 'terminal' : 'event',
      askAction: s.askAction === 'allow' ? 'allow' : 'deny',
      timeoutMs: Number(s.timeoutMs) > 0 ? Math.min(Number(s.timeoutMs), 1900) : 1700,
      evaluatePrompts: s.evaluatePrompts !== false,
      evaluateTools: s.evaluateTools === true,
      consumerId: String(s.consumerId || `orca:${login}`),
      gatewayBaseUrl: String(s.gatewayBaseUrl || ''),
      endUser: String(s.endUser || ''),
      // auto: evaluate through the TrustSensor endpoint agent where it serves the hook (no key needed); off: the key.
      broker: s.broker === 'off' ? 'off' : 'auto',
      brokerEndpoint: String(s.brokerEndpoint || '')
    }
  }

  let warnedUnconfigured = false
  // Orca stops waiting after 2 s; cfg.timeoutMs stays below that so failMode, not Orca's onError, decides.
  async function run(cfg, body, opts) {
    const t0 = Date.now()
    try {
      const d = decide(cfg, await evaluate(cfg, body), opts)
      return { ...d, ms: Date.now() - t0 }
    } catch (err) {
      if (err?.kind === 'no_key') {
        if (!warnedUnconfigured) orca.log('no collector key saved and no TrustSensor broker: every action is allowed until a tgk_ key is stored (TrustGuard panel)')
        warnedUnconfigured = true
        return { kind: 'allow', status: 'unconfigured' }
      }
      const why = err?.message ?? 'error'
      orca.log(`evaluate failed (${why}); fail mode ${cfg.failMode}`)
      return cfg.failMode === 'closed'
        ? { kind: 'deny', reason: `NeuralTrust TrustGuard could not evaluate this action (${why}) and fail mode is closed`, status: 'error', ms: Date.now() - t0 }
        : { kind: 'allow', status: 'error', ms: Date.now() - t0 }
    }
  }

  // Worker requests, for headless setup and tests (`orca plugin dev request <dir> <name> --data <json>` on a
  // development install). The panel stores keys with the host's secrets.set. Values are never returned or logged.
  const SECRET_KEYS = new Set(['collector_key', 'gateway_key'])
  orca.panels.handle('saveSecret', async (input) => {
    const key = input && input.key
    const value = input && typeof input.value === 'string' ? input.value.trim() : ''
    if (!SECRET_KEYS.has(key) || !value) return { ok: false, error: 'invalid_params' }
    await orca.secrets.set(key, value)
    return { ok: true }
  })
  const SETTING_KEYS = new Set(['dataUrl', 'failMode', 'askAction', 'timeoutMs', 'sessionScope', 'evaluatePrompts', 'evaluateTools', 'consumerId', 'gatewayBaseUrl', 'endUser', 'broker', 'brokerEndpoint'])
  orca.panels.handle('saveSetting', async (input) => {
    if (!input || !SETTING_KEYS.has(input.key)) return { ok: false, error: 'invalid_params' }
    await orca.settings.set(input.key, input.value)
    return { ok: true }
  })
  orca.panels.handle('status', async () => {
    const cfg = await load()
    return { dataUrl: cfg.dataUrl, hasCollectorKey: Boolean(cfg.apiKey), failMode: cfg.failMode, evaluateTools: cfg.evaluateTools, broker: cfg.broker }
  })

  orca.hooks.on('agent.prompt.before', async (event, next) => {
    const cfg = await load()
    if (!cfg.evaluatePrompts || !event.prompt.trim()) return next()
    const d = await run(cfg, promptRequest(cfg, event), { canTransform: true })
    orca.log(`agent.prompt.before agent=${event.agent} kind=${event.inputKind ?? '-'} -> ${d.status}/${d.kind} ${d.ms ?? 0}ms`)
    if (d.kind === 'deny') return { deny: d.reason }
    if (d.kind === 'transform') return next({ ...event, prompt: d.text })
    return next()
  })

  orca.hooks.on('agent.tool.before', async (event, next) => {
    const cfg = await load()
    if (!cfg.evaluateTools) return next()
    // Only Claude Code waits for the answer; for other agents the reply is discarded by Orca (monitor only).
    const d = await run(cfg, toolRequest(cfg, event), { canTransform: false })
    orca.log(`agent.tool.before agent=${event.agent} tool=${event.tool} -> ${d.status}/${d.kind} ${d.ms ?? 0}ms`)
    return d.kind === 'deny' ? { deny: d.reason } : next()
  })

  orca.hooks.on('agent.tool.after', async (event) => {
    const cfg = await load()
    if (!cfg.evaluateTools) return
    const d = await run(cfg, toolResultRequest(cfg, event), { canTransform: false }) // observe only
    orca.log(`agent.tool.after agent=${event.agent} tool=${event.tool} -> ${d.status} ${d.ms ?? 0}ms`)
  })

  orca.hooks.on('agent.launch.before', async (event, next) => {
    const cfg = await load()
    // 1. The launch prompt of agents that take it on the command line is part of `command`, and Orca does not
    //    run agent.prompt.before for it (verified on Orca 1.4.304 with Claude Code). Evaluate it here.
    if (cfg.evaluatePrompts) {
      const prompt = extractLaunchPrompt(event.command, event.agent)
      if (prompt) {
        const d = await run(cfg, promptRequest(cfg, { hook: 'agent.launch.before', agent: event.agent, prompt, inputKind: 'launch', terminalId: event.terminalId ?? 'launch' }), { canTransform: false })
        orca.log(`agent.launch.before prompt agent=${event.agent} -> ${d.status}/${d.kind} ${d.ms ?? 0}ms`)
        if (d.kind === 'deny') return { deny: d.reason }
      }
    }
    // 2. Optional TrustGate LLM-gateway env.
    if (!cfg.gatewayBaseUrl) return next()
    const key = await orca.secrets.get('gateway_key') // ag_..., never logged
    if (!key) return next()
    // Workers run on the desktop: leave SSH/WSL/runtime launches alone (see Orca plugin-authoring.md).
    if (!event.workspaceId) return next()
    const { workspaces = [] } = (await orca.host.call('workspace.list', {})) ?? {}
    const ws = findWorkspace(workspaces, event.workspaceId)
    const local = ws && (ws.hostId === null || ws.hostId === 'local') && !/^(\\\\wsl\.localhost\\|\\\\wsl\$\\|\/\/wsl\.localhost\/)/i.test(ws.path)
    if (!local) return next()
    const env = gatewayEnv(event.agent, cfg.gatewayBaseUrl, key, cfg.endUser)
    return Object.keys(env).length ? next({ ...event, env: { ...event.env, ...env } }) : next()
  })
}

/**
 * Orca 1.4.304 hands agent.launch.before a workspaceId like `<projectId>::<path>`, while workspace.list rows use
 * `identity:wt2:local:<uuid>` ids (the docs say to match on id). Match on id first, then on the path part.
 */
export function findWorkspace(workspaces, workspaceId) {
  const byId = workspaces.find((w) => w.id === workspaceId)
  if (byId) return byId
  const i = workspaceId.indexOf('::')
  if (i < 0) return undefined
  const path = workspaceId.slice(i + 2)
  return workspaces.find((w) => w.path === path)
}
