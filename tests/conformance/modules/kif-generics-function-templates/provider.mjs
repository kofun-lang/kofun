import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";
import { computeDigests, decodeDocument, encodeDocument } from "../../../../spec/kif-generics-v1/model.mjs";
import { examples, exact, identity, left, right, local, source, together, refusals } from "./examples.mjs";
import { provider } from "./oracle.mjs";

const [work, producer, oldReader, validator, cli] = process.argv.slice(2).map(p => path.resolve(p));
const logical = "provider.kofun";
const file = name => path.join(work, name);
const input = file(logical), warm = file("provider.kif"), cold = file("absent.kif");
const validation = file("validate.kofun");
const run = (command, args, expected) => {
    const proc = spawnSync(command, args, { cwd: work, encoding: "utf8", maxBuffer: 4 << 20 });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected, [command, ...args, proc.stderr, proc.stdout].join(" "));
    return proc;
};
const compiler = loadCompiler({
    validate(value) {
        fs.writeFileSync(validation, Buffer.from(value, "latin1"));
        return bytes(run(validator, ["--validate", validation], 0).stdout.trimEnd());
    },
});
const hosted = (s, name) => text(compiler.kif_function_document(bytes(s), bytes(name)));
function publish(declarations, s = source(declarations), name = logical, src = input) {
    const expected = provider(name, declarations).bytes;
    fs.writeFileSync(src, s);
    const ok = run(producer, ["--generics-v3", src, name, warm, "2026"], 0);
    assert.equal(ok.stderr, "");
    assert.match(ok.stdout, /function KIF v3/);
    const actual = fs.readFileSync(warm);
    assert.deepEqual(actual, expected, name + " " + s.slice(0, 96));
    assert.deepEqual(encodeDocument(decodeDocument(actual)), actual);
    assert.equal(run(validator, ["--function", src, name], 0).stdout, actual.toString("hex") + "\n");
    assert.equal(hosted(s, name), actual.toString("hex"), name + " " + s.slice(0, 96));
    assert.match(run(oldReader, ["read", warm], 1).stdout, /KIF-unsupported-schema.*rebuild/i);
    return actual;
}
function unchanged(operation) {
    const before = fs.readFileSync(warm);
    for (const dest of [warm, cold]) {
        operation(dest);
        assert.deepEqual(fs.readFileSync(warm), before);
        assert(!fs.existsSync(cold));
        assert(!fs.readdirSync(work).some(n => n.includes(".tmp.")));
    }
}

for (const declarations of examples) {
    const original = publish(declarations);
    const renamed = publish(declarations, source(declarations.toReversed(), true));
    assert.deepEqual(renamed, original);
}
for (const { declarations, input: s } of exact) publish(declarations, s);
const digests = ds => computeDigests(decodeDocument(publish(ds)));
const a = digests([left]), b = digests([right]);
assert.notDeepEqual(a.publicDigest, b.publicDigest);
assert.notDeepEqual(a.internalDigest, b.internalDigest);
const c = digests([identity, local]), d = digests([identity, { ...local, slot: 0 }]);
assert.deepEqual(c.publicDigest, d.publicDigest);
assert.notDeepEqual(c.internalDigest, d.internalDigest);
fs.mkdirSync(file("moved"));
const moved = file("moved/" + logical);
const remapped = publish(together, source(together), logical, moved);
assert.notDeepEqual(remapped, publish(together, source(together), "other/" + logical));
assert.deepEqual(remapped, publish(together));
assert.equal(run(cli, ["check", logical, "--emit-kif-v3", warm], 0).stderr, "");
assert.deepEqual(fs.readFileSync(warm), remapped);
const original = fs.readFileSync(input);
assert.match(run(producer, ["--generics-v3", input, logical, input, "2026"], 2).stderr, /^EKI01:/);
assert.deepEqual(fs.readFileSync(input), original);
unchanged(dest => {
    run(producer, ["--cancel-after-commit", "--generics-v3", input, logical, dest, "2026"], 1);
    run(producer, ["--generics-v3", input, logical, dest, "2025"], 2);
    run(cli, ["check", logical, "--emit-kif", dest], 3);
    for (const name of ["", "../bad.kofun", "/bad.kofun", "a//b"]) {
        assert.match(hosted(source(together), name), /^error\[/);
        run(producer, ["--generics-v3", input, name, dest, "2026"], 3);
    }
});
for (const bad of [...refusals, source(together) + "\0fn bad()"]) {
    if (!bad.includes("\0")) assert.match(hosted(bad, logical), /^error\[/, bad.slice(0, 150));
    fs.writeFileSync(input, bad);
    assert.equal(run(validator, ["--function", input, logical], 3).stdout, "");
    unchanged(dest => {
        const failure = run(producer, ["--generics-v3", input, logical, dest, "2026"], 3);
        assert.match(failure.stderr, /^EKI02:/);
        assert.equal(failure.stdout, "");
    });
}
for (const src of [input, moved, validation]) if (fs.existsSync(src)) fs.unlinkSync(src);
assert.deepEqual(fs.readFileSync(warm), remapped);
console.log(`PASS: ${examples.length} function providers, renames, ordering, ${exact.length} boundary cases, ${refusals.length + 1} refusals, exact hosted and O0/O2 bytes`);
