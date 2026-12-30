# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

## 0.2.1 — 2026-12-30

- The TrustGate LLM application URL works with or without the final `/v1` that the console shows. With it, Claude Code
  called `/v1/v1/messages` and got a 404.
- The key panel is no longer marked as a draft: it was checked by hand in Orca on macOS with both keys, and has tests.
- `agent.launch.before`: also evaluates the launch prompt of agents that Orca starts as `<cmd> [options] '<prompt>'`
  with no `--` (Cursor, Droid, Pi, OMP, CodeBuddy, OpenClaude, Command Code) and `--prefill` drafts.
- A refused action shows TrustGuard's reason (`TrustGuard blocked this action: <reason>`) instead of the detection
  type or the control's name, and a refused `ask` says that Orca has no approval dialog. Decisions do not change.

## 0.2.0 — 2026-12-24

- `sessionScope` now defaults to `terminal`: the `session_id` is the Orca terminal id, so TrustGuard controls that look
  at earlier events see the whole terminal. Installations that never changed the setting move to it; a saved `event`
  is kept.
- `askAction` now defaults to `allow`: Orca cannot ask, and a policy set to Ask is not one set to Block. A saved `deny` is
  kept. A mask that comes with an Ask is applied, or the action refused where it cannot be.
- With `sessionScope: event`, or when Orca reports no terminal id, no `session_id` is sent. It used to be a random
  `orca-<uuid>` per event, and `launch` for a launch without a terminal id under `terminal`.

## 0.1.1 — 2026-12-10

- Add catalog icon and cover (`assets/icon.png`, `assets/cover.png`) for the Orca community catalog.

## 0.1.0 — 2026-12-10

Initial version. Tested with Orca 1.4.304 (Linux).

- Evaluates through the TrustSensor endpoint agent's local broker where it serves the hook, with no collector key;
  falls back to the key where the agent is absent or does not serve it, and applies `failMode` when the agent cannot
  evaluate. New `broker` setting (`auto`, `off`).
- Documented that agents opened as chats are not hooked by Orca, and how to open them as terminals.
- Docs: coverage example with five agents, chat mode, fail-closed timeout behaviour, and troubleshooting.
- `agent.prompt.before`: evaluates text Orca sends to a running agent (`orca terminal send`, orchestration
  dispatches, task prompts) as an LLM input. `block` refuses the send; `transform` submits the masked text;
  `ask` follows the **When the verdict is Ask** setting (deny by default).
- `agent.launch.before`: evaluates the launch prompt that Orca puts on the agent's command line (Orca does not
  run `agent.prompt.before` for it) and refuses the launch on `block`. Optionally routes Claude Code and Gemini
  CLI model traffic through a TrustGate LLM application (local workspaces only).
- `agent.tool.before` / `agent.tool.after` (off by default): evaluate tool calls and results. Only Claude Code
  waits for the answer, so only Claude Code tool calls can be blocked.
- Fail-closed by default: a timeout, network error, `429`, `5xx` or unparsable answer refuses the action.
  Configurable to fail-open.
- One `session_id` per evaluated prompt or event by default; optionally one per Orca terminal.
- Default TrustGuard origin `https://trustguard.neuraltrust.ai`.
