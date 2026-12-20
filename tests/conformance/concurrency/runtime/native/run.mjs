/*
 * RFC-0003 through the public native compiler. Each case checks observable
 * output at the barrier. No order is assumed between simultaneous writers.
 */
import assert from 'node:assert/strict'
import { cases, rejected } from '../programs.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'kofun-native-scoped-'))
const command = (argv) => {
    const result = spawnSync(argv[0], argv.slice(1), {
        encoding: 'utf8', timeout: 30000,
        env: { ...process.env, KOFUN_NATIVE_BUILD_DIR: join(work, 'compiler') },
    })
    if (result.error) throw result.error
    assert.equal(result.signal, null, `${argv.join(' ')}: ${result.signal}`)
    return result
}

function runner(arch) {
    if (process.platform === 'linux' && process.arch === (arch === 'aarch64' ? 'arm64' : 'x64')) return []
    const supplied = process.env[`QEMU_${arch.toUpperCase()}`]
    if (supplied) return [supplied]
    for (const executable of [`qemu-${arch}`, `qemu-${arch}-static`]) {
        if (spawnSync(executable, ['--version']).status === 0) return [executable]
    }
    return null
}

// The loader rounds each mapping to host pages. Distinct byte ranges can
// still share a page, replacing executable code with the worker stacks.
function checkMappings(elf, context) {
    const first = Number(elf.readBigUInt64LE(32))
    const stride = elf.readUInt16LE(54)
    assert.equal(elf.readUInt16LE(56), 2, context)
    const segments = [first, first + stride].map((at, i) => {
        assert.equal(elf.readUInt32LE(at), 1, context) // PT_LOAD
        assert.equal(elf.readUInt32LE(at + 4), i ? 6 : 5, context) // RW or RX
        const offset = elf.readBigUInt64LE(at + 8)
        const start = elf.readBigUInt64LE(at + 16)
        const size = elf.readBigUInt64LE(at + 40)
        const align = elf.readBigUInt64LE(at + 48)
        assert.equal(align, 65536n, context)
        assert.equal(offset % align, start % align, context)
        return { start, end: start + size }
    })
    const [code, data] = segments
    for (const page of [4096n, 16384n, 65536n]) {
        assert.ok((code.end + page - 1n) / page <= data.start / page,
            `${context}: RX and RW mappings overlap on ${page}-byte pages`)
    }
}

function build(arch, name, source) {
    const input = join(work, name + '.kofun')
    const output = join(work, name + '-' + arch)
    writeFileSync(input, source)
    const result = command([join(root, 'bin/kofun'), 'build', input, '--target', arch + '-linux', '-o', output])
    return { output, result }
}

try {
    for (const arch of ['x86_64', 'aarch64']) {
        const run = runner(arch)
        for (const [name, source, stdout, stderr = ''] of cases) {
            const { output, result } = build(arch, name, source)
            const context = `${arch} ${name}`
            assert.equal(result.status, 0, context + ': ' + result.stderr)
            assert.equal(result.stderr, '', context)
            const elf = readFileSync(output)
            assert.equal(elf.readUInt32BE(0), 0x7f454c46, context)
            assert.equal(elf.readUInt16LE(18), arch === 'x86_64' ? 62 : 183, context)
            checkMappings(elf, context)
            if (run === null) continue
            for (let i = 0; i < (name === 'panic-precedence' ? 20 : 1); ++i) {
                const observed = command([...run, output])
                assert.equal(observed.status, stderr ? 1 : 0, context + ': ' + observed.stderr)
                assert.equal(observed.stdout, stdout, context)
                assert.equal(observed.stderr, stderr, context)
            }
        }
        for (const [name, source, code, reason, byte] of rejected) {
            const { output, result } = build(arch, name, source)
            const context = `${arch} ${name}`
            assert.equal(result.status, 1, context)
            assert.equal(result.stdout, '', context)
            assert.equal(result.stderr, `error[${code}]: ${reason} at byte ${byte}\n`, context)
            assert.equal(existsSync(output), false, context)
            assert.equal(readdirSync(work).some((file) => file.includes('.tmp.')), false, context)
        }
        console.log(`PASS: scoped ${arch} built ${cases.length} programs, rejected ${rejected.length} before emission`)
        if (run === null) console.log(`SKIP: scoped ${arch} execution (no matching host or QEMU)`)
        else console.log(`PASS: scoped ${arch} results, drain, panic precedence, cancellation and failures`)
    }
} finally {
    rmSync(work, { recursive: true, force: true })
}
