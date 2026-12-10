// Runs test/*.test.mjs with Orca's own plugin test kit (`orca/testing`), which ships inside the Orca repository
// (resources/plugins/declarative). Point ORCA_SRC at a checkout of https://github.com/stablyai/orca
// (only resources/plugins and docs/schemas/plugins are needed; CI uses a sparse checkout of a pinned tag).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const src = process.env.ORCA_SRC
const register = src && join(src, 'resources/plugins/declarative/orca-test-register.mjs')
if (!register || !existsSync(register)) {
  console.error('Set ORCA_SRC to a checkout of stablyai/orca (needs resources/plugins/declarative/orca-test-register.mjs).')
  process.exit(2)
}
const r = spawnSync(process.execPath, ['--import', register, '--test', '--test-reporter=spec', '--test-timeout=20000', 'test/main.test.mjs'], { stdio: 'inherit' })
process.exit(r.status ?? 1)
