// #1246. Effects from checked reads across the operation, ownership and
// purity checks. The operation gate runs the entire signature corpus.
import assert from "node:assert/strict";
import { bytes } from "../../../bootstrap/stage2/host-driver.mjs";
import { cases as operations, impure } from "../environment-authority-operations/cases.mjs";

function sample(name) {
    const item = operations.find(row => row.name === name);
    assert.ok(item, name);
    return item;
}
export const cases = [
    "two-reads", "read-unknown", "pure-read", "pure-unknown", "dynamic-grant",
    "direct-pure", "stored-pure", "match-pure", "rfc", "widen-purerestrict",
    "widen-purepartition", "outside-pure", "none-pure", "remainder-pure",
    "prior-type", "precedence", "read-mode", "one-not-key", "user-name",
    "shadow", "unknown", "excess", "list-type",
].map(sample);
const dynamic = "get|?|?|dynamic|-|-|-";
const signature = "(read of a: EnvironmentAuthority, read key k: EnvironmentKey) -> Int";
const args = "(of: a, key: k)";
const fetch = "fn fetch" + signature + " { let v = Environment.get(a,k) return 3 }";
const late = "fn late" + signature + " { let r = Environment.get(a, k) return 2 }";
const sink = "fn sink(x: Int) -> Int { return x }";
const call = "fetch" + args;
const forward = "fn hop" + signature + " { return " + call + " }";
const back = "fn back" + signature + " { return ping" + args + " }";
const ring = "if true { return back" + args + " } ";
const cycle = "fn ping" + signature + " { " + ring + "return " + call + " }";
const loop = "fn ping" + signature + " { return back" + args + " }";
const transit = "hop" + args;
// Keep an unrelated read in scope. Moving its declaration must not
// change the diagnostic or make an unrelated recursive component impure.
for (const [label, helpers, body, owner] of [
    ["chain", [forward], "return " + transit, "fetch"],
    ["discard", [forward], transit + " return 0", "fetch"],
    ["nested", [sink, forward], "sink(sink(" + transit + ")) return 3", "fetch"],
    ["cycle", [cycle, back], "return back" + args, "fetch"],
    ["sibling", [cycle, back], "let r = back" + args + " return late" + args, "fetch"],
    ["first", [], "let r = late" + args + " return " + call, "late"],
    ["direct", [], "let r = late" + args + " let s = Environment.get(a,  k) return r", "guard"],
    ["unrelated", [loop, back], "return ping" + args, null],
    ["shadow-binding", [sink], "let fetch = 42 return sink(fetch)", null],
    ["branch", [sink], "if true { let fetch = 42 return sink(fetch) } return " + call, "fetch"],
    ["label", ["fn f(fetch n: Int) -> Int { return n }"], "return f(fetch: 5)", null],
    ["argument", ["fn f(fetch n: Int) -> Int { return n }"], "return f(fetch: " + call + ")", "fetch"],
]) {
    for (const reverse of [false, true]) {
        const name = label + (reverse ? "-reversed" : "");
        const guard = "pure fn guard" + signature + " { # 呼び出し\n    " + body + "\n}";
        const parts = [fetch, late, ...helpers, guard];
        const owners = ["fetch", "late"];
        if (owner === "guard") owners.push("guard");
        if (reverse) { parts.reverse(); owners.reverse(); }
        const source = parts.join("\n") + "\nfn main() -> Int { return 0 }\n";
        if (owner) cases.push(impure(name, source, "guard", owner, owners));
        else cases.push({ name, source, code: "E2S10", facts: [dynamic, dynamic], owner: owners });
        if (label === "discard" || label === "nested" || label === "direct") {
            cases.push({ name: "ordinary-" + name, source: source.replace("pure fn", "fn"),
                code: "E2S10", facts: owners.map(() => dynamic), owner: owners });
        }
    }
}

const pattern = "type T = | A(n: Int) | B\n" + fetch + "\n" +
    "pure fn quiet() -> Int { let v: T = A(1) " +
    "match v { A(fetch) => { return fetch }, B => { return 0 }, } return 0 }\n" +
    "fn main() -> Int { return 0 }\n";
cases.push({ name: "pattern", source: pattern, code: "E2S10", facts: [dynamic], owner: "fetch" });

for (const label of ["dynamic-grant", "stored-read", "partition-API_HOST", "reverse-API_HOST"]) {
    const { source, owner } = sample(label);
    cases.push(impure("pure-" + label, source.replace("fn " + owner, "pure fn " + owner), owner, owner, [owner]));
}

for (const label of ["parse-only", "unknown-authorize", "unknown-restrict", "unknown-partition",
    "duplicate", "empty", "limit-256", "limit-257"]) {
    const item = sample(label);
    cases.push({ ...item, name: "pure-" + label, source: item.source.replace("fn ", "pure fn "), noEffects: true });
}

// A valid sibling keeps its effect origin even if a different operation
// fails. Insert the annotation and shift all checked spans by five bytes.
for (const operation of ["missing", "denied"]) {
    for (const order of ["before", "after"]) {
        const item = sample("sibling-" + operation + "-" + order);
        const shift = ([start, end, ...rest]) => [start + 5, end + 5, ...rest];
        const message = item.message.replace(/(\d+)\.\.(\d+)/g, (_, a, b) => shift([+a, +b]).join(".."));
        cases.push({ ...item, name: "pure-" + item.name, source: item.source.replace("fn ", "pure fn "),
            primary: shift(item.primary), related: item.related && shift(item.related), message,
            eligible: { owner: item.eligible.owner, span: shift(item.eligible.span) } });
    }
}

const read = "let value = Environment.get(a, k) ";
const take = "match take value { Ok(v) => { let x = 0 }, Err(e) => { let y = 1 }, } ";
const head = "# 優先順位\npure fn guard(read a: EnvironmentAuthority, read k: EnvironmentKey) -> Int";
for (const [name, body, code, signature = head] of [
    ["forge", "let fake: EnvironmentAuthority = 1 return 0", "E352"],
    ["copy", "let other = a return 0", "E353"],
    ["reuse", "let p = Environment.partition(take a, [k]) let q = Environment.get(a, k) return 0",
        "E354", head.replace("read a:", "take a:")],
    ["escape", "return a", "E355", head.replace("-> Int", "-> EnvironmentAuthority")],
    ["host", "print(0) return 0", "E2S176"],
    ["type", "let nope: Bool = 3 return 0", "E2S15"],
    ["mode", "let wrong = Environment.get(edit a, k) return 0", "E2S15"],
    ["arity", "let bad = Environment.get(a, k, k) return 0", "E2S17"],
    ["binding", "let bad = Environment.get(unknown) return 0", "E2S35"],
    ["twice", take + take + "return 0", "E2S123"],
    ["propagation", 'let x = EnvironmentKey.parse("DB_URL")? return 0', "E2S221"],
]) {
    // A read alone would reach E356. A missing grant before that read
    // would issue E350. Each earlier authority error must win over both.
    const prior = /^E35[2-5]$/.test(code) ? ["", "let ignored = Environment.get(k) "] : [""];
    for (const prefix of prior) addPriorityCase(name, code, signature, prefix, body);
}
function addPriorityCase(name, code, signature, prefix, body) {
    const source = signature + " { " + prefix + read + body + " }\n";
    const doc = bytes(source);
    const item = { name: prefix ? name + "-over-missing" : name, source, code };
    const point = at => [at, at];
    if (name === "forge") item.primary = point(doc.indexOf("1 return"));
    if (name === "copy") item.primary = point(doc.indexOf("a return"));
    if (name === "type") item.primary = point(doc.indexOf("3 return"));
    if (name === "host") item.primary = point(doc.indexOf("fn guard"));
    if (name === "escape") {
        const use = doc.indexOf("return a") + "return ".length;
        const decl = doc.indexOf("a: ");
        item.primary = [use, use + 1];
        item.related = [decl, decl + 1, "borrowed here"];
    }
    if (name === "reuse") {
        const use = doc.lastIndexOf("a, k");
        const at = doc.indexOf("take a,");
        item.primary = [use, use + 1];
        item.related = [at, at + 6, "transferred by `take`"];
    }
    if (name === "twice") {
        const first = doc.indexOf("take value"), last = doc.lastIndexOf("take value");
        item.primary = [last, last + 10];
        item.related = [first, first + 10, "first moved by `take`"];
    }
    if (name === "propagation") {
        const end = doc.indexOf("?");
        item.primary = [end, end + 1];
        item.related = [doc.indexOf("EnvironmentKey.parse"), end, "operand"];
    }
    cases.push(item);
}
const discarded = sink + "\n" + fetch + "\npure fn guard" + signature + " { sink(1) return " + call + " }\n";
const at = bytes(discarded).indexOf("sink(1)");
cases.push({ name: "ordinary-discard-error", source: discarded, code: "E2S223", primary: [at, at] });
export const mixed = [
    ["forge-over-missing", "copy-over-missing", "pure-unknown", "reuse-over-missing",
        "escape-over-missing", "pure-sibling-missing-before", "forge-over-missing"],
    ["chain", "pure-unknown", "direct-pure", "read-unknown", "copy", "outside-pure", "chain"],
    ["cycle", "unrelated", "host", "shadow-binding", "branch", "cycle-reversed", "unrelated"],
    ["pure-read", "two-reads", "pure-sibling-denied-after", "pure-read", "pure-sibling-missing-before"],
];

// A bad diagnostic or a stale effect must fail the same checks even when
// both optimizations happen to agree.
export function proveBoundary(item, report, parse) {
    if (item.name !== "sibling-reversed") return;
    const reject = change => {
        const candidate = { ...report, ...change };
        assert.notDeepEqual(candidate, report);
        assert.throws(() => parse(item, candidate), assert.AssertionError);
    };
    reject({ stdout: report.stdout.replace("`fetch`", "`late`") });
    reject({ stderr: report.stderr.replace(/diagnostic\|E356\|\d+/, "diagnostic|E356|0") });
    reject({ stderr: report.stderr.replace(/related\|.*\n/, "") });
    reject({ stderr: report.stderr.replace(/input\|io\|[a-f0-9]+\|[a-f0-9]+/, "input|io|other|owner") });
    reject({ stderr: report.stderr + "io|unapproved\n" });
}
