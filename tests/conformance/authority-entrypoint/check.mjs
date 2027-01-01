// #1921. Observe the existing affine walk and its checked input through
// both production adapters. #1536 admits only the checked C11 entrypoint.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler } from "../../../bootstrap/stage2/host-driver.mjs";
import { DOMAINS, framedHash } from "../../../spec/generic-record-hir-v1/model.mjs";

const [work] = process.argv.slice(2);
assert.ok(work, "usage: node check.mjs WORK");
const directory = fs.mkdtempSync(path.resolve(work, "entry-"));
const plain = "fn main() -> Int { return 0 }\n";
const root = "fn main(take root: RootAuthority) -> Int { return 0 }\n";
const helper = root.replace("main", "helper");
const sink = "fn eat(take arg: RootAuthority) -> Int { return 0 }\n";
const arg = text => root.replace("take root: RootAuthority", text);
const inside = body => root.replace("return 0", body);
const consume = "let value = eat(take root) ";
const move = inside(consume + "return value");
const owner = framedHash("kofun.stage2.authority-owner/v1", Buffer.from("main"));
const nominal = framedHash(DOMAINS.primitive, Buffer.from("RootAuthority"));
const profile = "kofun.environment-authority/compiler-v1";
const cases = [];
function sample(name, source, code, exit = "", primary, related) {
    cases.push({ name, source, code, exit, primary, related });
}

sample("plain", plain, "");
sample("opt-in", root, "", "live");
sample("utf8", "# 測定\nfn  main ( take # a\n root  :  RootAuthority ) -> Int { return 0 }\n", "", "live");
sample("comments", "# fn main(take root: RootAuthority)\nfn # main\nmain(take # root: RootAuthority\n root: RootAuthority) -> Int { return 0 }\n", "", "live");
sample("reordered", "fn before(x: Int) -> Int { return x }\n" + root, "", "live");
sample("helper-before", helper + root, "E2S10", "live");
sample("helper-after", root + helper, "E2S10", "live");
sample("local-shadow", inside("let root = 7 return root"), "", "live");
sample("moved", sink + move, "E2S10", "moved");
sample("reverse", move + sink, "E2S10", "moved");
sample("branch", sink + inside("if true { return eat(take root) } return 0"), "E2S10", "both");

sample("tabs", root.replace(" return 0 ", "\n\treturn 0\n"), "", "live");
sample("trailing-comma", arg("take root: RootAuthority,"), "", "live");
sample("fallthrough", inside(""), "", "live");
sample("statement", inside("take root return 0"), "E2S10", "moved");
sample("move-comment", sink + inside("return eat(take # 語\n root)"), "E2S10", "moved");
sample("move-second", sink.replace("(take", "(n: Int, take") +
    inside("return eat(2, take root)"), "E2S10", "moved");
sample("move-first", sink.replace("Authority)", "Authority, check n: Int)") +
    inside("return eat(take root, check: 2)"), "E2S10", "moved");

const labelled = sink.replace("take arg", "take into arg");
const labelUse = inside("return eat(into: root)");
sample("labelled-take", labelled + labelUse, "E2S10", "moved");
for (const mode of ["read", "edit"]) {
    sample("labelled-" + mode, labelled.replace("take", mode) + labelUse, "E2S10", "live");
}
sample("pass-through", sink.replace("Int { return 0", "RootAuthority { return arg") + root, "E2S10", "live");

// Continue checking declarations and bodies after the first unavailable
// carrier. The same error must win on either side of the entrypoint.
for (const [name, source, code, at, end = at] of [
    ["unbound-type", "fn helper(x: Missing) -> Int { return 0 }\n", "E2S15", 10],
    ["later-slot", "fn helper(take x: RootAuthority, y: Missing) -> Int { return 0 }\n", "E2S15", 33],
    ["bad-result", "fn helper() -> Missing { return 0 }\n", "E2S15", 32],
    ["bad-local", "fn helper() -> Int { let y: Bool = 1 return 0 }\n", "E2S15", 35],
    ["bad-operation", "fn helper() -> Int { return 1 + true }\n", "E2S12", 28],
    ["bad-name", "fn helper() -> Int { return undefined_name }\n", "E2S35", 28, 42],
    ["bad-return", "fn helper(take x: RootAuthority) -> Int { return x }\n", "E2S15", 49],
    ["missing-return", "fn helper() -> Int { }\n", "E2S19", 19],
]) {
    sample(name + "-before", source + root, code, "", [at, end]);
    sample(name + "-after", root + source, code, "", [root.length + at, root.length + end]);
}
sample("local-type", inside("let y: Bool = 1 return 0"), "E2S15", "", [57, 57]);
sample("local-op", inside("let y = 1 + true return 0"), "E2S12", "", [51, 51]);
sample("authority-result", inside("return root"), "E2S15", "", [50, 50]);
sample("after-move", sink + inside(consume + "let y: Bool = 1 return value"), "E2S15", "", [136, 136]);
const take = inside("return eat(take root)");
sample("wrong-mode", sink.replace("take", "read") + take, "E2S236", "", [106, 106]);
sample("wrong-authority", sink.replace("Root", "Environment") + take, "E2S15", "", [118, 118]);
sample("wrong-argument", sink + inside("return eat(123)"), "E2S15", "", [106, 106]);
sample("wrong-arity", sink + inside("return eat(take root, 123)"), "E2S17", "", [102, 105]);
sample("missing-label", labelled + take, "E2S164", "", [111, 115], "related|12|16|declared parameter");
sample("wrong-label-value", labelled + inside("return eat(into: 123)"), "E2S15", "", [117, 117]);
// #1944. The Int slot owns the entire Text literal, even next to a root transfer.
sample("sibling-slot", labelled.replace("Authority)", "Authority, check n: Int)") +
    inside('return eat(check: "a", into: root)'), "E2S15", "", [132, 135]);
sample("pipeline", sink + inside("return root |> eat()"), "E2S158", "", [110, 113]);

for (const [name, param] of [
    ["renamed", "take other: RootAuthority"], ["read", "read root: RootAuthority"],
    ["edit", "edit root: RootAuthority"], ["label", "take into root: RootAuthority"],
    ["discard-label", "take _ root: RootAuthority"], ["label-only", "take root other: RootAuthority"],
    ["second", "n: Int, take root: RootAuthority"], ["extra", "take root: RootAuthority, n: Int"],
    ["two", "take root: RootAuthority, take r: RootAuthority"],
    ["other", "take root: EnvironmentAuthority"], ["key", "take root: EnvironmentKey"],
]) sample(name, arg(param), "E2S10");
for (const [name, source] of [
    ["helper", helper + plain], ["metadata", "# transfer|" + profile + "|runtime\n" + helper + plain],
    ["result", root.replace("Int", "Bool").replace("return 0", "return false")],
    ["omitted", root.replace(" -> Int", "").replace("return 0", "")],
    ["optional", root.replace(" -> Int", " -> Int?")],
    ["pure", "pure " + root], ["visible", "pub " + root],
]) sample(name, source, "E2S10");

for (const [name, source] of [["duplicate", root + root], ["mixed", root + plain], ["second-main", plain + root]]) {
    sample(name, source, "E2S16", "", [0, 2]);
}
sample("earlier-duplicate", "fn f() -> Int { return 1 }\nfn f() -> Int { return 2 }\n" + root, "E2S16", "", [0, 2]);
sample("earlier-type", "fn bad(x: Missing) -> Int { return 0 }\n" + root, "E2S15", "", [7, 7]);
sample("import", "import RootAuthority\n" + plain, "E2S02", "", [0, 6]);
sample("io", "io " + root, "E2S33", "", [0, 2]);
sample("nominal", "type RootAuthority = { n: Int }\n" + root, "E2S32", "", [0, 0]);
sample("lookalike", arg("take root: RootAuthorityX"), "E2S15", "", [8, 8]);
sample("implicit", arg("root: RootAuthority"), "E353", "", [8, 8]);
sample("copy", arg("copy root: RootAuthority"), "E353", "", [8, 8]);
sample("implicit-root", "fn main() -> Int { return root }\n", "E2S35", "", [26, 30]);
sample("binding", inside("return unknown"), "E2S35", "", [50, 57]);
sample("type", inside("return true"), "E2S15", "", [50, 50]);
sample("create", inside("let other: RootAuthority = 0 return 0"), "E352", "", [70, 70]);
sample("copy-value", inside("let r = root return 0"), "E353", "", [51, 51]);
sample("construct", inside("let r = RootAuthority() return 0"), "E2S16", "", [51, 64]);
sample("cast", inside("let x = cast(1) return 0"), "E2S16", "", [51, 55]);
sample("decode", inside('let x = decode("root") return 0'), "E2S16", "", [51, 57]);
sample("reuse", sink + inside(consume + "return eat(take root)"), "E354", "", [133, 142],
    "related|111|120|first transferred by `take`");
sample("borrow", arg("read root: RootAuthority").replace("-> Int { return 0", "-> RootAuthority { return root"),
    "E355", "", [60, 64], "related|13|17|borrowed here");

// Interpose on the private definitions in memory. The hosted compiler calls
// them lexically, so changing the exported JS methods would miss the calls.
let printed, traces, transfers;
const original = fs.readFileSync(new URL("../../../bootstrap/stage2/compiler.kofun", import.meta.url), "utf8");
let compiler = original;
function observe(name, extra, args, tag) {
    const signature = `fn ${name}(source: Text, hir: Text${extra}) -> Text`;
    assert.equal(compiler.split(signature).length, 2, name);
    compiler = compiler.replace(signature, signature.replace(name, name + "_real")) + `
${signature} {
    let result = ${name}_real(source, hir${args})
    print("@${tag}@" + result)
    return result
}
`;
}
observe("authority_flow_query", "", "", "flow");
observe("authority_checked_entrypoint", ", at: Int", ", at", "entry");
const hosted = loadCompiler({
    source: compiler,
    validate: () => "",
    print(line) {
        if (line.startsWith("@flow@")) traces.push(line.slice(6));
        else if (line.startsWith("@entry@")) transfers.push(line.slice(7));
        else printed += line + "\n";
    },
});

// Mask line comments in these fixtures with one space per source byte.
// A spelling in a comment must never become an expected declaration span.
const codeBytes = source => bytes(source).replace(/#[^\n]*/g, comment => " ".repeat(comment.length));
function checkTransfer({ name, source, exit }, flow) {
    const rowsForInput = flow.match(/^transfer\|.*$/gm) ?? [];
    if (!exit) return assert.deepEqual(rowsForInput, [], name);
    const doc = codeBytes(source);
    const start = doc.lastIndexOf("fn", doc.indexOf("main"));
    const end = doc.indexOf("}\n", start) + 1;
    const at = doc.indexOf("root", start);
    const ty = doc.indexOf("RootAuthority", start);
    const expected = ["transfer", profile, "runtime", owner, 0, nominal, "take",
        start, end, at, at + 4, ty, ty + 13].join("|");
    assert.deepEqual(rowsForInput, [expected], name);
    const owners = flow.split(/^owner\|/m).slice(1).filter(row => row.startsWith(owner + "|" + start + "\n"));
    assert.equal(owners.length, 1, name);
    const rows = kind => owners[0].split("\n").filter(row => row.startsWith(kind + "|"));
    assert.deepEqual(rows("entry-candidate"), ["entry-candidate|" + at], name);
    assert.deepEqual(rows("binding"), [["binding", 0, nominal, "take", at, at + 4, "live"].join("|")], name);
    const body = doc.indexOf("{", start);
    const use = doc.indexOf("root", body);
    const mode = doc.lastIndexOf("take", use);
    const moveAt = mode > body ? mode : use;
    const moves = exit === "live" ? [] : ["0|" + moveAt + "|" + (use + 4)];
    const borrow = /^labelled-(read|edit)$/.exec(name);
    assert.deepEqual(rows("borrow"), borrow ? [["borrow", 0, borrow[1], use, use + 4, use + 5].join("|")] : [], name);
    for (const kind of ["move", "moved"]) assert.deepEqual(rows(kind), moves.map(row => kind + "|" + row), name);
    const firstReturn = doc.indexOf("return", body);
    const ret = firstReturn < 0 || firstReturn >= end ? end - 1 : firstReturn;
    const exits = ["exit|0|" + ret + "|" + (exit === "live" ? at : "")];
    if (exit === "both") exits.push("exit|1|" + doc.indexOf("return", ret + 1) + "|" + at);
    assert.deepEqual(rows("exit"), exits, name);
    assert.deepEqual(rows("internal-dropped"), exit === "moved" ? [] :
        ["internal-dropped|0|" + (exit === "both" ? 1 : 0)], name);
}

function mutations(sample, flow) {
    const line = flow.match(/^transfer\|.*\n/m)[0];
    for (const replacement of ["", line + line, line.replace("|0|" + nominal, "|1|" + nominal),
        line.replace(owner, nominal), line.replace("|take|", "|read|"), line.replace(profile, "other")]) {
        assert.notEqual(line, replacement);
        assert.throws(() => checkTransfer(sample, flow.replace(line, replacement)), assert.AssertionError);
    }
}

const outputs = prefix => [".c", ".ir", ".tokens"].map(ext => prefix + ext);
const read = file => fs.readFileSync(file, "utf8");
const artifact = file => fs.existsSync(file) ? read(file) : null;
for (const item of cases) {
    const { name, source, code, primary, related } = item;
    const status = !code ? 0 : code === "E2S10" ? 3 : 1;
    const file = path.join(directory, name + ".kofun");
    const other = path.join(directory, "moved-" + name + ".kofun");
    for (const input of [file, other]) fs.writeFileSync(input, source);
    let baseline;
    for (const [i, input] of [file, file, other].entries()) {
        const prefix = path.join(directory, name + "-" + i);
        for (const level of ["O0", "O2"]) {
            for (const adapter of ["cli", "api"]) {
                const output = prefix + "-" + level + "-" + adapter;
                const run = spawnSync(path.resolve(work, "driver-" + level), [adapter, input, output], { encoding: "utf8" });
                if (run.error) throw run.error;
                assert.equal(run.stderr, "", output);
                assert.equal(run.status, status, output + "\n" + run.stdout);
                const flow = read(output + ".flow");
                const report = read(output + ".diagnostic").trimEnd().split("\n");
                const artifacts = outputs(output).map(artifact);
                if (adapter === "api") assert.deepEqual(artifacts, [null, null, null], output);
                if (status) {
                    assert.equal(artifacts[0], null, output);
                    assert.ok(run.stdout.startsWith("error[" + code + "]: "), run.stdout);
                    if (code === "E2S10") {
                        // The first unavailable carrier can now be in a helper after main.
                        const start = name === "helper-after" || name === "reverse" ? source.indexOf("\n") + 1 : 0;
                        const type = codeBytes(source).slice(start).match(/:\s*(RootAuthority|EnvironmentAuthority|EnvironmentKey)/)[1];
                        const pos = codeBytes(source).indexOf(type, start);
                        assert.equal(run.stdout, `error[E2S10]: unsupported Core parameter type ${type} at byte ${pos}\n`, output);
                    }
                } else {
                    assert.equal(run.stdout, adapter === "cli" ? output + ".c\n" : "", output);
                    if (adapter === "cli") {
                        assert.ok(artifacts[0]?.includes("main("), output);
                        assert.equal(artifacts[0].includes("kofun_root_entry("), Boolean(item.exit), output);
                    }
                }
                assert.equal(report[2], "code|" + (code || "-"), output);
                if (primary) assert.equal(report[3], "primary|" + primary.join("|"), output);
                assert.deepEqual(report.slice(4), related ? [related] : [], output);
                for (const artifact of artifacts) {
                    if (artifact) assert.doesNotMatch(artifact, /entry-candidate\||transfer\|kofun\.environment-authority/);
                }
                const diagnostic = status ? run.stdout : "";
                const data = { flow, count: Number(report[0].split("|")[1]), diagnostic, report };
                if (!baseline) {
                    checkTransfer(item, flow);
                    if (name === "opt-in") mutations(item, flow);
                    baseline = { data, artifacts };
                }
                assert.deepEqual(data, baseline.data, output);
                if (adapter === "cli") assert.deepEqual(artifacts, baseline.artifacts, output);
            }
        }
        printed = "";
        traces = [];
        transfers = [];
        const hostedFiles = outputs(prefix + "-hosted");
        const actual = hosted.compile_file(...[input, ...hostedFiles].map(bytes));
        assert.equal(Number(actual), status, prefix + " hosted\n" + printed);
        assert.equal(printed, status ? baseline.data.diagnostic : hostedFiles[0] + "\n", prefix);
        assert.deepEqual(hostedFiles.map(artifact), baseline.artifacts, prefix);
        assert.equal(traces.length, baseline.data.count, name);
        assert.equal(transfers.length, item.exit ? 1 : 0, name);
        assert.equal(traces.join("") + transfers.join(""), baseline.data.flow, name);
    }
}
console.log("PASS: " + cases.length + " entrypoint cases agree on identity, transfers, exits and refusals across both adapters, O0 and O2");

// Remove just the carrier. Keep the exact entrypoint and all of its checks.
function withoutCarrier(source, signature, empty) {
    const at = source.indexOf(signature);
    assert.ok(at >= 0);
    const end = source.indexOf("\n}", at);
    assert.ok(end > at);
    return source.slice(0, at + signature.length) + "\n    " + empty + source.slice(end);
}
const missing = loadCompiler({
    source: withoutCarrier(original, "fn root_authority_prelude() -> Text {", 'return ""'),
    validate: () => "",
    print(line) { printed += line + "\n"; },
});
const absent = path.join(directory, "absent");
const input = path.join(directory, "opt-in.kofun");
printed = "";
assert.equal(Number(missing.compile_file(...[input, ...outputs(absent)].map(bytes))), 3);
assert.equal(printed, "error[E2S10]: unsupported Core parameter type RootAuthority at byte 19\n");
assert.equal(artifact(absent + ".c"), null);
const seed = fs.readFileSync(new URL("../../../bootstrap/stage2/compiler.c", import.meta.url), "utf8");
fs.writeFileSync(path.join(work, "absent.c"), withoutCarrier(seed, "static const char *root_authority_prelude(void) {", 'return "";'));
