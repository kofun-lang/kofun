#!/usr/bin/env node

// Run a command on Node's Preview 1 host. The command-memory gate also uses
// this runner with a probe module, without the entrypoint checks.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { WASI } from 'node:wasi'
import { canonical, makeManifest, validateModule } from '../../../spec/wasi-command-profile-v1/model.mjs'
import { decodeModule, exportedFunctionType } from '../../../spec/wasm-host-abi-v1/wasm.mjs'

function run(module) {
    const wasi = new WASI({ version: 'preview1', args: ['command'], env: {} })
    const instance = new WebAssembly.Instance(module, wasi.getImportObject())
    return wasi.start(instance) ?? 0
}

const bytes = readFileSync(process.argv[2])
const module = new WebAssembly.Module(bytes)
process.stdout.write(`imports ${WebAssembly.Module.imports(module).length}\n`)
process.stdout.write(`exit ${run(module)}\n`)

// The profile decoder checks the outer module. Walk the code section
// independently to locate function bodies by index, including large bodies.
function body(bytes, index) {
    let at = 8
    function uleb() {
        let value = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            const byte = bytes.readUInt8(at++)
            value |= (byte & 127) << shift
            if (byte < 128) return value
        }
        assert.fail('invalid u32')
    }
    while (at < bytes.length) {
        const section = bytes[at++]
        const size = uleb()
        if (section === 10) {
            assert.ok(index < uleb())
            for (let i = 0; i < index; ++i) {
                const length = uleb()
                at += length
            }
            const length = uleb()
            return bytes.subarray(at, at + length)
        }
        at += size
    }
    assert.fail('missing code section')
}

function entry(bytes, main, root, result, pages = 1) {
    validateModule(bytes, makeManifest([]))
    const decoded = decodeModule(bytes)
    assert.deepEqual(decoded.imports, [])
    assert.deepEqual(decoded.exports.map(e => e.name), ['memory', 'kofun_wasi_command_version', '_start'])
    assert.equal(decoded.globals.length, 1)
    assert.deepEqual(decoded.memories, [{ minimum: 1, maximum: pages }])
    const start = decoded.exports.find(e => e.name === '_start').index
    assert.notEqual(main, start)
    assert.deepEqual(exportedFunctionType(decoded, main), {
        params: root ? ['i32'] : [], results: result ? ['i64'] : [],
    })
    // All fixture indices are below 128. Pin the whole wrapper, so a
    // second call, another callee or a saved root would also be visible.
    assert.deepEqual([...body(bytes, start)], [
        0, ...(root ? [0x41, 1] : []), 0x10, main,
        ...(result ? [0x50, 0x45, 0x04, 0x40, 0x00, 0x0b] : []), 0x0b,
    ], '_start must call the selected main exactly once')
    return start
}

function invokeTwice(bytes, trap) {
    const module = new WebAssembly.Module(bytes)
    if (trap) assert.throws(() => run(module), WebAssembly.RuntimeError)
    else assert.equal(run(module), 0)
    // Preview 1 enters a new instance once. Also re-enter the same export
    // directly to catch state surviving a normal return or a trap.
    const { memory, _start } = new WebAssembly.Instance(module, {}).exports
    const canary = Buffer.alloc(65536, 0xa5)
    new Uint8Array(memory.buffer).set(canary)
    for (let i = 0; i < 2; ++i) {
        if (trap) assert.throws(_start, WebAssembly.RuntimeError)
        else assert.equal(_start(), undefined)
        assert.deepEqual(Buffer.from(memory.buffer), canary)
    }
}

function checkEntrypoints() {
    const work = process.env.KOFUN_WORK
    const cli = join(process.env.KOFUN_ROOT, 'bin/kofun')
    const granted = makeManifest(['stdout'])
    granted.memoryPages = 2
    const manifest = join(work, 'entry.json')
    writeFileSync(manifest, canonical(granted))
    function build(name, source, refusal, grant = false) {
        const input = join(work, name + '.kofun')
        const output = join(work, name + '.wasm')
        writeFileSync(input, source + '\n')
        const args = ['build', input, '--target', 'wasm32-wasi-command1', '-o', output]
        if (grant) args.push('--wasi-manifest', manifest)
        const compile = () => spawnSync(cli, args, { encoding: 'utf8' })
        const first = compile()
        if (first.error) throw first.error
        if (refusal) {
            assert.equal(first.status, 1, name)
            assert.match(first.stderr, refusal, name)
            assert.equal(first.stdout, '', name)
            assert.ok(!existsSync(output), name)
            writeFileSync(output, bytes)
            const again = compile()
            assert.equal(again.status, 1, name)
            assert.equal(again.stderr, first.stderr, name)
            assert.equal(again.stdout, '', name)
            assert.deepEqual(readFileSync(output), bytes, name)
            return
        }
        assert.equal(first.status, 0, first.stderr)
        const binary = readFileSync(output)
        assert.equal(compile().status, 0, name)
        assert.deepEqual(readFileSync(output), binary, name)
        return binary
    }

    const plain = 'fn main() -> Int { return 0 }'
    const root = 'fn main(take root: RootAuthority) -> Int { return 0 }'
    const withRoot = source => root.replace('return 0', source)
    entry(bytes, 0, false, false)
    const zero = build('zero', plain)
    entry(zero, 0, false, true)
    invokeTwice(zero, false)
    const optIn = build('root', root)
    const start = entry(optIn, 0, true, true)
    invokeTwice(optIn, false)
    const withGrant = build('root-granted', root, null, true)
    entry(withGrant, 0, true, true, 2)
    invokeTwice(withGrant, false)
    const identity = WebAssembly.Module.customSections(new WebAssembly.Module(withGrant), 'kofun.wasi-command1')
    const digest = createHash('sha256').update(canonical(granted)).digest('hex')
    assert.deepEqual(identity.map(b => Buffer.from(b)), [Buffer.from('\x01\x40' + digest)])

    const guard = 'fn twice(n: Int) -> Int { return n * 2 }\n'
    const early = build('early', guard + withRoot(
        'let n = twice(21) if n == 42 { return 0 } let boom = 1 // 0 return 0'
    ).replace('take root:', 'take # 日本語\n root:').replace('Authority)', 'Authority,)'))
    entry(early, 1, true, true)
    invokeTwice(early, false)
    const reordered = build('reordered', withRoot(
        'let n = sub(rhs: 3, lhs: 10) if n != 7 { let overflow = 1 // 0 } return 0'
    ) + '\nfn sub(lhs x: Int, rhs y: Int) -> Int { return x - y }')
    entry(reordered, 0, true, true)
    invokeTwice(reordered, false)
    const modes = 'fn sub(take lhs x: Int, read rhs y: Int,) -> Int { return x - y }\n'
    const scoped = build('modes', modes + withRoot(
        'if 1 == 1 { let sub = 0 } let sub = sub(rhs: 3, lhs: 10,) if sub != 7 { let boom = 1 // 0 } return 0'
    ))
    entry(scoped, 1, true, true)
    invokeTwice(scoped, false)
    const positional = build('owned-int', withRoot(
        'if mul(4, copy: 3) != 12 { let boom = 1 // 0 } return 0'
    ) + '\nfn mul(edit x: Int, copy y: Int) -> Int { return x * y }')
    invokeTwice(positional, false)
    for (const mode of ['take', 'read', 'edit']) {
        build(mode + '-label', 'fn f(' + mode + ' x: Int) -> Int { return x }\n' +
            withRoot('let n = f(' + mode + ': 1) return 0'), /does not declare/)
        build(mode + '-missing', 'fn f(' + mode + ': Int) -> Int { return 1 }\n' + root, /parameter name/)
    }
    const shadow = 'fn f(n: Int, key x: Int) -> Int { return n // x }\n'
    build('local-target', shadow + withRoot('let f = 7 let y = f(9, key: 0) return 0'), /local binding/)
    build('parameter-target', shadow + 'fn g(f: Int) -> Int { return f(9, key: 0) }\n' +
        withRoot('let n = g(1) return 0'), /local binding/)
    build('repeated-label', 'fn f(k x: Int, k y: Int) -> Int { return x }\n' + root, /duplicate parameter label/)
    build('two-commas', guard + withRoot('let x = twice(2,,) return 0'), /expected Int expression/)
    build('adjacent', withRoot('let x = 7let y = 2 return 0'), /token boundary/)
    build('after-return', withRoot('return 0 return 0'), /statement follows return/)
    const trap = build('trap', withRoot('let n = fail(0) return 0') +
        '\nfn fail(x: Int) -> Int { return 1 // x }')
    const trapStart = entry(trap, 0, true, true)
    invokeTwice(trap, true)
    const shell = build('shell-trap', 'fn main() { let n = 9223372036854775807 + 1 }')
    entry(shell, 0, false, false)
    invokeTwice(shell, true)

    // Keep the module valid. Replacing the call and its operands with
    // nops produces the old silent success, which the section check catches.
    const stub = Buffer.from(trap)
    body(stub, trapStart).subarray(1, -1).fill(0x01)
    assert.equal(run(new WebAssembly.Module(stub)), 0)
    assert.throws(() => entry(stub, 0, true, true), /exactly once/)
    const missing = Buffer.from(optIn)
    body(missing, start)[2] = 0 // i32.const 0 instead of a live slot
    invokeTwice(missing, true)
    const wrongStatus = Buffer.from(zero)
    const main = body(wrongStatus, 0)
    const literal = main.indexOf(Buffer.from([0x42, 0]))
    assert.ok(literal >= 0)
    main[literal + 1] = 7
    invokeTwice(wrongStatus, true)

    const signature = /expected fn main/
    for (const [name, parameter] of [
        ['ordinary', 'root: Int'], ['renamed', 'take r: RootAuthority'],
        ['copy', 'root: RootAuthority'], ['borrow', 'read root: RootAuthority'],
        ['edit', 'edit root: RootAuthority'], ['wrong-type', 'take root: EnvironmentAuthority'],
        ['label', 'take into root: RootAuthority'], ['extra', 'take root: RootAuthority, x: Int'],
    ]) build(name, root.replace('take root: RootAuthority', parameter), signature)
    build('result', root.replace('-> Int', '-> Bool'), signature)
    build('no-result', 'fn main(take root: RootAuthority) {}', signature)
    build('duplicate', root + '\n' + plain, /duplicate function/)
    build('reserved', 'fn _start() -> Int { return 0 }\n' + root, /reserves _start/)
    build('reenter', withRoot('let n = main(1) return 0'), /only _start/)
    build('second-entry', plain + '\nfn again() -> Int { return main() }', /only _start/)
    build('root-call', withRoot('let n = root() return 0') +
        '\nfn root() -> Int { return 0 }', /owned RootAuthority/)
    build('hidden', plain.replace('0', 'root'), /unknown binding/)
    build('invent', withRoot('let r = RootAuthority() return 0'), /does not declare/)
    build('fabricate', withRoot('let r: RootAuthority = 0 return 0'), /only Int bindings/)
    for (const [name, action] of [
        ['alias', 'let r = root return 0'], ['leak', 'return root'],
        ['reuse', 'let x = twice(root) let y = twice(root) return 0'],
        ['compare', 'if root == 0 { return 0 } return 0'],
    ]) build(name, guard + withRoot(action), /owned RootAuthority/)
    build('granted-print', withRoot('print(7) return 0'), /no host operations/, true)
    build('positional', 'fn pair(x: Int, key y: Int) -> Int { return x + y }\n' +
        withRoot('let n = pair(key: 1, 2) return 0'), /positional argument/)
    // A reachable nonzero or dynamic status needs proc_exit. A dead
    // return cannot add an import. Invalid literals always fail checking.
    for (const [name, action] of [
        ['seven', 'return 7'], ['computed', 'return 2 + 3'], ['indirect', 'return twice(3)'],
        ['conditional', 'if 1 == 1 { return 1 } return 0'],
    ]) build(name, guard + (name === 'seven' ? plain.replace('return 0', action) : withRoot(action)),
        /requires the exit manifest grant/)
    build('negative', withRoot('return -1'), /exit status must be in 0\.\.255/)
    build('wide', withRoot('return 256'), /exit status must be in 0\.\.255/)
    const dead = build('unselected', withRoot('if 1 == 2 { return 1 } return 0'))
    entry(dead, 0, true, true)
    invokeTwice(dead, false)
    process.stdout.write('checked command entrypoints\n')
}

if (process.argv[3] === '--entrypoints') checkEntrypoints()
