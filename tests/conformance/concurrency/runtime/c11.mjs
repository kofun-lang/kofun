// Exercise the production path, including the link step and the CLI's
// fallback policy. A negative result must leave no C or executable behind.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cases, rejected } from './programs.mjs'
import { view } from '../ownership/normalize.mjs'
import { bytes, loadCompiler, text } from '../../../../bootstrap/stage2/host-driver.mjs'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'kofun-scoped-c11-'))
function run(file, ...args) {
    const result = spawnSync(file, args, {encoding: 'utf8', timeout: 90000})
    if (result.error) throw result.error
    assert.equal(result.signal, null, file + ' ' + args.join(' '))
    return [result.status, result.stdout, result.stderr]
}
const cli = join(root, 'bin/kofun')
function build(name, source) {
    const input = join(work, name + '.kofun')
    const binary = join(work, name)
    const c = binary + '.c'
    writeFileSync(input, source)
    const result = run(cli, 'build', input, '--emit-c', c, '-o', binary)
    return {input, binary, c, result}
}

// Feed the very same inputs to the ownership checker. It locates a capture at
// the call, whereas the executable parser points at the conflicting argument.
function checkOwnership(name, edits, code, reads = []) {
    const input = join(work, name + '.kofun')
    const output = join(work, name + '.ownership.json')
    const [status, stdout, stderr] = run(process.env.KOFUN_STAGE2_COMPILER,
        '--check-scoped-ownership', input, output, 'src/ownership.kofun')
    assert.equal(status, code ? 1 : 0, name + ': ' + stdout)
    assert.equal(stderr, '', name)
    const report = JSON.parse(readFileSync(output, 'utf8'))
    assert.equal(report.scopes.length, 1, name)
    const [scope] = report.scopes
    assert.equal(scope.decision.status, code ? 'rejected' : 'accepted', name)
    assert.deepEqual(scope.decision.diagnostics.map(d => d.compiler_code), code ? [code] : [], name)
    const names = new Map(scope.names.map(entry => [entry.id, entry.display.text]))
    const { captures, parent } = view(scope.model_input.scope, { rename: id => names.get(id) })
    assert.deepEqual(Object.values(captures), edits.map(place => ['edit ' + place]), name)
    assert.deepEqual(parent, reads.map(place => 'read ' + place), name)
}

// A whole-record copy back can appear correct on a lucky schedule. Each
// worker must touch only its own slot, regardless of the order of execution.
function checkFieldWorkers(name, emitted) {
    const workers = [...emitted.matchAll(/\bKofunParOutcome\s+\w+\s*\([^)]*\)\s*\{([^{}]*)}/g)]
    assert.equal(workers.length, 2, name)
    const slots = workers.map(([, body]) => {
        const base = body.match(/\b(\w+)\s*=\s*\w+\s*->\s*slots\s*;/)
        assert.ok(base, name + ': missing worker slots')
        const accesses = [...body.matchAll(/\b(\w+)\s*\[\s*(\d+)\s*\]\s*(=(?!=))?/g)]
            .filter(match => match[1] === base[1])
        assert.ok(accesses.some(match => !match[3]), name + ': missing field read')
        assert.ok(accesses.some(match => match[3]), name + ': missing field write')
        const indices = new Set(accesses.map(match => match[2]))
        assert.equal(indices.size, 1, name + ': worker accessed a sibling')
        return accesses[0][2]
    })
    assert.notEqual(slots[0], slots[1], name)
    assert.equal([...emitted.matchAll(/\bscoped_join\s*\(/g)].length, name === 'joined-field' ? 1 : 0, name)
}

try {
    // The executable parser is part of the compiler's own input. Catch an
    // unsupported helper signature before the much longer self-compile.
    const source = readFileSync(join(root, 'bootstrap/stage2/compiler.kofun'), 'utf8')
    const start = source.indexOf('fn spx_letter(')
    const end = source.indexOf('fn lower_scoped_program(', start)
    assert.ok(start >= 0 && end > start)
    const compiler = loadCompiler({ source })
    const parser = source.slice(start, end)
    assert.equal(text(compiler.validate_list_int_annotations(bytes(parser))), 'ok')
    const unsupported = parser.replace('fn spx_letter(c: Text)', 'fn spx_letter(c: List[Text])')
    assert.match(text(compiler.validate_list_int_annotations(bytes(unsupported))), /^error\[E2S157\]/)
    const fields = ['-1', 'panic|2:a\n|b', '']
    const frame = compiler.spx_result(...fields.map(bytes))
    assert.deepEqual(fields.map((_, i) => text(compiler.spx_field(frame, BigInt(i)))), fields)

    for (const [name, source, stdout, stderr = ''] of cases) {
        const {input, binary, c, result} = build(name, source)
        assert.deepEqual(result, [0, binary + '\n', ''], name)
        assert.deepEqual(run(cli, 'check', input), [0, 'ok: ' + input + '\n', ''], name)
        const emitted = readFileSync(c, 'utf8')
        assert.match(emitted, /kofun_par_scope_enter\(/)
        assert.match(emitted, /scoped_spawn\(/)
        assert.match(emitted, /scoped_finish\(/)
        if (name === 'distinct-fields' || name === 'joined-field') checkFieldWorkers(name, emitted)
        for (let n = 0; n < (name === 'panic-precedence' ? 100 : 1); ++n) {
            assert.deepEqual(run(binary), [stderr ? 1 : 0, stdout, stderr], name)
        }
    }
    for (const [name, source, code, reason, byte] of rejected) {
        const {binary, c, result} = build(name, source)
        assert.deepEqual(result, [1, '', 'error[' + code + ']: ' + reason + ' at byte ' + byte + '\n'], name)
        assert.equal(existsSync(binary), false, name)
        assert.equal(existsSync(c), false, name)
    }
    checkOwnership('distinct-fields', ['pair.left', 'pair.right'])
    checkOwnership('one-field', ['pair.left'])
    checkOwnership('joined-field', ['pair.left', 'pair.right'])
    checkOwnership('read-after-field-join', ['pair.left', 'pair.right'], undefined, ['pair.left'])
    const initializerReads = ['pair.left', 'other.left', 'other.right']
    checkOwnership('field-initializer-after-join', ['pair.left', 'pair.right'], undefined, initializerReads)
    checkOwnership('field-initializer-before-join', ['pair.left', 'pair.right'], 'E2S185', initializerReads)
    checkOwnership('mode-as-record-name', ['edit.left', 'edit.right'])
    checkOwnership('helper-in-initializer', ['pair.left'])
    checkOwnership('separate-records', ['pair.left', 'other.left'])
    checkOwnership('same-field', ['pair.left', 'pair.left'], 'E2S183')
    checkOwnership('parent-whole-record', ['pair.left'], 'E2S185', ['pair'])
    // The ownership view ranks the three distinct bounds 0, 4 and 8.
    checkOwnership('disjoint-slices', ['items[0..1]', 'items[1..2]'])
    const pair = run(process.execPath, join(root, 'tests/conformance/core-text-io/pair.mjs'),
        process.env.KOFUN_STAGE2_COMPILER, join(work, 'pair'),
        ...[...cases, ...rejected].map(([name]) => join(work, name + '.kofun')))
    assert.equal(pair[0], 0, pair[1] + pair[2])
    const plain = build('plain', 'fn main() -> Int {\n    # par |s| { }\n    print("par |s| { }")\n    return 0\n}\n')
    assert.equal(plain.result[0], 0, plain.result[2])
    assert.doesNotMatch(readFileSync(plain.c, 'utf8'), /scoped_execution|kofun_par_|pthread/)
    assert.deepEqual(run(plain.binary), [0, 'par |s| { }\n', ''])
    console.log('PASS: scoped C11 executes ' + cases.length + ' programs and refuses ' +
                rejected.length + ' before emission, including exact diagnostic offsets')
} finally {
    rmSync(work, {recursive: true, force: true})
}
