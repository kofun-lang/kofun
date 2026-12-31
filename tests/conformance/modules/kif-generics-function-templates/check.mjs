import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { encodeTypeRef } from "../../../../spec/kif-generics-v1/model.mjs";
import { primitiveTypeId } from "../../../../spec/generic-record-hir-v1/model.mjs";
import { identity, second, left, right, local, secret, mixed, constant, together, source, many } from "./examples.mjs";
import { call, provider, result } from "./oracle.mjs";
import { corrupt } from "./invalid.mjs";

const [work, bin, producer] = process.argv.slice(2).map(p => path.resolve(p));
const file = n => path.join(work, n);
const logical = "provider.kofun";
const input = file(logical), kif = file("provider.kif");
const good = fs.readFileSync(kif);
const { document, bytes } = provider(logical, together);
assert.deepEqual(good, bytes);
const sender = document.packageId, module = document.moduleId, foreign = "be".repeat(32);
const old = file("answer"), absent = file("absent");
const cases = corrupt(logical);
const readers = ["reader-O0", "reader-O2"];
const tags = ["Int", "Bool", "Text"];
const tuples = tags.flatMap(x => tags.map(y => [x, y]));
let positives = 0, negatives = 0;

function produce(ds, name = logical) {
    fs.writeFileSync(input, source(ds));
    const proc = spawnSync(producer, ["--generics-v3", input, name, kif, "2026"], { encoding: "utf8", cwd: work });
    assert.equal(proc.status, 0, proc.stderr);
    fs.unlinkSync(input);
    const data = fs.readFileSync(kif);
    assert.deepEqual(data, provider(name, ds).bytes);
    return data;
}
function query(reader, data, dest, name, calls, reason, options = {}) {
    assert(!fs.existsSync(input) && !fs.existsSync(file("validate.kofun")));
    fs.writeFileSync(kif, data);
    const args = [kif, dest, options.sender ?? sender, options.module ?? module, options.requester ?? foreign,
        "function", name, ...calls];
    const proc = spawnSync(path.join(bin, reader), args, { cwd: work, encoding: "utf8" });
    if (proc.error) throw proc.error;
    const label = [reader, name, options.label ?? reason, proc.stdout, proc.stderr].join(" ");
    assert.equal(proc.status, reason === "ok" ? 0 : 1, label);
    assert.equal(proc.stdout, reason + "\n", label);
    assert.equal(proc.stderr, "", label);
    assert.deepEqual(fs.readFileSync(kif), data);
}
function accept(d, args, options = {}) {
    const logicalPath = options.path ?? logical;
    const expected = args.map(types => result(logicalPath, d, types, options.borrowed ?? 0));
    const answer = Buffer.concat(expected.map(x => x.answer));
    for (const reader of readers) {
        query(reader, options.data ?? good, old, d.name, expected.map(x => x.input), "ok", options);
        assert.deepEqual(fs.readFileSync(old), answer, reader + " " + d.name);
    }
    positives += args.length;
    return answer;
}
const equivalent = result(logical, second, ["Int", "Int"]).input;
function reject(label, reason, options = {}) {
    const before = fs.readFileSync(old);
    for (const reader of readers) {
        for (const dest of [old, absent]) {
            query(reader, options.data ?? good, dest, options.name ?? second.name,
                options.calls ?? [equivalent], reason, { ...options, label });
            assert.deepEqual(fs.readFileSync(old), before, label);
            assert(!fs.existsSync(absent));
        }
    }
    negatives++;
}

const a = accept(identity, [["Int"], ["Bool"], ["Int"], ["Text"]]);
assert.deepEqual(accept(identity, [["Int"], ["Bool"], ["Int"], ["Text"]], { requester: sender }), a);
accept(identity, [["Bool"]], { data: produce([identity]) });
accept(second, [...tuples.slice(0, 8), ...tuples.slice(0, 8).toReversed()]);
accept(second, [tuples.at(-1)], { borrowed: 1 });
accept(second, [["Int", "Text"], ["Bool", "Int"]], { borrowed: 3 });
accept(local, [["Text"], ["Bool"]], { requester: sender });
accept(mixed, tuples.slice(-8), { borrowed: 35 });
accept(constant, [["Int", "Bool"], ["Text", "Text"]]);
const x = accept(left, [["Int"]], { data: produce([left]) });
const y = accept(right, [["Int"]], { data: produce([right]) });
assert.notDeepEqual(x, y);
assert.equal(x[1 + 32 * 3 + 1 + 32 + 32 + 1], 0);
assert.equal(y[1 + 32 * 3 + 1 + 32 + 32 + 1], 1);
const moved = "other/" + logical;
const other = provider(moved, together).document;
const remapped = produce(together, moved);
accept(second, [["Text", "Int"]], { data: remapped, path: moved, sender: other.packageId, module: other.moduleId });
const full = many(128, 4);
accept(full.at(-1), [tuples[0]], { data: produce(full) });
accept(second, Array(512).fill(tuples[0]));

reject("internal", "visibility", { name: local.name });
reject("omitted", "not-found", { name: secret.name });
reject("unknown", "not-found", { name: "other" });
reject("keyword", "argument", { name: "fn" });
reject("noncanonical", "argument", { name: "e\u0301" });
reject("provider module", "provider", { module: foreign });
reject("provider package", "provider", { sender: foreign });
reject("empty requester", "argument", { requester: "00".repeat(32) });
reject("logical remap", "provider", { data: remapped });
reject("no calls", "argument", { calls: [] });
reject("too many calls", "limit", { calls: Array(513).fill(equivalent) });
reject("too many instances", "limit", { calls: tuples.map(t => result(logical, second, t).input) });
const ref = encodeTypeRef({ tag: "primitive", id: primitiveTypeId("Int") });
const unknown = Buffer.alloc(33, 1);
const open = Buffer.from(ref);
open[0] = 2;
const correct = ["Text", "Int"];
for (const [label, bad] of [
    ["missing types", call([], [])],
    ["arity", call(["Int"], correct)],
    ["extra type", call(["Int", "Text", "Bool"], correct)],
    ["wrong slot", call(correct, correct)],
    ["missing value", call(correct, ["Int"])],
    ["extra value", call(correct, ["Int", "Text", "Int"])],
    ["borrowed take", call(correct, ["Int", "Text"], 2)],
    ["borrowed extra", call(correct, ["Int", "Text"], 4)],
    ["unknown", call([unknown, "Int"], ["Int", unknown])],
    ["open", call([open, "Int"], ["Int", open])],
    ["short", call([ref.slice(0, -1), "Int"], ["Int", "Int"])],
    ["long type", call([Buffer.concat([ref, Buffer.of(0)]), "Int"], ["Int", "Int"])],
    ["long", call(["Int", "Int"], ["Int", Buffer.concat([ref, ref])])],
]) reject(label, "argument", { calls: [equivalent, bad] });

const stale = Buffer.from(good);
stale[stale.length - 1] ^= 1;
reject("envelope digest", "digest", { data: stale });
reject("truncated", "malformed", { data: good.slice(0, -1) });
for (const { label, reason, data } of cases) reject(label, reason, { data });

// Remove a real check, compile the changed reader, and require that it
// produces the specific result that the production reader refuses.
for (const [reader, label, slot] of [["open-slot", "open slot", 0], ["binder-map", "map slot", 1]]) {
    const { data } = cases.find(c => c.label === label);
    query(reader, data, old, second.name, [equivalent], "ok");
    const actual = fs.readFileSync(old);
    assert.equal(actual[1 + 32 * 3 + 1 + 64 + 32 + 1], slot);
}
console.log(`PASS: ${positives} source-free function calls, ${negatives} transactional refusals including ${cases.length} resealed files, O0/O2 and two changed readers`);
