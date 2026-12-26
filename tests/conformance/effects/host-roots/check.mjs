// #1831. Every builtin is classified, and the classification is the root predicate.
//
// Three things must agree: the builtins the two halves of the Stage 2 pair can
// lower, the classification `spec/effects/host-roots-v1.tsv` records, and the
// root tables inside the compiler. A builtin added to the emitter without a row
// would otherwise be an unproved `pure` call, which is the defect #1831 closed.
//
// #1871. The same holds for members. A member is keyed `Receiver.member`, and
// the member tables of both halves (`member-builtins:begin/end`) are the list
// the compiler recognises. A member without a row, a member row without a
// member, or a `host` member of a value receiver is refused.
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

// #1871. A root may be a member (`Receiver.member`), so a name may carry a dot.
function markedTableC(source, marker, label) {
  const begin = source.indexOf(`/* ${marker}:begin */`)
  const end = source.indexOf(`/* ${marker}:end */`)
  assert.ok(begin !== -1 && end > begin, `C ${label} table markers not found`)
  return [...source.slice(begin, end).matchAll(/^\s*"([A-Za-z0-9_.]+)",$/gm)].map((m) => m[1])
}

function markedTableKofun(source, marker, label) {
  const begin = source.indexOf(`# ${marker}:begin`)
  const end = source.indexOf(`# ${marker}:end`)
  assert.ok(begin !== -1 && end > begin, `Kofun ${label} table markers not found`)
  return [...source.slice(begin, end).matchAll(/if index == (\d+) \{ return "([A-Za-z0-9_.]+)" \}/g)]
    .map((m, i) => { assert.equal(Number(m[1]), i, `Kofun ${label} indices must run from zero`); return m[2] })
}

const hostTableC = (source) => markedTableC(source, 'host-roots', 'host-root')
const hostTableKofun = (source) => markedTableKofun(source, 'host-roots', 'host-root')
const memberTableC = (source) => markedTableC(source, 'member-builtins', 'member')
const memberTableKofun = (source) => markedTableKofun(source, 'member-builtins', 'member')

// #1871. Receivers whose members are called on a value, not on a type name. The
// pure-fn scan charges a member by its receiver token, so a member of one of
// these cannot be a root in v1 (`spec/effects/pure-io-v1.md`, "Member builtins").
const valueReceivers = new Set(['Int'])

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
  const callNames = names.filter((name) => !name.includes('.'))
  const memberNames = names.filter((name) => name.includes('.'))
  for (const name of fromC) if (!callNames.includes(name)) failures.push(`unclassified builtin ${name}`)
  for (const name of callNames) if (!fromC.includes(name)) failures.push(`classification row names no builtin ${name}`)
  if ([...fromC].sort().join() !== [...fromKofun].sort().join()) failures.push('the two halves lower different builtins')
  // #1871. Members: the rows, the C table and the Kofun table are one list.
  const membersC = memberTableC(c)
  const membersKofun = memberTableKofun(kofun)
  for (const name of membersC) if (!memberNames.includes(name)) failures.push(`unclassified member ${name}`)
  for (const name of memberNames) if (!membersC.includes(name)) failures.push(`classification row names no member ${name}`)
  if (membersC.join() !== membersKofun.join()) failures.push('the two halves recognise different members')
  for (const row of table) {
    if (row.kind === 'host' && row.name.includes('.') && valueReceivers.has(row.name.split('.')[0])) {
      failures.push(`host member ${row.name} has a value receiver`)
    }
  }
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
const count = rows(classification).filter((row) => !row.name.includes('.')).length
const memberCount = rows(classification).filter((row) => row.name.includes('.')).length
const hosts = rows(classification).filter((row) => row.kind === 'host').length
console.log(`PASS: ${count} builtins and ${memberCount} members classified, ${hosts} host roots, both halves agree`)

// Each rule is load-bearing: an altered input must fail for the stated reason.
const mutations = [
  ['a row is removed', classification.replace(/^stage2_bytes_len\t.*\n/m, ''), c, kofun, 'unclassified builtin stage2_bytes_len'],
  ['a row names no builtin', `${classification}ghost\tlocal\tmutation\n`, c, kofun, 'names no builtin ghost'],
  ['a builtin is added to the C table', classification, c.replace('{"args", 0},', '{"args", 0},\n        {"stage2_ghost", 0},'), kofun, 'unclassified builtin stage2_ghost'],
  ['a root is dropped from the C table', classification, c.replace('    "stage2_same_file",\n};', '};'), kofun, 'the C root table differs'],
  ['a root is dropped from the Kofun table', classification, c, kofun.replace('    if index == 11 { return "stage2_same_file" }\n', ''), 'the Kofun root table differs'],
  ['a host row becomes local', classification.replace('write_text\thost', 'write_text\tlocal'), c, kofun, 'the C root table differs'],
  // #1871. The member rules.
  ['a member row is removed', classification.replace(/^Decimal\.parse\t.*\n/m, ''), c, kofun, 'unclassified member Decimal.parse'],
  ['a member row names no member', `${classification}Decimal.ghost\tlocal\tmutation\n`, c, kofun, 'names no member Decimal.ghost'],
  ['a member is added to the C table', classification, c.replace('    "Fixed.clone",\n};', '    "Fixed.clone",\n    "Fixed.ghost",\n};'), kofun, 'unclassified member Fixed.ghost'],
  ['a member is dropped from the Kofun table', classification, c, kofun.replace(/^    if index == 18 \{ return "Fixed\.clone" \}\n/m, ''), 'recognise different members'],
  ['a value-receiver member becomes host', classification.replace('Int.shl\tlocal', 'Int.shl\thost'), c, kofun, 'host member Int.shl has a value receiver'],
  ['a static member becomes host without a root entry', classification.replace('Decimal.parse\tlocal', 'Decimal.parse\thost'), c, kofun, 'the C root table differs'],
]
for (const [label, alteredClass, alteredC, alteredKofun, expected] of mutations) {
  const failures = check(alteredClass, alteredC, alteredKofun)
  assert.ok(failures.some((failure) => failure.includes(expected)), `${label}: expected "${expected}", got ${JSON.stringify(failures)}`)
}
console.log(`PASS: ${mutations.length} mutations refused`)
