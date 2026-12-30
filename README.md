# TrustGuard for Orca

[NeuralTrust TrustGuard](https://docs.neuraltrust.ai/trustguard/overview) runtime security for
[Orca](https://orca.dev), the open-source agent development environment (ADE) that runs Claude Code, Codex, Gemini
CLI, Cursor CLI and other coding agents side by side in Git worktrees. The plugin sends what Orca submits to an agent
to TrustGuard's [`POST /v1/evaluate`](https://docs.neuraltrust.ai/trustguard/api/evaluate) and enforces the verdict
**before** the agent receives it.

Orca does not call a model itself, so the plugin works at Orca's hook points. It complements the TrustGuard plugins
for [Claude Code](https://github.com/NeuralTrust/trustguard-claude-code-plugin),
[Codex](https://github.com/NeuralTrust/trustguard-codex-plugin),
[Cursor](https://github.com/NeuralTrust/trustguard-cursor-plugin),
[GitHub Copilot](https://github.com/NeuralTrust/trustguard-copilot-plugin),
[Gemini CLI](https://github.com/NeuralTrust/trustguard-gemini-cli-plugin) and
[Kiro](https://github.com/NeuralTrust/trustguard-kiro-plugin), which run inside each agent and also see what a
person types. See [What it covers](#what-it-covers) and [Limits](#limits).

| Orca hook | Sent to TrustGuard as | Enforcement |
| --- | --- | --- |
| `agent.prompt.before` — text Orca sends to a running agent: `orca terminal send`, orchestration dispatches, task prompts | `protocol: llm`, `direction: input` | `block` → the send is refused (`denied_by_plugin`) · `transform` → the masked text is sent · `ask` → deny (default) or allow |
| `agent.launch.before` — an agent about to start; its launch prompt is part of the command line | the trailing prompt of the command, `protocol: llm`, `direction: input` | `block` → the agent is not started |
| `agent.tool.before` — a tool call (**off by default**) | shell command: `protocol: all`, `{ "input": "<command>" }` · other tools: `protocol: mcp`, `tools/call` | `block` → the tool call is denied (**Claude Code only**; Orca ignores the answer for other agents) |
| `agent.tool.after` — a tool result (**off by default**) | `protocol: mcp`, tool result, `direction: output` | observe only (Orca does not wait for it) |

Every call carries `source.application = orca-plugin`, the agent, the hook and the workspace in `attributes`, so
policy gates can target this path.

## Requirements

- Orca **1.4.248 or later**; earlier versions have no plugin hooks. Tested on Linux (1.4.304) and macOS.
- A TrustGuard **collector key** (`tgk_…`). In the NeuralTrust console create a collector (Agent Security →
  Collectors → an **Application → REST API** collector works), create its key on **Auth** and assign a policy. See
  [Collectors](https://docs.neuraltrust.ai/trustguard/concepts/collectors). Not needed on devices where the
  TrustSensor endpoint agent serves the hook (see [below](#with-the-trustsensor-endpoint-agent)).
- Network access from the machine that runs Orca to the TrustGuard origin (default `https://trustguard.neuraltrust.ai`;
  use the **Connection** tab of the collector for another region or a self-hosted data plane).
- On Linux, a running OS key store (GNOME Keyring or KWallet). Orca stores plugin secrets only there; without one,
  saving the key fails (`secrets.protection` is `unavailable`).

## Install

```sh
orca plugin install NeuralTrust/trustguard-orca-plugin
```

Orca lists what the plugin asks for (its own settings, its own secrets, reading your workspaces) and prints a
fingerprint; re-run the command with `--approve <fingerprint>` to accept. The plugin runs its own Node.js process
on the machine that runs Orca, with your user's access: review it as you would any dependency. `orca plugin update` keeps it current.

## Configure

1. Open the plugin's **TrustGuard** panel (right sidebar), paste the `tgk_…` collector key and **Save collector
   key**. Orca stores it in its encrypted plugin secrets. **Without a key (and without the TrustSensor agent) the
   plugin allows everything** and logs a warning.
2. Optional settings, under the plugin in **Settings → Plugins**:

| Setting | Default | Meaning |
| --- | --- | --- |
| TrustGuard base URL (`dataUrl`) | `https://trustguard.neuraltrust.ai` | TrustGuard origin that serves `/v1/evaluate`. |
| If TrustGuard cannot evaluate (`failMode`) | `closed` | Timeout, network error, `429`, `5xx` or an unparsable answer: `closed` refuses the action, `open` lets it through. |
| When the verdict is Ask (`askAction`) | `allow` | Orca hooks have no approval dialog: `allow` lets the action through, `deny` refuses it. |
| Evaluate timeout (`timeoutMs`) | `1700` | Per call, at most `1900`. Orca stops waiting for a hook after 2000 ms. |
| TrustGuard session per (`sessionScope`) | `terminal` | `terminal`: the `session_id` is the Orca terminal id, so controls that look at earlier events, such as Multi-turn guard, see the whole terminal. `event`: no `session_id`; every prompt or tool call is evaluated on its own. An event that Orca reports without a terminal id is sent without `session_id` too. |
| Evaluate prompts Orca submits (`evaluatePrompts`) | on | `agent.prompt.before` and the launch prompt. |
| Evaluate agent tool calls (`evaluateTools`) | off | `agent.tool.before` / `.after`. Off by default: agents that already have a NeuralTrust plugin would be evaluated twice, and every tool call costs one evaluation. |
| Consumer id (`consumerId`) | `orca:<login>` | Actor shown in TrustGuard Activity. |
| TrustGate LLM application URL (`gatewayBaseUrl`) | empty | `https://<llm-host>/<application-slug>`. A final `/v1`, as the console shows it, is removed. With an `ag_…` key saved in the panel, Claude Code and Gemini CLI launched from Orca send model traffic through [TrustGate](https://docs.neuraltrust.ai/trustgate/overview) (`ANTHROPIC_BASE_URL` / `GOOGLE_GEMINI_BASE_URL` set at launch, local workspaces only). |
| End-user email (`endUser`) | empty | Sent as `X-NeuralTrust-End-User` on gateway traffic. Attribution only. |
| TrustSensor endpoint agent (`broker`) | `auto` | `auto`: evaluate through the TrustSensor agent where it serves the hook. `off`: always use the collector key. |
| TrustSensor broker socket or pipe (`brokerEndpoint`) | empty | Replaces the agent's socket or pipe path (tests). |

Headless setup (CI, scripts) on a development install: `orca plugin dev request <dir> saveSetting --data
'{"key":"failMode","value":"open"}'` and `saveSecret` with `collector_key` / `gateway_key`.

## With the TrustSensor endpoint agent

Where the TrustSensor endpoint agent runs, the plugin evaluates through its local broker
(`/var/run/trustsensor/broker.sock` on macOS, `/run/trustsensor/broker.sock` on Linux, `\\.\pipe\TrustSensor.Broker`
on Windows) before anything else. The agent authenticates the device to TrustGuard and states who ran the hook (the
MDM email of the OS account), so the device needs **no `tgk_…` key**. The broker gets the same `/v1/evaluate` body the
plugin would post, never the key, within the same `timeoutMs`.

| The broker | The plugin |
| --- | --- |
| Serves the hook | Uses TrustGuard's answer; a TrustGuard error applies `failMode` |
| Is absent, or answers `not_configured` / `unsupported` | Evaluates with the collector key as before; without one, allows |
| Answers `unavailable` / `invalid_request`, or does not answer within `timeoutMs` | Applies `failMode` (it does not fall back to the key) |

On macOS and Linux the plugin uses the socket only if root (or the user running Orca) owns it and its directory, and
no one else can write to that directory. On Windows it connects to the pipe by name: Node cannot read a pipe's owner.
Set **TrustSensor endpoint agent** (`broker`) to `off` to always use the key. Orca has no managed (MDM) settings for
plugins, so the person can change this setting like any other.

## Verdicts

| TrustGuard status | Prompt Orca sends | Launch prompt | Tool call |
| --- | --- | --- | --- |
| `allow`, `skip`, `report` | sent | agent starts | runs |
| `transform` | sent **masked** (TrustGuard's `transformed_payload`) | launch refused (a command line cannot be rewritten safely) | Claude Code: refused (the plugin does not rewrite a tool's input); other agents: monitor only |
| `ask` | `askAction` (default: sent; masked if the answer carries a mask) | `askAction` | `askAction` |
| `block` | refused, Orca returns `denied_by_plugin` with the reason | agent does not start | Claude Code: `permissionDecision: deny` with the reason; other agents: monitor only |
| error (timeout, network, `429`, `5xx`) | `failMode` (default: refused) | `failMode` | `failMode` |

Orca applies a refused tool call only for Claude Code. For other agents every row is monitor only.

### What the person and the agent see

| TrustGuard answers | Text of the refusal | Without a reason |
| --- | --- | --- |
| `block` | `TrustGuard blocked this action: <reason>` | `Blocked by NeuralTrust TrustGuard` |
| `ask`, `askAction: deny` | `A TrustGuard policy requires approval for this action, and Orca has no approval dialog, so it was blocked: <reason>` | The same text up to `blocked` |
| `transform` that cannot be applied | `Sensitive data detected by NeuralTrust TrustGuard`, and which detection or control found it | |

The reason is `evidence.public_reason` of the first finding that decided and has one, as one printable line. Orca accepts at most 500 characters, so a longer reason is cut to make the whole
text fit. A TrustGuard that does not send that field yet gets the texts without a reason.

Orca puts the plugin's id before the text (checked with Orca 1.4.304 and Claude Code 2.1.357):

- **Prompt:** whoever sent it gets the text as the error of `orca terminal send`. The agent receives nothing.
- **Tool call (Claude Code):** the person and the model see it as the reason of the denied call.
- **Launch prompt:** `orca worktree create` only says that it could not confirm the launch. The text is in Orca's
  application log.

Hook failures inside the plugin itself (an exception, or no answer within Orca's 2 s) are handled by the manifest's
`onError: deny` for the three "before" hooks.

## What it covers

| Surface | Covered by this plugin | Where else |
| --- | --- | --- |
| Prompt a person types in an agent terminal | no (Orca never hooks it) | the agent's own TrustGuard plugin |
| Prompt Orca sends: `orca terminal send`, orchestration, task prompts | yes — block, mask | |
| Launch prompt (`claude … -- '<prompt>'`) | yes — block (POSIX shell quoting) | |
| Tool call | Claude Code: block · other agents: monitor | the agent's own plugin, [TrustGate MCP](https://docs.neuraltrust.ai/trustgate/mcp/overview) |
| Tool result | monitor: a detection is logged, not enforced | the agent's own plugin (for example the Claude Code plugin's `PostToolUse`) |
| Agent-to-agent through Orca (orchestration dispatch) | yes — it is programmatic input, so `agent.prompt.before` runs (per Orca's hook spec) | |
| Agent-to-agent through files, commits or issues | only as a tool result (monitor) | the receiving agent's own plugin |
| Agent opened as a chat | no (Orca has no plugin hooks for chats) | the agent's own plugin, TrustGate |
| Model response | no | a TrustGate LLM application with a `request_response` guardrail |

Tool calls are evaluated even when the prompt that caused them was typed by a person: the hook is on the tool
call, not on the prompt.

### Example: five agents in Orca

Claude Code, Codex, Gemini CLI, Cursor and Copilot run in Orca terminals. The plugin is installed once in Orca
and covers all five:

- A task created from a GitHub issue starts Codex with the issue text. An injection in it is blocked at
  `agent.launch.before` and Codex does not start.
- Claude, as coordinator, dispatches a task to Gemini through Orca's orchestration. The message is programmatic
  input, so it goes through `agent.prompt.before`; on `block` Gemini never receives it and Claude gets the refusal.
- A script runs `orca terminal send` to Cursor. Evaluated the same way.
- Claude calls an MCP tool. `agent.tool.before` evaluates it and can deny it.
- Codex or Gemini run a command or an MCP tool. Evaluated and logged, but Orca does not let the plugin stop it.
- A person types a prompt into Gemini's tab, or opens an agent as a chat: the plugin sees nothing. Use the
  agent's own NeuralTrust plugin.

### Chat mode

Orca's Claude chats run on the Claude Agent SDK with the user, project and local settings, so the
[Claude Code plugin](https://github.com/NeuralTrust/trustguard-claude-code-plugin) in `~/.claude` covers them,
including typed prompts. Orca-managed Claude accounts set `CLAUDE_CONFIG_DIR`, so `~/.claude` is not read: use the
project settings or the macOS managed-settings file. For other agents opened as chats, use their own NeuralTrust
plugin where one exists (Gemini CLI, GitHub Copilot); whether Orca's chat mode loads other agents' plugins was not
verified. TrustGate as LLM and MCP gateway gives central control regardless of the mode.

Recommended: open agents as terminals and use this plugin as the main control; add the agents' own plugins for
chat users and for prompts people type. A Claude Code plugin in report-only mode only flags
(`UserPromptSubmit says: TrustGuard flagged (report-only): jailbreak`); set it to block to enforce.

## Terminal mode

The plugin needs the agent to run as a terminal agent. To make that the default, open Orca **Settings → Agents**,
set **Open agents as** to **Terminal** (or, per agent, **Open Claude as: CLI**). For one launch, pass
`--surface terminal` to `orca worktree create --agent …` or `orca agent launch --agent …`. A chat that already
exists stays a chat; start a new agent after changing the setting. Orca's built-in default is Terminal, but the
onboarding and the Chat settings can switch it to Chat.

## Limits

- The plugin runs on the machine that runs Orca. Agents on **SSH, WSL or paired-server** workspaces are not hooked
  for tool calls, and the gateway environment is added only for local workspaces.
- **Terminal agents only.** Orca runs every plugin hook at a point where it starts or writes to an agent in a
  terminal. An agent that Orca opens as a **chat** (the structured Chat UI, *Open agents as → Chat*) never reaches these hooks: not the launch, not the prompt (`orca orchestration send`, the chat box),
  not the tool calls. `orca terminal send` to a chat session is refused by Orca itself
  (`terminal_unsupported_for_agent_session`). Open the agent as a terminal (see below) or cover chat sessions with
  the agent's own TrustGuard plugin, which does work there (Orca's Claude chats load `~/.claude` hooks).
  **Bots** (Slack, Linear, GitHub) were not tested and should not be assumed covered.
- Tool hooks can only stop Claude Code. For every other agent Orca reports the call and ignores the reply.
- `agent.launch.before` finds the launch prompt in POSIX-shell command lines (`… -- '<prompt>'`, `-p`, `--prompt`,
  `--prefill`, and `<cmd> [options] '<prompt>'` for Cursor, Droid, Pi, OMP, CodeBuddy, OpenClaude and Command Code);
  PowerShell/cmd quoting and agents that receive the prompt after they start (those go through
  `agent.prompt.before`) are handled as described, anything else is not evaluated.
- Orca exposes workspace ids to `agent.launch.before` as `<project>::<path>` while `workspace.list` rows use other
  ids (Orca 1.4.304); the plugin matches on id and then on path.
- Orca plugins cannot be force-installed by an administrator (no MDM path for plugins); each user installs and
  approves the plugin.
- The plugin aborts an evaluation at 1700 ms (`timeoutMs`) because Orca stops waiting for a hook at 2 s. With the
  default `failMode: closed` a latency spike becomes a denial. Set `failMode` to `open` if availability matters more than enforcement.
- TrustGuard may rate-limit bursts (`429`). With the default fail-closed mode a rate-limited call is refused;
  raise the limit on the collector or set `failMode` to `open`.
- With the default `sessionScope: terminal`, the events that Orca reports with the same terminal id are one session,
  even if you restart the agent in that terminal. Multi-turn guard does not keep a prompt that it blocks itself, so
  that prompt does not count against the next ones. It does keep a prompt that only another detector blocks, and can
  then block later prompts in that terminal until its history expires (by default, up to 24 hours after the last prompt
  it kept). If that happens, open a new terminal or set `sessionScope` to `event`.

## Logging

`orca plugin logs neuraltrust.trustguard` (or `local.trustguard` for a development folder) prints one line per
hook: the hook, the agent, the verdict, the decision and the evaluate time in ms. Prompt, command and tool content
and keys are never logged.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `orca terminal send` reports `provider: unsupported` or says it cannot report delivery | No live agent in that terminal; the text went to a shell (the shell then prints `zsh: command not found: …`). Run `orca terminal list` and use the handle whose title is the agent (for example `✳ Claude Code`). |
| A test send lands in the terminal you typed the command in | `orca agent launch --agent claude --worktree path:<repo> --surface terminal` can start the agent in the current terminal. Send test prompts from a different terminal. |
| No `agent.*` lines in `orca plugin logs` | Orca older than 1.4.248 (no plugin hooks), the agent is a chat, or the prompt was typed by a person. |
| Prompts refused with `timeout` | TrustGuard took longer than `timeoutMs` and `failMode` is `closed`. Usually a transient spike; set `failMode: open` if availability matters more. |
| `agent.tool.after … -> block` but the agent kept the content | `agent.tool.after` is observe-only in Orca. Block tool results with the agent's own plugin. |

## Develop

```sh
npm ci                                  # installs ajv for the manifest check only
export ORCA_SRC=/path/to/stablyai-orca  # a checkout; only resources/plugins and docs/schemas/plugins are used
npm run check                           # validates orca-plugin.json against Orca's schema, then runs test/ (Node >= 22)
orca plugin dev load .                  # load the folder into a running Orca; re-run with --approve <fingerprint>
```

- `test/main.test.mjs` uses Orca's own plugin test kit with a mock host and a local mock of `/v1/evaluate`. No
  network access.
- `bench/real-eval.mjs` sends 20 cases (benign, injection, DLP, dangerous commands, tool results) to a real
  collector and prints verdicts and p50/p95/max latency against Orca's 2 s deadline:
  `TRUSTGUARD_API_KEY=tgk_… node bench/real-eval.mjs`.
- `e2e/run.sh` drives a real Orca (Linux AppImage under Xvfb) with a stub agent and either a mock TrustGuard
  (asserts every verdict path) or a real collector. See [`e2e/README.md`](e2e/README.md).

## Release

Releases are Git tags: set `version` in `orca-plugin.json` and `CHANGELOG.md`, tag the commit (`git tag -a vX.Y.Z -m vX.Y.Z`)
and push the tag; `orca plugin install` picks the newest `vX.Y.Z` tag. To list the plugin in Orca's directory, add
the `orca-plugin` topic to the repository (see Orca's
[plugin authoring guide](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)). CI
(`.github/workflows/ci.yml`) validates and tests every pull request and push to `main` against Orca `v1.4.304`
and, without blocking, against Orca `main`.

## License

Apache-2.0
