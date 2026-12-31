// #1287. Feed real pattern rows to the private C11 lowerer in both builds.
// Alter only a checked link or literal, after syntax and coverage have passed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, text } from "../../../bootstrap/stage2/host-driver.mjs";
import { constructedTypeId, declarationTypeId, primitiveTypeId } from "../../../spec/generic-adt-hir-v1/model.mjs";
import { genericCases } from "../adt-pattern-hir/generic.mjs";
import { limitCases } from "../adt-pattern-hir/limits.mjs";
import { limits } from "../adt-usefulness-stage2/cases.mjs";

// Resolve the fixture types independently of the compiler's private plan.
const declaration = name => declarationTypeId("unit.kofun", name, name === "Row" ? "record" : "adt");
const subjects = new Map(["Tag", "Color", "Maybe", "Choice", "Wrap", "Flat", "Shell"].map(n => [declaration(n), n]));
for (const [base, ...args] of [
    ["Opt", "Int"], ["Opt", "Text"], ["Opt", "Inner"], ["Opt", "Row"],
    ["Wrap", "Int", "Text"], ["Wrap", "Text", "Int"], ["Choice", "Text", "Int"],
]) {
    const types = args.map(n => n === "Int" || n === "Text" ?
        { tag: "primitive", id: primitiveTypeId(n) } : { tag: "nominal", id: declaration(n) });
    subjects.set(constructedTypeId(declaration(base), types), base + "[" + args.join(",") + "]");
}

const literals = {
    name: "flat-literals",
    source: `type Flat = | None | Some(value: Int)
fn item(v: Flat) -> Int {
    return match v {
        Some(1_001) => { 1 },
        Some(9_223_372_036_854_775_807) => { 2 },
        Some(x) => { x }, _ => { 0 },
    }
}
fn main() {}
`,
};

const record = {
    name: "flat-record",
    source: `type Row = { n: Int, b: Bool }
type Flat = | One(value: Row) | None
fn item(v: Flat) -> Int { return match v { One(x) => { x.n }, _ => { 0 }, } }
fn main() {}
`,
};

function run(seed, ...args) {
    const result = spawnSync(seed, args, { encoding: "utf8", maxBuffer: 8 << 20 });
    if (result.error) throw result.error;
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0, result.stdout);
    return result.stdout;
}

function* mutations(name, arm) {
    const rows = arm.trimEnd().split("\n").map(line => line.split("|"));
    function change(kind, column, value = "wrong", index = 0) {
        const row = rows.filter(fields => fields[0] === kind)[index];
        const saved = row[column];
        row[column] = value;
        const edited = rows.map(fields => fields.join("|") + "\n").join("");
        row[column] = saved;
        assert.notEqual(edited, arm);
        return edited;
    }
    if (name === "ordered-value" && arm.includes("\nbinding|") && arm.includes("\nguard|")) {
        for (const [kind, columns] of [
            ["arm", [0, 2]], ["node", [1, 3, 4, 5, 9, 11]], ["alternative", [1, 2, 3]],
            ["binding", [1, 2, 3, 4, 5]], ["guard", [0, 1, 2, 3]], ["use", [1]],
        ]) for (const column of columns) yield change(kind, column);
        for (const column of [2, 6, 7, 8]) yield change("node", column, "-", 2);
        yield change("node", 4, "1".repeat(64), 1);
    }
    if (name === "ordered-value" && arm.includes(".o1|")) yield change("alternative", 2, "wrong", 1);
    if (name === literals.name && arm.includes("|int-literal|")) {
        const corrupt = ["9223372036854775808", "-9223372036854775809", "00", "0x12", "1_000", "", "0) || true", "7.0"];
        for (const value of corrupt)
            yield change("node", 9, value, 1);
    }
}

// The helper returns one structural test per arm. Check the tests on a
// complete set of tags including both declaration orders, without running
// the compiler's own dispatch or relying on C's integer-literal guessing.
function conditions(programs) {
    const checks = (name, expected) => {
        const arms = programs.get(name);
        assert.equal(arms.length, expected.length);
        return arms.map(({ test }, i) => `        assert((${test}) == (${expected[i]}));`).join("\n");
    };
    const ordered = ["ordered-value", "ordered-statement", "ordered-value-reversed", "ordered-statement-reversed"];
    const nested = ordered.map(name => `
    for (int outer = 0; outer < 2; ++outer) for (int inner = 0; inner < 2; ++inner)
    for (int n = -100; n <= 100; ++n) {
        Outer kofun_match_value = {outer, {inner, n}};
        bool one = outer && inner == ${name.endsWith("-reversed") ? 0 : 1};
${checks(name, ["one", "one && (n == 0 || n == 3)", "one", "one", "!one", "outer && !one", "true"])}
        if (one) assert(${programs.get(name)[2].access} == n);
    }`).join("\n");
    const groups = programs.get("visits-65536").map(({ test }, i) =>
        `        if (!picked && ${test}) picked = ${i + 1};`).join("\n");
    return `#ifdef NDEBUG
#undef NDEBUG
#endif
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
typedef struct { int tag; int64_t payload_One; } Inner;
typedef struct { int tag; Inner payload_Some; } Outer;
typedef struct { int tag; int64_t payload; } Flat;
int main(void) {${nested}
    int64_t inputs[] = {INT64_MIN, -1, 0, 1, 1001, INT64_MAX};
    for (int tag = 0; tag < 2; ++tag) for (int i = 0; i < 6; ++i) {
        int64_t n = inputs[i];
        Flat kofun_match_value = {tag, n};
${checks(literals.name, ["tag && n == 1001", "tag && n == INT64_MAX", "tag", "true"])}
    }
    /* Groups of eight values, split by a guarded Empty after value 59. */
    for (int tag = 0; tag < 2; ++tag) for (int n = -50; n < 250; ++n) {
        Flat kofun_match_value = {tag, n};
        int picked = 0;
${groups}
        int expected = tag ? 9 : n < 0 || n >= 206 ? 29 : n < 60 ? n / 8 + 1 : (n - 60) / 8 + 10;
        assert(picked == expected);
    }
    return 0;
}
`;
}

// Change one checked fact at a time. A lost arm or test
// must reject the whole result, including the already emitted prefix.
function checkPlan(host, seeds, file, batch, source, name) {
    const input = bytes(source);
    const plan = host.ac_checked(input);
    const scope = host.build_scope_hir_plan(input, "ordinary", false, plan);
    const hir = host.mc_scope(scope, plan);
    function lower(rows) {
        const result = text(host.lower_c(input, rows));
        fs.writeFileSync(batch, Buffer.from(rows, "latin1"));
        for (const seed of seeds) assert.equal(run(seed, "--mc-lower", file, batch), result, seed);
        return result;
    }
    assert.match(lower(hir), /kofun_match_value/);
    const rows = hir.split("\n").map(line => line.split("|"));
    const byKind = kind => rows.filter(row => row[0] === kind);
    const [site] = byKind("mc-site");
    const [first, second] = byKind("mc-arm");
    let rejected = 0;
    function reject(row, field, replacement, at) {
        const edit = row.slice();
        edit[field] = replacement;
        const broken = hir.replace("\n" + row.join("|") + "\n", "\n" + edit.join("|") + "\n");
        assert.notEqual(broken, hir);
        assert.equal(lower(broken), "error[E2S235]: inconsistent match lowering facts at byte " + at,
            name + " " + row[0] + "[" + field + "]");
        rejected++;
    }
    if (name === "early") {
        assert.deepEqual([first[6], second[6]], ["return", "value"]);
        reject(byKind("mc-return")[0], 0, "missing", first[7]);
        reject(byKind("mc-test")[1], 0, "missing", second[7]);
        reject(second, 1, "other", site[1]);        // assigned to a different match
        reject(second, 10, first[10], second[7]);   // duplicate switch tag
    } else {
        const [move] = byKind("ao-move");
        const [binding] = byKind("mc-binding");
        assert.equal(binding[1], first[9]);
        reject(site, 3, "Opt[Int]", move[1]);       // snapshot type
        reject(move, 1, first[9], move[1]);         // move attributed to the payload
        reject(first, 4, "0", first[7]);            // missing guard start
        reject(first, 9, second[9], first[7]);      // same name and type in the next arm
        reject(first, 10, "1", first[7]);           // guarded payload in dense switch
        reject(first, 11, "Int", first[7]);         // projected type
        reject(binding, 4, "read", first[7]);       // inconsistent ownership mode
    }
    return rejected;
}

export function checkPaths({ host, seeds, work, samples }) {
    const file = path.join(work, "path-input.kofun");
    const hir = path.join(work, "path-input.hir");
    const batch = path.join(work, "path-arms.txt");
    const programs = new Map();
    const inputs = [
        ...samples.filter(sample => !sample.error), ...genericCases(), ...limitCases().filter(sample => !sample.limit),
        limits().find(sample => sample.name === "visits-65536"), literals, record,
    ];
    let count = 0, rejected = 0, rejectedPlans = 0;
    for (const { name, source } of inputs) {
        fs.writeFileSync(file, source);
        if (name === "early" || name === "rollback-take") {
            rejectedPlans += checkPlan(host, seeds, file, batch, source, name);
        }
        fs.rmSync(hir, { force: true });
        assert.equal(run(seeds[0], "--emit-adt-pattern-hir", file, hir, "src/照合.kofun"), "");
        const document = fs.readFileSync(hir, "utf8");
        assert.ok(document.startsWith("kofun-adt-pattern-hir/v1\n"), name);
        let queries = "", replies = "";
        const arms = [];
        for (const match of document.split(/(?=^match\|)/m).slice(1)) {
            const subject = subjects.get(match.split("|")[2]);
            assert.ok(subject, name + " missing fixture TypeId");
            function probe(arm) {
                queries += subject + "\n" + arm + "\n";
                const answer = text(host.mc_path(bytes(source), bytes(arm), bytes(subject)));
                replies += answer + "\n";
                return answer;
            }
            for (const arm of match.split(/(?=^arm\|)/m).slice(1)) {
                const [header, test] = probe(arm).split("\n");
                assert.ok(test, name + " " + header);
                const [tag, type, access] = header.split("|");
                const nodes = arm.split("\n").filter(line => line.startsWith("node|")).map(line => line.split("|"));
                const dense = nodes.length === 1 && nodes[0][3] === "constructor" && !arm.includes("\nguard|");
                assert.equal(tag, dense ? nodes[0][5].split(".c")[1] : "-", name);
                assert.equal(test.split(" || ").length, arm.split("\nalternative|").length - 1, name);
                assert.equal(type !== "-", arm.includes("\nbinding|"), name);
                arms.push({ type, access, test });
                count++;
                for (const corrupt of mutations(name, arm)) {
                    const error = "error[E2S235]: invalid checked ADT pattern link at byte " + arm.split("|")[3];
                    assert.equal(probe(corrupt), error, name);
                    rejected++;
                }
            }
        }
        assert.ok(arms.length, name);
        programs.set(name, arms);
        fs.writeFileSync(batch, queries);
        for (const seed of seeds) assert.equal(run(seed, "--mc-paths", file, batch), replies, name + " " + seed);
    }
    assert.ok(programs.has("early"));
    assert.equal(rejected, 45);
    assert.equal(rejectedPlans, 11);
    const role = (name, i) => {
        const { type, access } = programs.get(name)[i];
        return [type, access];
    };
    assert.deepEqual(role(literals.name, 2), ["Int", "kofun_match_value.payload"]);
    assert.deepEqual(role(record.name, 0), ["Row", "kofun_match_value.payload_One"]);
    assert.deepEqual(role("concrete-record", 0), ["Box[Int]", "kofun_match_value.payload_Wrap.payload_Full"]);
    assert.deepEqual(role("generic-swap", 0), ["Int", "kofun_match_value.payload_Hold.payload_Right"]);
    assert.deepEqual(role("generic-swap", 2), ["Int", "kofun_match_value.payload_Hold.payload_Left"]);
    assert.deepEqual(role("rematch-binding", 1), ["Opt[Int]", "kofun_match_value"]);
    fs.writeFileSync(path.join(work, "path-conditions.c"), conditions(programs));
    console.log(`PASS: ${count} path decisions in ${inputs.length} sources and ` +
        `${rejected} rejected HIR mutations, ${rejectedPlans} rejected plans`);
}
