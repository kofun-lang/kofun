// #1275. Produce a real v3 interface, delete its source and pass only one
// trusted dependency binding to the production qualified-import resolver.
import assert from "node:assert/strict";
import { checkAliases, withAlias } from "./aliases.mjs";
import { checkCalls } from "./calls.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
    constructedTypeId, encodeTypeRef, typeParameterId,
} from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    computeDigests, decodeDocument, encodeDocument, RECORD_KINDS as kind, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";
import {
    application, constructed, declaration, external, field, parameter, primitive, profile,
} from "../kif-generics-nominal-reader/fixtures.mjs";
import { wire } from "../kif-generics-nominal-reader/invalid.mjs";
import { identity } from "../kif-generics-function-templates/examples.mjs";
import { provider } from "../kif-generics-function-templates/oracle.mjs";

const [work, producer, tool, legacy] = process.argv.slice(2).map(p => path.resolve(p));
const file = name => path.join(work, name);
const logical = "provider.kofun", kif = file("api.kif"), consumer = file("consumer.kofun");
const input = file(logical), moved = file("elsewhere.kofun"), out = file("answer");
const run = (command, args, code) => {
    const child = spawnSync(command, args, { cwd: work, encoding: "utf8", timeout: 30000 });
    if (child.error) throw child.error;
    assert.equal(child.status, code, [command, ...args, child.stdout, child.stderr].join(" ").slice(-720));
    if (code === 2) {
        assert.equal(child.stdout, "");
        return child.stderr;
    }
    assert.equal(child.stderr, "");
    return child.stdout;
};

const p = profile(logical), { packageId, moduleId } = p.simple;
const pair = p.record("Pair"), wrapper = p.record("Wrapper");
const wrapped = application(p.box, parameter(wrapper));
const binding = ["--provider", packageId, moduleId];
const nominal = {
    ...p.simple,
    publicRecords: sortRecords([...p.simple.publicRecords, ...declaration(pair, 2, {
        tag: "record", fields: [field("left", parameter(pair)), field("right", parameter(pair, 1)),
            field("flag", primitive("Bool"))],
    }), ...declaration(wrapper, 1, {
        tag: "record", fields: [field("inner", constructed(wrapped))],
    }), wrapped]),
};
const types = p.source + "pub type Pair[T,U] = { left: T, right: U, flag: Bool }\n" +
    "pub type Wrapper[T] = { inner: Box[T] }\n";
const direct = "pub fn identity[T](x: T) -> T { return x }\n";
const mixed = {
    ...nominal,
    publicRecords: sortRecords([...nominal.publicRecords, ...provider(logical, [identity]).document.publicRecords]),
};
function publish(source, document, physical = input) {
    fs.writeFileSync(physical, source);
    run(producer, ["--generics-v3", physical, logical, kif, "2026"], 0);
    fs.unlinkSync(physical);
    assert.deepEqual(fs.readFileSync(kif), encodeDocument(document));
}
function invoke(source, { caller = external, dependency = "demo.api", ids = binding,
    target = out, artifact = kif, code = 0 } = {}) {
    assert(!fs.existsSync(input) && !fs.existsSync(moved));
    fs.writeFileSync(consumer, source);
    const message = run(tool, ["resolve", artifact, caller, dependency, consumer, target, ...ids], code);
    assert.deepEqual(fs.readFileSync(consumer), Buffer.from(source));
    assert(!fs.readdirSync(work).some(name => name.includes(".kif-resolve-tmp.")));
    return message;
}

let aliasChecks = 0;
function checkQualified(source, caller, expected) {
    assert.equal(invoke(source, { caller }), "");
    const answer = fs.readFileSync(out);
    assert.deepEqual(answer, expected);

    // A no-op on the alias path must not pass by reusing the direct answer.
    fs.unlinkSync(out);
    assert.equal(invoke(withAlias(source, "lib"), { caller }), "");
    assert.deepEqual(fs.readFileSync(out), expected);
    ++aliasChecks;
    return answer;
}

// Derive the entire answer from model identities and the expected concrete
// member. No field of the resolver output is used as input to the oracle.
function expected(doc, name, types, ordinal, result, local, visibility) {
    const id = p.record(name), args = types.map(primitive);
    const binders = args.map((_, i) => typeParameterId(id, i));
    const digests = computeDigests(doc);
    const digest = local ? digests.internalDigest : digests.publicDigest;
    const ref = t => encodeTypeRef(t).toString("hex");
    return Buffer.from([
        "kofun-kif-record-member/v1",
        "compiled-interface|package=" + packageId + "|module=" + moduleId +
            "|view=" + (local ? "package-internal" : "public") + "|digest=" + digest.toString("hex"),
        "record-field|declaration=" + id + "|visibility=" + visibility + "|binders=" + binders.join(",") +
            "|arguments=" + args.map(ref).join(",") + "|instance=" + constructedTypeId(id, args) +
            "|ordinal=" + ordinal + "|type=" + ref(primitive(result)) + "|type-id=" + primitive(result).id,
        "",
    ].join("\n"));
}
const project = (type = "Box[Int]", member = "value", result = "Int") =>
    "module demo.consumer\nimport demo.api\nfn project(read item: api." + type +
    ") -> " + result + " { return item." + member + " }\n";
function check(doc, name, args, member, ordinal, result, local = false, visibility = "public") {
    const source = project(name + "[" + args.join(", ") + "]", member, result);
    return checkQualified(source, local ? packageId : external,
        expected(doc, name, args, ordinal, result, local, visibility));
}

const primitives = ["Int", "Bool", "Text", "Unit"];
for (const [source, doc] of [[types, nominal], [types + direct, mixed]]) {
    publish(source, doc);
    for (const first of primitives) {
        check(doc, "Box", [first], "value", 0, first);
        for (const second of primitives) {
            check(doc, "Pair", [first, second], "left", 0, first);
            check(doc, "Pair", [first, second], "right", 1, second);
            check(doc, "Pair", [first, second], "flag", 2, "Bool");
        }
    }
    check(doc, "Hidden", ["Bool"], "保存", 0, "Bool", true, "internal");
}
console.log("PASS: source-free nominal and mixed KIF, ordered binders, exact field types, ordinals and visibility");

const boxAnswer = (doc, local) => check(doc, "Box", ["Int"], "value", 0, "Int", local);
const publicAnswer = boxAnswer(mixed, false), packageAnswer = boxAnswer(mixed, true);
assert.notDeepEqual(publicAnswer, packageAnswer);
publish("# relocated\n" + direct + types.replace("Private[T]", "Unpublished[T]"), mixed, moved);
assert.deepEqual(boxAnswer(mixed, false), publicAnswer);
assert.deepEqual(boxAnswer(mixed, true), packageAnswer);
const renamed = project().replace("project", "readValue").replaceAll("item", "entry")
    .replace("demo.api", "other.provider").replace("api.Box", "provider.Box");
assert.equal(invoke("# renamed consumer\n" + renamed, { dependency: "other.provider" }), "");
assert.deepEqual(fs.readFileSync(out), publicAnswer);

const edited = (view, id, position, name) => {
    const doc = decodeDocument(encodeDocument(mixed));
    doc[view].find(r => r.id === id).shape.fields[position].name = name;
    return doc;
};
const inside = edited("internalRecords", p.hidden, 0, "stored");
publish(types.replace("保存:", "stored:") + direct, inside);
assert.deepEqual(boxAnswer(inside, false), publicAnswer);
assert.notDeepEqual(boxAnswer(inside, true), packageAnswer);
const outside = edited("publicRecords", pair, 2, "changed");
publish(types.replace("flag:", "changed:") + direct, outside);
assert.notDeepEqual(boxAnswer(outside, false), publicAnswer);
assert.notDeepEqual(boxAnswer(outside, true), packageAnswer);
console.log("PASS: remapping, spelling, trivia and order leave identity stable, selected digests track semantic edits");

publish(types + direct, mixed);
const bytes = fs.readFileSync(kif);
const previous = check(mixed, "Pair", ["Unit", "Text"], "right", 1, "Text", true);
let refusals = 0;
function reject(source, diagnostic, options = {}, saved = previous) {
    for (const prior of [false, true]) {
        fs.rmSync(out, { force: true });
        if (prior) fs.writeFileSync(out, saved);
        const message = invoke(source, { ...options, code: 1 });
        const [code, detail] = diagnostic.split(":");
        const prefix = "error[" + code + "]: ";
        assert(message.startsWith(prefix), [prefix, message, source.slice(0, 130)].join("\n"));
        if (detail) assert.equal(message, prefix + detail + "\n");
        if (prior) assert.deepEqual(fs.readFileSync(out), saved);
        else assert(!fs.existsSync(out));
        ++refusals;
    }
}
const base = project();
for (const args of [["--help"], ["resolve", "--help"],
    ["resolve", kif, external, "demo.api", consumer, out, "--provider", packageId]]) {
    const usage = run(tool, args, 2);
    assert.match(usage, /KIF v3 record fields and generic calls require --provider PACKAGE_ID MODULE_ID after OUTPUT_HIR/);
    assert(usage.includes("import demo.api as lib`, use demo.api for DEPENDENCY_PATH"));
    assert.deepEqual(fs.readFileSync(out), previous);
}
const lookup = reason => "KIF-record-lookup:" + reason;
reject(base, "KIF-unsupported-schema:unsupported KIF schema; rebuild from source\n" +
    "For KIF v3 record fields or generic calls, retry with --provider PACKAGE_ID MODULE_ID after OUTPUT_HIR.", { ids: [] });
reject(base, lookup("schema"), { artifact: legacy });
for (const [pkg, mod, detail] of [
    [external, moduleId, "package ID"], [packageId, external, "module ID"],
    [moduleId, packageId, "package and module IDs"],
]) reject(base, lookup(`provider (check ${detail} against the resolved dependency)`),
    { ids: ["--provider", pkg, mod] });
for (const id of ["0".repeat(64), packageId.toUpperCase(), "ff", "g".repeat(64)]) {
    reject(base, "KIF-record-identity", { ids: ["--provider", id, moduleId] });
    reject(base, "KIF-record-identity", { ids: ["--provider", packageId, id] });
}
reject(base, "KIF-record-identity", { caller: "0".repeat(64) });
reject(base, "KIF-resolve", { caller: "Aa" });
reject(project("Hidden[Int]", "保存"), lookup("visibility"));
const missing = name => lookup(`not-found (requested ${name} with 1 type argument)`);
reject(project("Private[Int]"), missing("Private.value"), { caller: packageId });
reject(project("Missing[Int]"), missing("Missing.value"));
reject(project("Pick[Int]", "Full"), missing("Pick.Full"));
reject(project("Box[Int]", "missing"), missing("Box.missing"));
reject(project("Pair[Int]", "left"), lookup("argument (requested Pair.left with 1 type argument)"));
reject(project("Box[Int,Bool]"), lookup("argument (requested Box.value with 2 type arguments)"));
const mismatch = (field, actual, result) =>
    `KIF-record-type:field ${field} is ${actual} but the declared return type is ${result}`;
reject(project("Wrapper[Int]", "inner", "Int"), mismatch("Wrapper.inner", "a constructed type", "Int"));
reject(project("Box[Bool]"), mismatch("Box.value", "Bool", "Int"));
reject(project("Pair[Int,Text]", "right", "Int"), mismatch("Pair.right", "Text", "Int"));
reject(project("Pair[Int,Text]", "flag", "Text"), mismatch("Pair.flag", "Bool", "Text"));
reject(base, "KIF-v3-import", { dependency: "unrelated.api" });
for (const source of [
    base.replace("module demo.consumer\n", ""), base.replace("demo.consumer", "demo.api"),
    base.replace("import demo.api", ""), base.replace("import", "pub import"),
    base.replace("import", "import demo.api\nimport"), base.replace("import", "import other.api\nimport"),
    base.replace("demo.api", "demo.api as lib"), base.replace("demo.api", "demo.api.{Box}"),
    base.replace("demo.api", "demo.\napi"), base.replace("api.Box", "Box"),
    base.replace("api.Box", "wrong.Box"), base.replaceAll("item", "api"),
    base.replace("fn project", "fn api"), base.replace("import", "# import"),
]) reject(source, "KIF-v3-import");
reject(base.replace("return item", "return other"),
    "KIF-v3-consumer:expected a field of item or a qualified call via api");
reject(base + "fn second() -> Int { return 0 }\n",
    "KIF-v3-consumer:unexpected input after the consumer function");
reject(base.replace("return item.value", "return api.identity(item.value)"),
    "KIF-call-consumer:expected a qualified function with explicit type arguments");
reject(project("Box[Float]"), "KIF-v3-consumer:expected one or two arguments from Int, Bool, Text or Unit");
reject(base.replace("-> Int", "-> api.Box[Int]"),
    "KIF-v3-consumer:expected a return type of Int, Bool, Text or Unit");
for (const source of [
    base.replace("read item", "take item"), base.replace("read item", "item"),
    base.replace(".value", ".value.extra"),
    base.replace(".value", ".value + 1"), base.replace("return item.value", "return 1 # item.value\n"),
    base.replace("fn project", "pub fn project"), base.replace("fn project", "fn project[T]"),
    base + "import demo.api\n", base + "}",
    project("Box"), project("Box[]"), project("Box[T]"), project("Box[api.Box[Int]]"),
    project("Box[Int,Bool,Text]"), project("Box[Int,]"), base.replace("item.value", "item."),
    base.replace("project", "e\u0301"), base + "# hidden\0bytes",
    Buffer.concat([Buffer.from(base + "# "), Buffer.of(0xff)]),
]) reject(source, "KIF-v3-consumer");
reject(base.replace("project", "z".repeat(257)), "E2S55");
const maxSource = base + "#".repeat((1 << 20) - Buffer.byteLength(base));
assert.equal(invoke(maxSource), "");
assert.deepEqual(fs.readFileSync(out), publicAnswer);
reject(maxSource + "x", "E2S55");
reject("+".repeat(262145), "E2S55");
const longest = ["a".repeat(256), "b".repeat(255), "c".repeat(255), "d".repeat(255)].join(".");
assert.equal(invoke(base.replace("demo.consumer", longest)), "");
assert.deepEqual(fs.readFileSync(out), publicAnswer);
reject(base.replace("demo.consumer", longest + "e"), "KIF-v3-import");
assert.deepEqual(fs.readFileSync(kif), bytes);
console.log("PASS: exact refusal for missing trust, wrong view, imports, syntax, arity, result and source bounds");

// The envelope is untrusted even if both semantic digests are fresh.
// A Box query must also validate the hidden graph and the function body.
function invalid(data, reason) {
    assert.notDeepEqual(data, bytes);
    fs.writeFileSync(kif, data);
    reject(base, lookup(reason));
    assert.deepEqual(fs.readFileSync(kif), data);
}
const corrupt = Buffer.from(bytes);
corrupt[corrupt.length - 1] ^= 1;
invalid(corrupt, "digest");
invalid(bytes.subarray(0, bytes.length - 1), "malformed");
invalid(wire(mixed, { compatibility: "semantic-compatibility-2" }), "schema");
invalid(wire(mixed, { count: 65537 }), "limit");
invalid(wire(mixed, { rows(rows, section) { if (section === 0) rows.reverse(); } }), "noncanonical");
const mutated = (reason, edit) => {
    const doc = decodeDocument(bytes);
    edit(doc);
    invalid(wire(doc), reason);
};
mutated("reference", d => { d.internalRecords.find(r => r.kind === kind.TypeBinder).ordinal = 1; });
mutated("reference", d => {
    d.publicRecords = d.publicRecords.filter(r => r.kind !== kind.GenericBodyTemplate);
});
mutated("digest", d => {
    d.publicRecords.find(r => r.kind === kind.GenericBodyTemplate).bodyDigest = "ab".repeat(32);
});
const replay = decodeDocument(bytes);
replay.packageId = external;
invalid(wire(replay), "provider (check package ID against the resolved dependency)");
fs.writeFileSync(kif, bytes);
assert.deepEqual(boxAnswer(mixed, false), publicAnswer);
console.log("PASS: truncation, replay, schema, record budget, fresh digests over invalid unqueried facts");

// Output aliases must be refused even when spelling and file identity
// differ. Preexisting outputs and inputs stay available after the failure.
const hard = file("input-link"), soft = file("source-link");
fs.linkSync(kif, hard);
fs.symlinkSync(consumer, soft);
const blocked = file("directory");
fs.mkdirSync(blocked);
for (const target of [kif, consumer, hard, soft, blocked]) {
    const message = invoke(base, { target, code: 1 });
    assert.match(message, /^error\[E2S68\]:/);
    if (target === blocked) assert.match(message, /regular file/);
    assert.deepEqual(fs.readFileSync(kif), bytes);
    assert(fs.statSync(kif).ino === fs.statSync(hard).ino);
    assert(fs.lstatSync(soft).isSymbolicLink());
    assert(fs.statSync(blocked).isDirectory());
}
// A valid component whose sibling temporary name exceeds NAME_MAX.
const long = file("a".repeat(252));
for (const prior of [false, true]) {
    if (prior) fs.writeFileSync(long, packageAnswer);
    assert.match(invoke(base, { target: long, code: 1 }), /^error\[E2S68\]: .*temporary file name length/);
    if (prior) assert.deepEqual(fs.readFileSync(long), packageAnswer);
    else assert(!fs.existsSync(long));
}
assert.deepEqual(boxAnswer(mixed, false), publicAnswer);
console.log("PASS: " + refusals + " cold and prior-output refusals, input aliases and failed publication");

const beforeAliases = refusals;
checkAliases({ base, publicAnswer, packageAnswer, packageId, moduleId, external, invoke, reject, out });
console.log("PASS: module alias scope, trust and retry, " + (refusals - beforeAliases) + " transactional refusals");

const beforeCalls = refusals;
checkCalls({ logical, nominal, types, publish, invoke, reject, checkQualified, moved, kif, out, legacy, consumer });
console.log("PASS: " + (refusals - beforeCalls) + " cold and prior-output call refusals");
console.log("PASS: " + aliasChecks + " direct and aliased answers match independent field and call models");
