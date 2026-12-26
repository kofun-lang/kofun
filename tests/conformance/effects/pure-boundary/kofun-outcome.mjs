// #1871. One compile through a Kofun half, printing its outcome.
//
// usage: node kofun-outcome.mjs ROOT COMPILER.kofun SOURCE.kofun WORK
//
// The gate's mutations rebuild the C half from an altered `compiler.c`. This is
// the same for the Kofun half: it runs an altered `compiler.kofun` under the
// canonical host driver, so a rule can be proved load-bearing in both halves.
import fs from 'node:fs'
import path from 'node:path'

const [root, compilerPath, source, work] = process.argv.slice(2)
if (!root || !compilerPath || !source || !work) {
  process.stderr.write('usage: node kofun-outcome.mjs ROOT COMPILER.kofun SOURCE.kofun WORK\n')
  process.exit(2)
}
const { loadCompiler, bytes, text } = await import(path.join(root, 'bootstrap/stage2/host-driver.mjs'))
let printed = ''
const compiler = loadCompiler({
  source: fs.readFileSync(compilerPath, 'utf8'),
  print: (value) => { printed += text(value) + '\n' },
  validate() { return '' },
})
fs.mkdirSync(work, { recursive: true })
const status = Number(compiler.compile_file(
  bytes(source),
  bytes(path.join(work, 'out.c')),
  bytes(path.join(work, 'out.ir')),
  bytes(path.join(work, 'out.tokens')),
))
process.stdout.write(printed)
process.exit(status)
