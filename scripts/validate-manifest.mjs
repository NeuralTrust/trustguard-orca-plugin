// Validates orca-plugin.json against Orca's published manifest schema (docs/schemas/plugins/orca-plugin.v2.schema.json
// in stablyai/orca). Set ORCA_SRC to a checkout of that repository.
import Ajv from 'ajv/dist/2020.js'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = process.env.ORCA_SRC
const schemaPath = src && join(src, 'docs/schemas/plugins/orca-plugin.v2.schema.json')
if (!schemaPath || !existsSync(schemaPath)) {
  console.error('Set ORCA_SRC to a checkout of stablyai/orca (needs docs/schemas/plugins/orca-plugin.v2.schema.json).')
  process.exit(2)
}
const validate = new Ajv({ strict: false, allErrors: true }).compile(JSON.parse(readFileSync(schemaPath, 'utf8')))
const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
if (!validate(manifest)) {
  console.error(JSON.stringify(validate.errors, null, 2))
  process.exit(1)
}
console.log(`orca-plugin.json is valid (${manifest.id} ${manifest.version})`)
