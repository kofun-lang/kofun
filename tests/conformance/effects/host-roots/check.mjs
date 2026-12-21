// #1831. Every builtin is classified, and the classification is the root predicate.
//
// Three things must agree: the builtins the two halves of the Stage 2 pair can
// lower, the classification `spec/effects/host-roots-v1.tsv` records, and the
// root tables inside the compiler. A builtin added to the emitter without a row
// would otherwise be an unproved `pure` call, which is the defect #1831 closed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(root, path), 'utf8')

function rows(text) {
  return text.split('\n').filter((line) => line !== '' && !line.startsWith('#')).map((line) => {
    const fields = line.split('\t')
    assert.equal(fields.length, 3, `malformed row: ${line}`)
    return { name: fields[0], kind: fields[1], basis: fields[2] }
  })
}

function builtinsC(source) {
  const start = source.indexOf('{"args", 0},')
  assert.notEqual(start, -1, 'C builtin table not found')
  const end = source.indexOf('};', start)
  return [...source.slice(start, end).matchAll(/\{"([a-z0-9_]+)", \d\}/g)].map((m) => m[1]).concat('print')
}

function builtinsKofun(source) {
  const start = source.indexOf('fn builtin_arity(name: Text) -> Int {')
  assert.notEqual(start, -1, 'Kofun builtin function not found')
  const end = source.indexOf('\nfn ', start + 10)
  return [...source.slice(start, end).matchAll(/name == "([a-z0-9_]+)"/g)].map((m) => m[1]).concat('print')
}

function hostTableC(source) {
  const begin = source.indexOf('/* host-roots:begin */')
  const end = source.indexOf('/* host-roots:end */')
  assert.ok(begin !== -1 && end > begin, 'C host-root table markers not found')
  return [...source.slice(begin, end).matchAll(/^\s*"([a-z0-9_]+)",$/gm)].map((m) => m[1])
}

function hostTableKofun(source) {
  const begin = source.indexOf('# host-roots:begin')
  const end = source.indexOf('# host-roots:end')
  assert.ok(begin !== -1 && end > begin, 'Kofun host-root table markers not found')
  return [...source.slice(begin, end).matchAll(/if index == (\d+) \{ return "([a-z0-9_]+)" \}/g)]
    .map((m, i) => { assert.equal(Number(m[1]), i, 'Kofun host-root indices must run from zero'); return m[2] })
}

// `check(classification, c, kofun)` returns the failures, so a mutation can ask
// for the same verdict on altered inputs.
export function check(classification, c, kofun) {
  const failures = []
  const table = rows(classification)
  const names = table.map((row) => row.name)
  const kinds = new Set(table.map((row) => row.kind))
  if (names.length !== new Set(names).size) failures.push('a classification row is duplicated')
  for (const kind of kinds) if (kind !== 'host' && kind !== 'local') failures.push(`unknown class ${kind}`)
  const fromC = builtinsC(c)
  const fromKofun = builtinsKofun(kofun)
  for (const name of fromC) if (!names.includes(name)) failures.push(`unclassified builtin ${name}`)
  for (const name of names) if (!fromC.includes(name)) failures.push(`classification row names no builtin ${name}`)
  if ([...fromC].sort().join() !== [...fromKofun].sort().join()) failures.push('the two halves lower different builtins')
  const hosts = table.filter((row) => row.kind === 'host').map((row) => row.name)
  if (hosts[0] !== 'print') failures.push('print must be the first host root')
  if (hostTableC(c).join() !== hosts.join()) failures.push('the C root table differs from the host rows')
  if (hostTableKofun(kofun).join() !== hosts.join()) failures.push('the Kofun root table differs from the host rows')
  if (table.some((row) => row.basis.length === 0)) failures.push('a row has no basis')
  return failures
}

const classification = read('spec/effects/host-roots-v1.tsv')
const c = read('bootstrap/stage2/compiler.c')
const kofun = read('bootstrap/stage2/compiler.kofun')
assert.deepEqual(check(classification, c, kofun), [], 'host roots')
const count = rows(classification).length
const hosts = rows(classification).filter((row) => row.kind === 'host').length
console.log(`PASS: ${count} builtins classified, ${hosts} host roots, both halves agree`)

// Each rule is load-bearing: an altered input must fail for the stated reason.
const mutations = [
  ['a row is removed', classification.replace(/^stage2_bytes_len\t.*\n/m, ''), c, kofun, 'unclassified builtin stage2_bytes_len'],
  ['a row names no builtin', `${classification}ghost\tlocal\tmutation\n`, c, kofun, 'names no builtin ghost'],
  ['a builtin is added to the C table', classification, c.replace('{"args", 0},', '{"args", 0},\n        {"stage2_ghost", 0},'), kofun, 'unclassified builtin stage2_ghost'],
  ['a root is dropped from the C table', classification, c.replace('    "stage2_same_file",\n};', '};'), kofun, 'the C root table differs'],
  ['a root is dropped from the Kofun table', classification, c, kofun.replace('    if index == 11 { return "stage2_same_file" }\n', ''), 'the Kofun root table differs'],
  ['a host row becomes local', classification.replace('write_text\thost', 'write_text\tlocal'), c, kofun, 'the C root table differs'],
]
for (const [label, alteredClass, alteredC, alteredKofun, expected] of mutations) {
  const failures = check(alteredClass, alteredC, alteredKofun)
  assert.ok(failures.some((failure) => failure.includes(expected)), `${label}: expected "${expected}", got ${JSON.stringify(failures)}`)
}
console.log(`PASS: ${mutations.length} mutations refused`)
