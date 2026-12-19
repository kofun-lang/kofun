// Exercise the production path, including the link step and the CLI's
// fallback policy. A negative result must leave no C or executable behind.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cases, rejected } from './programs.mjs'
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
