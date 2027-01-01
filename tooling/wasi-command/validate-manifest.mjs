#!/usr/bin/env node

// Validate a wasm32-wasi-command1 capability manifest against the frozen model.
//
//     node tooling/wasi-command/validate-manifest.mjs MANIFEST.json
//
// The refusals are #1293's, by name, because the vocabulary is what a caller
// writes code against: `UnknownCapabilityKey` and `IncompleteManifest` are
// different mistakes with different fixes, and collapsing them into "invalid
// manifest" makes the reader guess which they made.
//
// This calls `project` from the projection model rather than re-implementing
// its rules. A transcription of an executable contract agrees with whoever
// transcribed it — #1296's first slice shipped a gate that did exactly that and
// passed a module the normative validator refused.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { CAPABILITIES } from '../../spec/wasi-command-profile-v1/contract.mjs'
import { canonical } from '../../spec/wasi-command-profile-v1/model.mjs'
import { Refusal, project } from '../../spec/wasi-command-projection-v1/model.mjs'

const path = process.argv[2]
if (path === undefined) {
    process.stderr.write('usage: validate-manifest.mjs MANIFEST.json\n')
    process.exit(2)
}

let bytes
let parsed
try {
    bytes = readFileSync(path)
    parsed = JSON.parse(bytes.toString('utf8'))
} catch (error) {
    process.stderr.write(`MalformedManifest: ${path}: ${error.message}\n`)
    process.exit(1)
}

// The manifest is byte-frozen (#1293 §4), and its SHA-256 binds into the
// artifact. Two spellings of one manifest would therefore yield two artifact
// identities for one set of grants, so a spelling other than the model's own
// `canonical()` -- compact JSON and one trailing newline -- is refused rather
// than normalised. Normalising would make the digest a digest of something the
// caller did not write.
if (!bytes.equals(Buffer.from(canonical(parsed)))) {
    process.stderr.write(
        `NonCanonicalManifest: ${path}: bytes differ from the model's canonical spelling; write it with canonical() from spec/wasi-command-profile-v1/model.mjs\n`,
    )
    process.exit(1)
}

if (parsed.profile !== 'wasm32-wasi-command1') {
    process.stderr.write(
        `UnknownProfile: ${JSON.stringify(parsed.profile)} is not wasm32-wasi-command1\n`,
    )
    process.exit(1)
}

// The page ceiling lives in the manifest per the profile. A manifest that omits
// it is incomplete rather than defaulted: a silent default is a grant nobody
// wrote.
try {
    // Check the manifest alone. Only the source checker can decide which
    // grants are used. All grants come from the same bytes as the digest.
    const result = project(
        { reachable: [] },
        { capabilities: parsed.capabilities, memoryPages: parsed.memoryPages },
    )
    process.stdout.write(`imports ${result.imports.length}\n`)
    process.stdout.write(`granted ${result.grantedButUnused.length}/${CAPABILITIES.length}\n`)
    // #1297. The page ceiling reaches the emitter through this line: the
    // driver reads it back rather than parsing the manifest a second time,
    // so the number the module declares is the number the model accepted.
    process.stdout.write(`memoryPages ${result.memoryPages}\n`)
    const { stdin, stdout, stderr } = parsed.capabilities
    const streams = Number(stdin) | (Number(stdout) << 1) | (Number(stderr) << 2)
    process.stdout.write(`stdio ${streams}\n`)
    const effects = Number(parsed.capabilities['monotonic-clock']) |
        (Number(parsed.capabilities.random) << 1) | (Number(parsed.capabilities.exit) << 2)
    process.stdout.write(`effects ${effects}\n`)
    process.stdout.write(`preopenRead ${Number(parsed.capabilities['preopen-read'])}\n`)
    // Bind exactly the bytes whose grants were checked, even if the path changes.
    process.stdout.write(`sha256 ${createHash('sha256').update(bytes).digest('hex')}\n`)
} catch (error) {
    if (error instanceof Refusal) {
        // `Refusal.message` already begins with the code — writing both
        // produced `UnknownCapabilityKey: UnknownCapabilityKey: telepathy`,
        // which reads as a bug in the tool rather than in the manifest.
        process.stderr.write(`${error.code}: ${error.detail}\n`)
        process.exit(1)
    }
    throw error
}
