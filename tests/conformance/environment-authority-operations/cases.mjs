// #1922. Source-level checks. The static answers below are independent
// of the private queries and the runtime conformance model.
import assert from "node:assert/strict";
import { bytes } from "../../../bootstrap/stage2/host-driver.mjs";

export const cases = [];
function sample(name, source, code, data = {}) {
    assert.ok(!cases.some(item => item.name === name), name);
    cases.push({ name, source, code, ...data });
}
const accepted = (name, source, facts, owner = "main") =>
    sample(name, source, "E2S10", { facts, owner });
function span(source, expression) {
    const start = bytes(source).indexOf(expression);
    assert.ok(start >= 0, expression);
    return [start, start + expression.length];
}
function missing(name, source, expression = "Environment.get(k)", eligible = null) {
    const primary = span(source, expression);
    const message = "environment read requires an EnvironmentAuthority argument; " +
        "io permission does not grant authority; `Environment.get` at bytes " + primary.join("..");
    sample(name, source, "E350", { primary, message, eligible });
}
function denied(name, source, call, origin, detail, eligible = null) {
    const primary = span(source, call);
    const related = span(source, origin);
    const message = "environment authority " + detail + " at bytes " + primary.join("..") +
        "; authority derived at bytes " + related.join("..");
    sample(name, source, "E351", { primary, message, eligible, related: [...related, "authority derived here"] });
}

// #1246. The first forcing call is selected independently of declaration
// order. Specify its owner and the owners of all authorized reads.
export function impure(name, source, boundary, owner, owners) {
    const start = span(source, "fn " + boundary + "(")[0];
    const primary = [start, start + 2];
    const reads = [...bytes(source).matchAll(/Environment\.get\([^()]*\)/g)];
    assert.equal(owners.length, reads.length, name);
    const origins = reads.map(({ index, 0: call }, i) =>
        ({ owner: owners[i], span: [index, index + call.length] }));
    const selected = origins.find(row => row.owner === owner);
    assert.ok(selected, name);
    const message = "environment read is impure; this boundary does not admit io; " +
        "`pure fn " + boundary + "` at bytes " + primary.join("..") +
        "; `Environment.get` in `" + owner + "` at bytes " + selected.span.join("..");
    return { name, source, code: "E356", message, primary, origins,
        related: [...selected.span, "environment read here"] };
}

const root = "fn main(take root: RootAuthority) -> Int";
const two = "API_HOST,DB_URL";
const parse = key => "parse|-|" + key + "|ok|" + key + "|-|-";
const grant = keys => "authorize|-|" + keys + "|ok|" + keys + "|-|-";
const read = (keys, key, state = "member") => "get|" + keys + "|" + key + "|" + state + "|-|-|-";
const pair = [parse("API_HOST"), parse("DB_URL")];
const authorized = [...pair, grant(two)];
const dynamic = "parse|-|?|dynamic|?|-|-";
const match = (call, ok, body, error, onError = "return 1") =>
    `match take ${call} {
        Ok(${ok}) => { ${body} },
        Err(${error}) => { ${onError} },
    }`;
const program = (body, signature = root) => `# 分割と読み取り
${signature} {
    ${body}
    return 0
}
`;
function main(body, list = "a, b", signature = root) {
    const auth = match(`Environment.authorize(edit root, [${list}])`, "all", body, "denied");
    const second = match('EnvironmentKey.parse("DB_URL")', "b", auth, "badB");
    return program(match('EnvironmentKey.parse("API_HOST")', "a", second, "badA"), signature);
}
const get = (authority, key = "a") => `let reply = Environment.get(${authority}, ${key})`;
const split = (list, body) => match(`Environment.partition(take all, [${list}])`, "p", body, "failed");
const restrict = (list, body) => match(`Environment.restrict(take all, [${list}])`, "part", body, "failed");
const partition = (left, right) => `partition|${two}|${left}|ok|${left}|${right}|-`;
const limit = keys => `restrict|${two}|${keys}|ok|${keys}|-|-`;
const part = "Environment.partition(take all, [a])";

for (const [list, selected, rest] of [
    ["", "", two], ["a", "API_HOST", "DB_URL"], ["b", "DB_URL", "API_HOST"], ["b, a", two, ""],
]) {
    const name = selected || "empty";
    const field = list.includes("a") ? "delegated" : "remainder";
    const body = split(list, get("p." + field));
    const result = [...authorized, partition(selected, rest),
        read(field === "delegated" ? selected : rest, "API_HOST")];
    accepted("partition-" + name, main(body), result);
    accepted("reverse-" + name, main(body, "b, a"), result);
    const use = selected ? get("part", list.includes("a") ? "a" : "b") : "return 3";
    const facts = [...authorized, limit(selected)];
    if (selected) facts.push(read(selected, list.includes("a") ? "API_HOST" : "DB_URL"));
    accepted("restrict-" + name, main(restrict(list, use)), facts);
}

const ordinary = "fn helper() -> Int { return 3 }\n";
const both = main(split("a", get("p.delegated") + " let other = Environment.get(p.remainder, b)"));
const bothFacts = [...authorized, partition("API_HOST", "DB_URL"),
    read("API_HOST", "API_HOST"), read("DB_URL", "DB_URL")];
accepted("two-reads", both, bothFacts);
accepted("before", ordinary + both, bothFacts);
accepted("after", both + ordinary, bothFacts);
cases.push(impure("pure-read", "pure " + both.slice(both.indexOf("fn main")),
    "main", "main", ["main", "main"]));
accepted("stored-read", main("let r = Environment.partition(take all, [a]) " +
    match("r", "p", get("p.delegated"), "failed")), bothFacts.slice(0, -1));
accepted("duplicate", main("return 0", "a, a"), [...pair, "authorize|-|-|DuplicateEnvironmentKey|-|-|-"]);
accepted("empty", main("return 0", ""), [...pair, grant("")]);
accepted("duplicate-before-widen", main("let result = Environment.restrict(take all, [b, b])", "a"),
    [...pair, grant("API_HOST"), "restrict|API_HOST|-|DuplicateEnvironmentKey|-|-|API_HOST"]);
const validKey = "A".repeat(255);
for (const key of [validKey, validKey + "B", "x", "", "9", "API-HOST", "名前"]) {
    const keyFact = key === validKey ? parse(key) : "parse|-|-|InvalidEnvironmentKey|-|-|-";
    accepted("literal-" + cases.length, program(`let k = EnvironmentKey.parse("${key}")`), [keyFact]);
}

const unknownSignature = "fn fetch(read a: EnvironmentAuthority, read k: EnvironmentKey) -> Int";
const dynamicRead = program(get("a", "k"), unknownSignature);
accepted("read-unknown", dynamicRead, [read("?", "?", "dynamic")], "fetch");
cases.push(impure("pure-unknown", dynamicRead.replace("fn fetch", "pure fn fetch"),
    "fetch", "fetch", ["fetch"]));
const textInput = "fn fetch(edit root: RootAuthority, read name: Text) -> Int";
const dynamicGrant = main(get("all", "b"), "a", textInput).replace('"API_HOST"', "name");
accepted("dynamic-grant", dynamicGrant, [dynamic, pair[1], "authorize|-|?|dynamic|?|-|-",
    read("?", "DB_URL", "dynamic")], "fetch");

for (const operation of ["restrict", "partition"]) {
    const access = operation === "partition" ? "target.delegated" : "target";
    const call = `Environment.${operation}(take all, [a])`;
    const take = match(call, "target", get(access, "b"), "failed", get("failed.authority", "b"));
    const body = main(take, "b", textInput).replace('"API_HOST"', "name");
    const rest = operation === "partition" ? "?" : "-";
    accepted("dynamic-" + operation, body, [dynamic, pair[1], grant("DB_URL"),
        `${operation}|DB_URL|?|dynamic|?|${rest}|DB_URL`, read("?", "DB_URL", "dynamic"),
        read("DB_URL", "DB_URL")], "fetch");
    const from = "Environment.authorize(edit root, [a])";
    const attempt = `Environment.${operation}(take all, [b])`;
    for (const prefix of ["", "pure "]) {
        const source = main("let res = " + attempt, "a", prefix + root);
        denied("widen-" + prefix.trim() + operation, source, attempt, from, "cannot widen from {API_HOST} to {DB_URL}");
    }
}
for (const prefix of ["", "pure "]) {
    denied("outside-" + prefix.trim(), main(split("a", get("p.delegated", "b")), "b, a", prefix + root),
        "Environment.get(p.delegated, b)", part, "{API_HOST} does not grant read access to DB_URL");
    denied("remainder-" + prefix.trim(), main(split("a", get("p.remainder")), "a, b", prefix + root),
        "Environment.get(p.remainder, a)", part, "{DB_URL} does not grant read access to API_HOST");
    denied("none-" + prefix.trim(), main(get("all"), "", prefix + root),
        "Environment.get(all, a)", "Environment.authorize(edit root, [])", "{} does not grant read access to API_HOST");
    const signature = prefix + "fn example(read k: EnvironmentKey) -> Int";
    const readCall = "Environment.get(k)";
    missing("direct-" + prefix.trim(), program("let r = " + readCall, signature));
    missing("match-" + prefix.trim(), program(match(readCall, "v", "return 3", "failed"), signature));
    missing("stored-" + prefix.trim(), program("let r = " + readCall + " " +
        match("r", "v", "return 3", "failed"), signature));
}
const nested = 'Environment.get(EnvironmentKey.parse("API_TOKEN")?)';
missing("rfc", `pure fn load() -> Text { return ${nested}? }\n`, nested);

const stored = "let r = Environment.authorize(edit root, []) ";
const consume = match("r", "g", "let x = 1", "e", "let x = 2");
accepted("per-branch", program(stored + `if true { ${consume} } else { ${consume} }`), [grant("")]);
accepted("per-iteration", program(`while false { ${stored} ${consume} }`), [grant("")]);
sample("twice", program(stored + consume + " " + consume), "E354");
sample("loop-carried", program(stored + `while false { ${consume} }`), "E354");
sample("reused-parent", main(split("a", get("all"))), "E354");
sample("failed-parent", main(match(part, "p", "return 0", "e", get("all"))), "E354");
sample("copy", main("let other = all"), "E353");
const partial = "take p.delegated";
const partialSource = main(split("a", "let r = Environment.restrict(take p.delegated, [a])"));
sample("partial", partialSource, "E2S122", { primary: span(partialSource, partial) });
sample("variant", both.replace("Err(failed)", "Ok(failed)"), "E2S236");
sample("wrong-payload", both.replace("p.delegated", "p"), "E2S15");
sample("out-of-scope", main("return 1").replace("    return 0", "    " + get("all") + " return 0"), "E2S35");
sample("prior-type", program("let other: Bool = 3 let g = Environment.get(k)",
    "fn f(read k: EnvironmentKey) -> Int"), "E2S15");
sample("precedence", main("let ignored = Environment.get(a) " + get("all", "b"), "a"), "E351");

for (const [name, call, code] of [
    ["zero", "Environment.get()", "E2S17"],
    ["excess", "Environment.get(a, k, k)", "E2S17"],
    ["one-not-key", "Environment.get(a)", "E2S15"],
    ["number", "Environment.get(1)", "E2S15"],
    ["projection", 'Environment.get(EnvironmentKey.parse("KEY"))', "E2S15"],
    ["unknown", "Environment.get(unknown)", "E2S35"],
    ["key-mode", "Environment.get(take k)", "E2S15"],
    ["read-mode", "Environment.get(edit a, k)", "E2S15"],
    ["borrowed", "Environment.restrict(take a, [k])", "E2S15"],
    ["missing-take", "Environment.partition(a, [k])", "E2S15"],
    ["parse-type", "EnvironmentKey.parse(42)", "E2S15"],
    ["parse-arity", 'EnvironmentKey.parse("A", "B")', "E2S17"],
    ["plus", 'EnvironmentKey.parse("A") + 1', "E2S15"],
    ["quotient", 'EnvironmentKey.parse("A") // 2', "E2S15"],
    ["power", 'EnvironmentKey.parse("A") ** 2', "E2S15"],
    ["range", 'EnvironmentKey.parse("A") .. 2', "E2S15"],
    ["compare", 'EnvironmentKey.parse("A") == 1', "E2S15"],
]) sample(name, program("let answer = " + call, unknownSignature), code);
for (const [name, args] of [
    ["edit", "root, []"], ["mode", "take root, []"], ["bad-list", "edit root, [42]"],
    ["no-list", "edit root, 1"], ["text-list", 'edit root, ["API_HOST"]'],
]) sample("authorize-" + name, program(`let r = Environment.authorize(${args})`), "E2S15");
sample("list-type", program("let r = Environment.restrict(take a, [1])",
    "fn f(take a: EnvironmentAuthority) -> Int"), "E2S15");
sample("shadow", program("let r = Environment.get(k)",
    "fn f(read k: EnvironmentKey, read Environment: Int) -> Int"), "E2S35");
sample("forged", program("let g: EnvironmentAuthority = 1 let r = Environment.get(g, k)",
    "fn f(read k: EnvironmentKey) -> Int"), "E352");
sample("early-list", program("let r = Environment.get(k)",
    "fn f(read keys: List[EnvironmentKey], read k: EnvironmentKey) -> Int"), "E2S157");
sample("early-local-list", program("let keys: List[EnvironmentKey] = [] let r = Environment.authorize(edit root, keys)"),
    "E2S157");
sample("user-name", "fn Environment() -> Int { return 0 }\n" + dynamicRead, "E2S35");
sample("other-scope", both.replace("Environment.partition", "environment.partition"), "E2S35");

const discarded = body => program(match("Environment.authorize(edit root, [])", "_", body, "_"));
accepted("wildcard", discarded("return 1"), [grant("")]);
sample("wildcard-consume", discarded("let r = Environment.restrict(take _, [])"), "E2S35");
sample("wildcard-copy", discarded("let copy = _"), "E2S35");
sample("wildcard-key", program(match('EnvironmentKey.parse("A")', "_",
    "let r = Environment.authorize(edit root, [_])", "err")), "E2S35");

const either = `if true { ${consume} } else { ${consume} }`;
const early = `if true { ${consume} return 1 } ${consume}`;
const joined = `if true { ${consume} } ${consume}`;
accepted("owned-early", program(stored + early), [grant("")]);
sample("owned-joined", program(stored + joined), "E354");
for (const [name, init, signature, facts, owner] of [
    ["parse", 'EnvironmentKey.parse("HOST")', root, [parse("HOST")], "main"],
    ["get", "Environment.get(a, k)", unknownSignature, [read("?", "?", "dynamic")], "fetch"],
]) {
    const unit = body => program("let r = " + init + " " + body, signature);
    accepted(name + "-branches", unit(either), facts, owner);
    accepted(name + "-early", unit(early), facts, owner);
    // The current flow graph rejects jumps before its loop analysis.
    for (const jump of ["break", "continue"]) {
        const source = unit(`while true { ${consume} ${jump} }`);
        sample(name + "-" + jump, source, "E2S236", { primary: span(source, jump) });
    }
    for (const [path, body] of [["joined", joined], ["twice", consume + " " + consume],
        ["loop", `while false { ${consume} }`]]) {
        const source = unit(body);
        const first = bytes(source).indexOf("take r {");
        const last = bytes(source).lastIndexOf("take r {");
        assert.ok(first > 0 && last >= first);
        sample(name + "-" + path, source, "E2S123", {
            primary: [last, last + 6], related: [first, first + 6, "first moved by `take`"],
        });
    }
}

const parseOnly = key => `fn main() -> Int { let v = EnvironmentKey.parse("${key}") return 0 }\n`;
accepted("parse-only", parseOnly("DEMO"), [parse("DEMO")]);
accepted("same-a", parseOnly("API_HOST"), [parse("API_HOST")]);
// Keep the input size but move the tokens. A fresh input can occupy the
// preceding unit's storage, including the exact same byte count.
const movedParse = parseOnly("DB_URL").replace("let v", "let   v");
assert.equal(movedParse.length, parseOnly("API_HOST").length);
accepted("same-b", movedParse, [parse("DB_URL")]);
for (const name of ["authorize", "restrict", "partition"]) {
    const input = name === "authorize" ? "edit root: RootAuthority" : "take a: EnvironmentAuthority";
    const signature = `fn f(${input}, read k: EnvironmentKey) -> Int`;
    const source = program(`let v = Environment.${name}(${input.split(":")[0]}, [k])`, signature);
    const parent = name === "authorize" ? "-" : "?";
    const rest = name === "partition" ? "?" : "-";
    accepted("unknown-" + name, source, [`${name}|${parent}|?|dynamic|?|${rest}|${parent}`], "f");
}

for (const size of [256, 257]) {
    const list = Array(size).fill("a").join(", ");
    const error = size === 256 ? "DuplicateEnvironmentKey" : "EnvironmentAuthorityKeyLimitExceeded";
    accepted("limit-" + size, main("return 0", list), [...pair, `authorize|-|-|${error}|-|-|-`]);
}
const parseCall = 'EnvironmentKey.parse("DEMO")';
for (const nested of [false, true]) {
    const expr = nested ? "Environment.get(a, " + parseCall + "?)" : parseCall + "?";
    const source = program("let result = " + expr, unknownSignature);
    const [start, end] = span(source, parseCall);
    sample(nested ? "propagation-inner" : "propagation", source, "E2S221",
        { primary: [end, end + 1], related: [start, end, "operand"] });
}

// Distinct functions can have identical names for their inputs. Resolution
// must follow the declaration, even if the enclosing functions swap places.
const lookup = dynamicRead.replace("fn fetch", "fn lookup");
const noise = "fn identity(x: Int) -> Int { return x }\n";
const unknownReads = Array(2).fill(read("?", "?", "dynamic"));
accepted("owners-fetch-first", dynamicRead + noise + lookup, unknownReads, ["fetch", "lookup"]);
accepted("owners-lookup-first", lookup + noise + dynamicRead, unknownReads, ["lookup", "fetch"]);
accepted("owners-noise-first", noise + lookup + dynamicRead, unknownReads, ["lookup", "fetch"]);
accepted("owners-noise-last", dynamicRead + lookup + noise, unknownReads, ["fetch", "lookup"]);

// Rejection is per operation. An independent valid call still has a
// checked effect origin, even though this unit will not be published.
for (const earlier of [true, false]) {
    const order = earlier ? "before" : "after";
    const alongside = (good, bad) => earlier ? good + " " + bad : bad + " " + good;
    const invalid = program(alongside(get("a", "k"), "let bad = Environment.get(k)"), unknownSignature);
    missing("sibling-missing-" + order, invalid, "Environment.get(k)",
        { owner: "fetch", span: span(invalid, "Environment.get(a, k)") });
    const outside = main(alongside(get("all"), "let bad = Environment.get(all, b)"), "a");
    denied("sibling-denied-" + order, outside, "Environment.get(all, b)",
        "Environment.authorize(edit root, [a])", "{API_HOST} does not grant read access to DB_URL",
        { owner: "main", span: span(outside, "Environment.get(all, a)") });
}

// The value namespace includes constructors on either side of the use.
// Neither the qualifier nor the Result pattern can select a user value.
for (const [label, declaration, source, code] of [
    ["qualifier", "type Tag = | Other | Environment", dynamicRead, "E2S35"],
    ["generic-qualifier", "type Tag[T] = | Other | Environment(item: T)", dynamicRead, "E2S35"],
    ["key-qualifier", "type Tag = | Other | EnvironmentKey", parseOnly("DEMO"), "E2S35"],
    ["ok-value", "type Tag = | Other | Ok(item: Int)", both, "E2S15"],
    ["err-value", "type Tag[T] = | Other | Err(item: T)", both, "E2S15"],
    ["ok-function", "fn Ok(x: Int) -> Int { return x }", both, "E2S15"],
]) {
    sample("shadow-before-" + label, declaration + "\n" + source, code, { noEffects: true });
    sample("shadow-after-" + label, source + declaration + "\n", code, { noEffects: true });
}
accepted("unrelated-constructors", "type Tag = | Other | EnvironmentTag\n" + both, bothFacts);

// A nested constructor may shadow a parameter, a stored Result or the
// operation qualifier. Arm declarations must also be visible in guards.
const armName = "type T = | A(n: Int) | B\n";
const outerText = armName + "fn f(read n: Text) -> Int { let v: T = A(1) match v { " +
    "A(p) => { let r = EnvironmentKey.parse(n) return 1 }, B => { return 0 }, } return 0 }\n" +
    "fn main() -> Int { return 0 }\n";
accepted("outer-text", outerText, [dynamic], "f");
const innerInt = outerText.replace("A(p)", "A(n)");
const argument = span(innerInt, "parse(n)")[0] + 6;
sample("arm-int", innerInt, "E2S15", { noEffects: true,
    message: "environment operation expects Text at byte " + argument });
const innerText = 'type T[V] = | A(n: V) | B\nfn main() -> Int { let v: T[Text] = A("KEY") ' +
    'match v { A(n) => { let result = EnvironmentKey.parse(n) return 2 }, B => { return 0 }, } return 0 }\n';
accepted("arm-text", innerText, [dynamic]);
accepted("arm-shadows-int", innerText.replace("main()", "helper(n: Int)") +
    "fn main() -> Int { return 0 }\n", [dynamic], "helper");
const localHead = innerText.replace("A(n)", "A(EnvironmentKey)").replace("parse(n)", 'parse("KEY")');
sample("arm-operation-name", localHead, "E2S35", { noEffects: true,
    message: "unknown lexical binding `EnvironmentKey` at byte " + span(localHead, "EnvironmentKey.parse")[0] });
const guardArm = armName + 'fn main() -> Int { let r = EnvironmentKey.parse("A") let v: T = A(1) ' +
    "match v { A(r) if r > 0 => { return 1 }, _ => { return 0 }, } return 0 }\n";
accepted("arm-guard", guardArm, [parse("A")]);
accepted("arm-body", guardArm.replace(" if r > 0", "").replace("return 1", "return r"), [parse("A")]);

// The private checking view defers an opaque parameter's carrier refusal.
// It must still reject a numeric use before an unrelated missing grant.
const keyParameter = "fn f(read k: EnvironmentKey) -> Int { ";
const mainUnit = "fn main() -> Int { return 0 }\n";
function invalidKeyOperator(name, source, operator, search) {
    const start = span(source, search)[0] + search.indexOf(operator);
    sample(name, source, "E2S15", { noEffects: true, primary: [start, start],
        message: "operator `" + operator + "` is not defined on EnvironmentKey at byte " + start });
}
for (const [label, test, op] of [
    ["left", "k > 0", ">"], ["right", "0 < (k)", "<"],
    ["text", 'k == "bad"', "=="], ["group", "(k + 1) > 0", "+"],
    ["right-sum", "1 + k > 0", "+"], ["local", "z > 0", ">"],
]) {
    const setup = label === "local" ? "let z = k " : "";
    invalidKeyOperator("key-operator-" + label, keyParameter + setup + "if " + test +
        " { return 1 } let r = Environment.get(k) return 0 }\n" + mainUnit, op, test);
}
const keyGuard = armName + keyParameter + 'let r = EnvironmentKey.parse("A") let v: T = A(1) ' +
    "match v { A(k) if k > 0 => { return 1 }, _ => { return 0 }, } return 0 }\n" + mainUnit;
accepted("key-shadow-guard", keyGuard, [parse("A")], "f");
invalidKeyOperator("key-outer-guard", keyGuard.replace("A(k)", "A(n)"), ">", "k > 0");
