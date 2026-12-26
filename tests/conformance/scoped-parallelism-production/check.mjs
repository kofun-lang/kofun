// Run the real adapters. A supported row, a refusal and a missing executor
// are three different observations, even when the shared runner exits zero.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const name = 'scoped-parallelism-production'
const corpus = 'tests/conformance/' + name
const matrix = 'tests/conformance/capabilities.tsv'
const adapters = 'tests/conformance/backends'
const read = file => readFileSync(join(root, file), 'utf8')
const supported = ['c11-stage2', 'native-aarch64', 'native-x86_64']
const refusals = new Map([['c11-stage1', 'EA103'], ['wasm32-node', 'EWASM001']])
const positive = ['cancellation', 'drain', 'field_edits', 'join_and_take', 'panic_precedence']
const rejected = new Map([
    ['reject_after_take', 'E2S186'], ['reject_capture_conflict', 'E2S183'], ['reject_double_join', 'E2S188'],
    ['reject_field_overlap', 'E2S183'], ['reject_record_read', 'E2S185'],
])
const task = 'task ' + name

function checkPublication(claim, rows) {
    const targets = rows.filter(row => row[2] === 'supported').map(row => row[0]).sort()
    assert.deepEqual(targets, supported)
    assert.deepEqual(rows.filter(row => row[2] === 'unsupported').map(row => row[0]).sort(), [...refusals.keys()])
    assert.equal(claim.state, 'checkpoint')
    // The release manifest represents C11 Stage 2 by two existing tags.
    assert.deepEqual(claim.targets, targets.flatMap(t => t === 'c11-stage2' ? ['c11', 'stage2'] : [t]).sort())
    assert.ok(claim.public_status.includes('Lexical Int tasks'))
    assert.ok(claim.public_status.includes('disjoint edits of Int fields in flat records'))
    assert.ok(claim.public_status.includes('Slice edits remain analysis-only'))
    assert.ok(claim.public_status.includes('This gate does not test `wasm32-hostabi1`'))
    assert.equal(claim.positive_gate.command, task)
    assert.equal(claim.reproduction.command, task)
    assert.deepEqual(claim.reproduction.prerequisites, ['cc', 'node', 'qemu-aarch64'])
    assert.equal(claim.performance.classification, 'none')
    assert.equal(claim.negative_boundary.evidence, matrix)
    assert.deepEqual(claim.safety, {
        classification: 'memory-safety', threat_model: 'docs/MEMORY_MODEL.md',
        negative_test: corpus + '/reject_capture_conflict.kofun',
    })
    for (const [backend, code] of refusals) {
        assert.ok(claim.negative_boundary.observation.includes(code + ' from ' + backend))
        assert.ok(rows.find(row => row[0] === backend)[4].includes(code))
    }
}

function requireExecution(log) {
    const lines = new Set(log.split('\n'))
    for (const backend of supported) {
        for (const entry of positive)
            assert.ok(lines.has('PASS [' + backend + '] ' + join(root, corpus, entry + '.kofun')),
                backend + ' must execute ' + entry + ' (build-only or missing executor)')
        for (const entry of rejected.keys())
            assert.ok(lines.has('REJECT PASS [' + backend + '] ' + join(root, corpus, entry + '.kofun')),
                backend + ' must reject ' + entry + ' without an artifact')
    }
}

function shell(args, env) {
    const result = spawnSync('sh', args, {cwd: root, encoding: 'utf8', env: {...process.env, ...env}})
    if (result.error) throw result.error
    assert.equal(result.signal, null)
    return result
}

function run(manifest, directory = join(root, adapters)) {
    return shell(['tests/conformance/run.sh', corpus], {
        KOFUN_CONFORMANCE_BACKENDS: directory,
        KOFUN_CONFORMANCE_CORPORA: join(root, 'tests/conformance'),
        KOFUN_CONFORMANCE_CAPABILITIES: manifest,
    })
}

const table = read(matrix).trimEnd().split('\n').map(line => line.split('\t'))
const rows = table.filter(row => row[1] === name)
const claims = JSON.parse(read('release/claims.json')).claims.filter(c => c.id === 'scoped-parallelism-v1')
assert.equal(claims.length, 1)
const [claim] = claims
checkPublication(claim, rows)
for (const mutate of [
    c => c.targets.push('wasm32'),
    c => c.targets.pop(),
    c => { c.public_status = c.public_status.replace('Int fields in flat records', 'all record fields') },
    c => { c.public_status = c.public_status.replace('analysis-only', 'supported') },
    c => { c.negative_boundary.observation = c.negative_boundary.observation.replace('EA103', 'EWASM001') },
    c => { c.positive_gate.command = 'task scoped-parallelism' },
    c => { c.safety.negative_test = corpus + '/drain.kofun' },
]) {
    const copy = structuredClone(claim)
    mutate(copy)
    assert.throws(() => checkPublication(copy, rows), assert.AssertionError)
}
assert.match(read('stdlib/capabilities.tsv'), /^concurrency\tportable\tplanned\t[^\n]*#1167\b/m)
const result = run(join(root, matrix))
process.stdout.write(result.stdout)
assert.equal(result.status, 0, result.stderr)
requireExecution(result.stdout)
const builtOnly = result.stdout.replace('PASS [native-aarch64] ' + join(root, corpus, 'drain.kofun'),
    'BUILD PASS [native-aarch64] ' + join(root, corpus, 'drain.kofun'))
assert.throws(() => requireExecution(builtOnly), /native-aarch64 must execute drain/)

const work = mkdtempSync(join(tmpdir(), 'kofun-scoped-support-'))
// A generic rejection can also be a parse error. Check the actual diagnostic
// through each adapter, independently of the shared runner's success line.
function checkRefusal(backend, entry, code) {
    const out = join(work, backend + '-' + entry)
    const input = join(root, corpus, entry + '.kofun')
    const result = shell(['-c', `
        set -eu
        . "$1"
        if command -v backend_check_available >/dev/null; then backend_check_available; fi
        mkdir "$3"
        backend_compile "$2" "$3/program" "$3"
    `, 'check', join(root, adapters, backend + '.sh'), input, out], {
        KOFUN_ROOT: root, KOFUN_CONFORMANCE_STAGE1_WORK: join(work, 'stage1'),
    })
    const log = result.stdout + result.stderr
    assert.equal(result.status, backend === 'c11-stage1' ? 125 : 1, log)
    assert.ok(log.includes('error[' + code + ']'), backend + ' ' + entry + ' expected ' + code + ': ' + log)
    assert.deepEqual(readdirSync(out).filter(file => file.startsWith('program')), [])
}

try {
    for (const backend of supported)
        for (const [entry, code] of rejected) checkRefusal(backend, entry, code)

    for (const [backend, code] of refusals) {
        checkRefusal(backend, 'cancellation', code)
        // Isolate the mutated adapter so another backend cannot cause its failure.
        const directory = join(work, backend)
        mkdirSync(directory)
        copyFileSync(join(root, adapters, backend + '.sh'), join(directory, backend + '.sh'))
        const altered = table.filter((row, i) => i === 0 || row[0] === backend)
            .map(row => row[1] === name ? [backend, name, 'supported', 'tests/conformance/run.sh', '-'] : row)
        const file = join(work, backend + '.tsv')
        writeFileSync(file, altered.map(row => row.join('\t')).join('\n') + '\n')
        const lied = run(file, directory)
        assert.equal(lied.status, 1, lied.stdout + lied.stderr)
        assert.ok(lied.stdout.includes('FAIL [' + backend + '] ' + join(root, corpus, 'cancellation.kofun')), lied.stdout)
        assert.ok(lied.stdout.includes('error[' + code + ']'), lied.stdout)
        console.log('PASS: ' + backend + ' refused with ' + code + ', no artifact, false support caught')
    }
} finally {
    rmSync(work, {recursive: true, force: true})
}
console.log('PASS: ' + positive.length + ' executions and ' + rejected.size + ' named refusals per supported backend, build-only and claim mutations caught')
