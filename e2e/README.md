# End-to-end test in a real Orca

`run.sh` starts a real Orca (the Linux AppImage, extracted, under Xvfb with a private keyring), loads this plugin as
a development plugin, launches a **stub Claude Code** (`claude`: no model, no login) in a worktree, and drives the
hooks through Orca's own CLI:

- prompts: `orca terminal send` → `agent.prompt.before`; the launch prompt → `agent.launch.before`;
- tool calls: the stub feeds Claude-format `PreToolUse` / `PostToolUse` events to Orca's **real**
  `~/.orca/agent-hooks/claude-hook.sh`, which is what makes Orca call `agent.tool.before` / `.after` and return
  Claude's `permissionDecision`.

```sh
chmod +x orca-linux.AppImage && ./orca-linux.AppImage --appimage-extract     # -> ./squashfs-root

# mock TrustGuard (mock-trustguard.mjs): asserts block / ask / transform / allow, fail-closed / fail-open, session ids
ORCA_APPDIR=$PWD/squashfs-root e2e/run.sh

# real TrustGuard: prints the verdicts your collector's policy returns (key from the variable named by E2E_KEY_VAR)
ORCA_APPDIR=$PWD/squashfs-root E2E_BACKEND=real TRUSTGUARD_API_KEY=tgk_… E2E_PAUSE=3 e2e/run.sh
```

Needs bash, node ≥ 22, git, python3, `xvfb-run`, `dbus-run-session`, `gnome-keyring-daemon`. State lives in
`.e2e/` (git-ignored; override with `E2E_DIR`). Telemetry is disabled for the run (`ORCA_TELEMETRY_DISABLED=1`).
In real mode the stored key is overwritten with a placeholder on exit. The stub only imitates the agent: it is not a
test of Claude Code itself.
