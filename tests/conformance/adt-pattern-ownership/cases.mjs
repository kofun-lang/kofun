// #1285. Each expected path is stated independently of the trace. The
// marker § fixes a diagnostic byte in the source before the marker is removed.
import assert from "node:assert/strict";
import { limitCases } from "../adt-pattern-hir/limits.mjs";
import { budget } from "../adt-pattern-hir/refusals.mjs";

const opt = "type Opt[T] = | None | Some(value: T)";
const sameName = { declarations: opt + "\ntype Wrap = | Vacant | Envelope(word: Text)\n" +
    "fn Envelope(read word: Text) -> Int { return 5 }" };
const detail = { declarations: "type Detail = { word: Text, count: Int }\n" +
    "type Packet = | Empty | Full(d: Detail)", type: "Packet", pattern: "Full(x)" };
const boxDetail = { declarations: "type Detail[T] = { word: T, count: Int }\n" +
    "type Packet = | Empty | Full(d: Detail[Text])", type: "Packet", pattern: "Full(x)" };
const envelope = { declarations: opt + "\ntype Envelope = { word: Text }" };
const box = { declarations: opt + "\ntype Box[T] = { count: Int, word: T }" };
const wrap = "type Wrap = | Done | More(inner: Opt[Text])";
const drain = "fn drain(take word: Text) -> Int { return len(word) }";
const test = "fn test(take word: Text) -> Bool { return true }";
const inspect = "fn inspect(read v: Opt[Text]) -> Int { return 0 }";
const discard = "fn discard(take v: Opt[Text]) -> Bool { return true }";
const terminal = "drop return";
const zero = "_ => { return 0 },";
const unit = (...parts) => [...parts.filter(Boolean), "fn main() {}", ""].join("\n");

function candidate(name, body, options = {}) {
    const { pattern = "Some(x)", guard = "", take = true, mode = take ? "take" : "read",
        type = "Opt[Text]", before = "", after = "", fallback = zero, result = "Int",
        declarations = opt, order = false, value = false } = options;
    const owner = options.owner ?? (take ? "take v" : "v");
    const first = pattern + (guard ? " if " + guard : "") + " => " +
        (value ? body : "{ " + body + " }") + ", ";
    const tail = result === "Text" ? 'return ""' : result === "Packet" ? "return Empty"
        : result.startsWith("Opt[") ? "return None"
        : result.startsWith("Result[") ? "return attempt()" : "return 0";
    const arms = first + fallback;
    const params = (mode ? mode + " v: " + type : "") + (options.extra ?? "");
    const definition = "fn item(" + params + ") -> " + result + " { " + before +
        (value ? "return " : "") + "match " + owner + " { " + arms + " } " +
        after + (value ? "" : tail + " ") + "}";
    const helper = definition.includes("drain(word:")
        ? "fn drain(take word s: Text) -> Int { return len(s) }" : drain;
    const calls = [helper, test, inspect, discard].filter(fn =>
        definition.replaceAll("§", "").includes(fn.slice(3, fn.indexOf("(") + 1)));
    const marked = order ? unit(...calls, definition, declarations) : unit(declarations, definition, ...calls);
    return { name, marked, source: marked.replaceAll("§", "") };
}

function pass(name, body, path, options = {}) {
    const item = candidate(name, body, options);
    const parts = item.marked.split("§");
    assert.equal(parts.length, options.cliDiagnostic ? 2 : 1, name);
    const cliDiagnostic = options.cliDiagnostic &&
        options.cliDiagnostic + " at byte " + Buffer.byteLength(parts[0]);
    const last = options.take === false ? "return" : terminal;
    const events = options.events ?? [path, last];
    return { ...item, events, cli: options.cli, cliDiagnostic, copyType: options.copyType };
}

const innerOpt = leaf => ({ type: "Opt[Opt[" + leaf + "]]", take: false,
    result: "Opt[" + leaf + "]", fallback: "None => { return None }," });
const mixedChoice = { declarations: opt + "\ntype Choice[L, R] = | Left(left: L) | Right(right: R)", take: false };

const guarded = { guard: "len(x) > 0", fallback:
    "Some(y) => { return len(y) }, None => { return 0 },",
    events: ["guard-read rollback move return", "read drop return", terminal] };
const nested = { declarations: opt + "\n" + wrap, type: "Wrap", pattern: "More(Some(x))" };
const tagged = { declarations: "type Tag = | A | B\n" + opt, extra: ", t: Tag" };
const inner = { ...nested, pattern: "More(x)" };
const takeInner = "match take x { Some(y) => { let q = 0 }, _ => { let q = 0 }, }";
const select = "reserve fork transfer else transfer merge";
const copyInner = { declarations: "type Tag = | A | B\ntype Wrap = | Done | More(inner: Tag)",
    type: "Wrap", pattern: "More(x)", copyType: ["Tag", "adt"] };
const ownedBranch = { before: "if n > 0 { ", extra: ", n: Int", pattern: "_", fallback: "" };
const copyBranch = { ...ownedBranch, declarations: "type Packet = | Empty | Full(n: Int)", type: "Packet" };
// The ownership path is valid. Core still expects a constructor in a
// concrete enum initializer, even in a function without a match.
const alias = { cli: "flat", cliDiagnostic: "error[E2S32]: constructor `v` does not belong to enum `Packet`" };
// These paths return before the default return appended by candidate().
const redundant = { cli: "flat", cliDiagnostic: "error[E2S14]: statement follows `return`" };
const siblingTake = "} else { match take v { _ => { let b = 0 }, } } ";
const branch = "if true { let a = drain(x) }";
const read = { take: false };
const text = { result: "Text", fallback: '_ => { return "" },' };
const value = { result: "Text", value: true, fallback: '_ => "",', events: ["result value", "drop value"] };

export function positive() {
    const all = [
        pass("guard", "return drain(take x)", "", guarded),
        pass("guard-reordered", "return drain(take x)", "", { ...guarded, order: true }),
        pass("guard-snapshot", "return drain(x)", "", { ...guarded, cli: "ok",
            guard: "inspect(v) > 0", events: ["rollback move return", "read drop return", terminal] }),
        pass("guard-repeat", "return 0", "", {
            guard: "inspect(v) > 0", cli: "ok",
            fallback: "Some(y) if inspect(v) > 0 => { return 1 }, " + zero,
            events: ["rollback drop return", "rollback drop return", terminal] }),
        pass("preselection", "return len(x)", "", { ...read, guard: "len(x) > 0",
            events: ["guard-read rollback read return", "return"] }),
        pass("read", "return 1", "return", { ...read, cli: "ok" }),
        pass("read-many", "return len(x) + len(x)", "read read return", read),
        pass("derived", 'return (x) + "!"', "read return", { ...read, ...text }),
        pass("compute", 'return drain(x + "!")', "read drop return"),
        pass("pipeline-derived", 'return "!" + x |> drain()', "read drop return"),
        pass("read-owned", "return len(x)", "read return", { ...read, mode: "take" }),
        pass("whole", "return 1", terminal, { cli: "ok" }),
        pass("wildcard", "return 1", terminal, { pattern: "Some(_)" }),
        pass("or", "return 1", "", { pattern: "None | Some(_)", fallback: "", events: [terminal], cli: "ok" }),
        pass("or-read", "return 1", "", { ...read, pattern: "(None | Some(_))", fallback: "",
            events: ["return"] }),
        pass("nested", "return len(x)", "read return", { ...read, ...nested, cli: "ok" }),
        pass("nested-reversed", "return len(x)", "read return", { ...read, ...nested,
            declarations: wrap + "\n" + opt, order: true }),
        pass("nested-match", "match x { Some(y) => { return len(y) }, _ => { return 0 }, } return 1",
            "", { ...read, ...nested, pattern: "More(x)", events: ["read fork return else return merge", "return", "read return", "return"] }),
        pass("nested-transfer", "match take x { Some(y) => { return len(y) }, _ => { return 0 }, } return 1",
            "", { ...nested, pattern: "More(x)", events: ["reserve fork transfer return else transfer return merge",
                terminal, "read drop return", terminal] }),
        pass("nested-guards", "match take x { Some(y) if inspect(x) > 0 => { return len(y) }, " +
            "Some(z) if inspect(x) > 0 => { return len(z) }, _ => { return 0 }, } return 0", "",
            { ...inner, events: ["reserve fork read transfer return else read transfer return else transfer return merge",
                terminal, "rollback read drop return", "rollback read drop return", terminal] }),
        pass("nested-sibling", "if true { " + takeInner + " } else { return inspect(x) } return 0", "",
            { ...inner, cli: "ok", events: ["fork " + select + " else read drop return merge return",
                terminal, "drop end", "drop end"] }),
        pass("nested-twin", "if true { " + takeInner + " } else { " + takeInner + " } return 0", "",
            { ...inner, cli: "ok", events: ["fork " + select + " else " + select + " merge return",
                terminal, "drop end", "drop end", "drop end", "drop end"] }),
        pass("nested-exit", "if true { " + takeInner + " return 1 } return inspect(x)", "",
            { ...inner, cli: "ok", events: ["fork " + select + " return else merge read drop return",
                terminal, "drop end", "drop end"] }),
        pass("nested-copy", "match take x { A => { let a = 0 }, B => { let b = 0 }, } return 0", "",
            { ...copyInner, events: [select + " return", terminal, "drop end", "drop end"] }),
        pass("branch-explicit", "if true { return drain(take x) } return len(x)",
            "fork move return else merge read drop return", { cli: "ok" }),
        pass("nested-live", "match t { A => { return 0 }, B => { let n = len(x) }, } return drain(x)", "",
            { ...tagged, cli: "ok", events: [
                "fork drop return else read merge move return", terminal, "return", "end"] }),
        pass("nested-disjoint", "match t { A => { return drain(x) }, B => { return len(x) }, } return 0", "",
            { ...tagged, events: ["fork move return else read drop return merge", terminal, "return", "return"] }),
        pass("nested-continuing", "match t { A => { let n = drain(x) }, B => { let m = drain(x) }, } return 0", "",
            { ...tagged, events: ["fork move else move merge return", terminal, "end", "end"] }),
        pass("lazy-read", "let b = false && len(x) > 0 return drain(x)", "fork read else merge move return"),
        pass("loop-read", "while len(x) > 0 { return 1 } return 0", "read fork drop return else merge drop return"),
        pass("shadow-arm", "return len(v)", "read drop return", { pattern: "Some(v)" }),
        pass("shadow-local", "let x = 1 return x", terminal),
        pass("local", "return len(x)", "read drop return", { mode: "", before: 'let v: Opt[Text] = Some("x") ' }),
        pass("copy", "return x + x", "copy copy drop return", { type: "Opt[Int]" }),
        pass("copy-option", "return x", "copy return", { ...innerOpt("Int"),
            copyType: ["Opt", "adt", "Int"], cli: "ok" }),
        pass("copy-reversed", "return x", "copy return", { ...innerOpt("Bool"),
            copyType: ["Opt", "adt", "Bool"], cli: "ok", order: true }),
        pass("copy-both", "let a = x return 0", "copy return", { ...mixedChoice,
            type: "Opt[Choice[Int, Bool]]", copyType: ["Choice", "adt", "Int", "Bool"] }),
        pass("copy-read", "return x", "copy return", { type: "Opt[Int]", ...read }),
        pass("copy-bool", "if x { return 1 } return 0", "copy fork drop return else merge drop return",
            { type: "Opt[Bool]" }),
        pass("result", "return x", "result return", text),
        pass("field-read", "return len((x.word))", "read return", { ...read, ...detail }),
        pass("field-copy", "let a = x.count return (x).count", "read read drop return", detail),
        pass("field-expression", 'return drain(x.word + "!")', "read drop return", detail),
        pass("field-typed", "return (x.count)", "read return", { ...read, ...boxDetail }),
        pass("same-name-read", "return Envelope(x)", "read return", { ...read, ...sameName, cli: "ok" }),
        pass("same-name-label", "return Envelope(word: (x))", "read return", { ...read, order: true,
            declarations: sameName.declarations.replace("read word:", "read word w:"), cli: "ok" }),
        pass("same-name-local", "let n: Int = Envelope(x) return n", "read return",
            { ...read, ...sameName, cli: "ok" }),
        pass("record-store", "let a: Envelope = Envelope(word: x) return 0", "move return", envelope),
        pass("generic-store", "let a: Box[Text] = Box[Text](count: len(x), word: ((x))) return 0",
            "read move return", { ...box, order: true }),
        pass("constructed-read", 'let a: Envelope = Envelope(word: x + "!") return len(x)',
            "read read return", { ...read, ...envelope }),
        pass("list-store", 'let a = ["word", (x)] return 0', "move return"),
        pass("list-call", "let a = [len(x)] return drain(x)", "read move return"),
        pass("index-read", "return items[x]", "copy return",
            { ...read, type: "Opt[Int]", extra: ", items: List[Int]" }),
        pass("index-call", "return items[len(x)] + 1", "read return",
            { ...read, extra: ", items: List[Int]" }),
        pass("record-copy", "let a: Box[Int] = Box[Int](count: 1, word: x) return x", "copy copy return",
            { ...read, ...box, type: "Opt[Int]" }),
        pass("grouped-result", "return ((x))", "result return", text),
        pass("value", "x", "", value),
        pass("block-value", "{ x }", "", { ...value, fallback: '_ => { "" },',
            events: ["result end", "drop end"] }),
        pass("max-flow-depth", "if true { ".repeat(16) + "return 0 " + "} ".repeat(16) + "return 0",
            "fork ".repeat(16) + terminal + " else merge".repeat(16) + " " + terminal, { cli: "ok" }),
        pass("both", branch + " else { let b = drain(x) } return 0", "fork move else move merge return"),
        pass("one-returns", "if true { return drain(x) } return len(x)", "fork move return else merge read drop return"),
        pass("chain-all", branch + " else if false { let b = drain(x) } else { let c = drain(x) } return 0",
            "fork move else fork move else move merge merge return"),
        pass("chain-exits", "if true { return drain(x) } else if false { return len(x) } else { return 0 }",
            "fork move return else fork read drop return else drop return merge merge"),
        pass("chain-continues", "if true { return 0 } else if false { return drain(x) } return len(x)",
            "fork drop return else fork move return else merge merge read drop return"),
        pass("both-return", "if true { return 0 } else { return drain(x) }", "fork drop return else move return merge"),
        pass("propagate", "let n: Fixed[2] = attempt()? return attempt()", "drop error drop return",
            { result: "Result[Fixed[2], DecimalError]", fallback: "_ => { return attempt() },",
                declarations: opt + "\nfn attempt() -> Result[Fixed[2], DecimalError] { return Fixed.from_decimal(1.25, Floor) }" }),
        pass("flat-record", "return x.count", "copy return", { ...read, declarations:
            "type Detail = { count: Int, valid: Bool }\ntype Packet = | Empty | Full(d: Detail)",
            type: "Packet", pattern: "Full(x)", copyType: ["Detail", "record"] }),
        pass("flat-enum", "return x", "copy return", { ...read,
            declarations: "type Packet = | Empty | Full(n: Int)", type: "Packet", pattern: "x",
            result: "Packet", fallback: "", events: ["copy return"], copyType: ["Packet", "adt"] }),
        pass("owner-sibling", "let a = 0", "", { ...ownedBranch, events: ["drop end"],
            after: "} else { return inspect(v) } ", cli: "ok" }),
        pass("owner-copy-sibling", "return 1", "", { ...copyBranch, events: [terminal],
            after: "} else { let saved: Packet = §v return 0 } ", ...alias }),
        pass("owner-copy-before", "return 1", "", { ...copyBranch, events: [terminal],
            before: "if n > 0 { let saved: Packet = §v } else { ", after: "} ", ...alias }),
        pass("owner-early", "return 1", "", { ...ownedBranch, events: [terminal],
            after: "} return inspect(v) §", ...redundant }),
        pass("owner-after", "let a = 0", "", { ...ownedBranch, events: ["drop end"],
            after: "return 1 } return inspect(v) §", ...redundant }),
        pass("owner-twins", "let a = 0", "", { ...ownedBranch, events: ["drop end", "drop end"],
            after: siblingTake, cli: "ok" }),
        pass("owner-loop-exit", "return 1", "", { ...ownedBranch, before: "while n > 0 { ",
            after: "} return inspect(v) §", events: [terminal], ...redundant }),
        pass("end", "let n = len(x)", "read drop end"),
        pass("end-moved", "let n = drain(x)", "move end"),
    ];
    for (const [name, operand] of [
        ["bare", "drain(x)"], ["explicit", "drain(take x)"], ["grouped", "drain((x))"],
        ["label", "drain(word: x)"], ["pipe", "x |> drain()"], ["pipe-grouped", "(x) |> drain()"],
    ]) all.push(pass("move-" + name, "return " + operand, "move return"));
    return all;
}

function reject(name, reason, body, options = {}) {
    const item = candidate(name, body, options);
    const parts = item.marked.split("§");
    assert.equal(parts.length, 2, name);
    const at = Buffer.byteLength(parts[0]);
    const diagnostic = "error[" + (options.code ?? "E2S122") + "]: " + reason + " at byte " + at;
    return { ...item, diagnostic, cli: options.cli ?? "error" };
}
function reused(name, binding, body, options = {}) {
    const item = candidate(name, body, options);
    const chunks = item.marked.split("§");
    assert.equal(chunks.length, 3, name);
    const [a, b, c] = chunks;
    const first = Buffer.byteLength(a);
    const second = first + Buffer.byteLength(b);
    const again = c.startsWith("take ");
    const initial = first + Buffer.byteLength(b.startsWith("take ") ? "take " + binding : binding);
    const end = second + Buffer.byteLength(again ? "take " + binding : binding);
    const word = "`" + binding + "`";
    const how = "by `take`";
    const reason = again ? " was already moved " + how : " was moved " + how + " and cannot be used again";
    const spans = " at bytes " + second + ".." + end +
        "; " + (again ? "first " : "") + "moved " + how + " at bytes " + first + ".." + initial;
    let diagnostic = "error[E2S123]: " + word + reason + spans;
    if (Buffer.byteLength(diagnostic) >= 160)
        diagnostic = "error[E2S123]: " + (again ? "second move" : "use after move") + spans;
    return { ...item, diagnostic, cli: "error" };
}

export function negative() {
    const partial = "a take must transfer the whole match payload";
    const pending = "a match guard can only borrow the pending payload";
    const borrow = "cannot transfer a borrowed match payload";
    const subject = "cannot consume a match scrutinee while borrowed";
    const consume = "cannot consume a borrowed match scrutinee";
    const join = "match payload ownership differs across continuing branches";
    const owner = "§take v";
    const arm = "return 0";
    const all = [
        reject("owned-option", borrow, "return §x", innerOpt("Text")),
        reject("owned-nested-option", borrow, "return §x", innerOpt("Opt[Text]")),
        reject("owned-right", "cannot alias a non-Copy pattern binding", "let a = §x return 0",
            { ...mixedChoice, type: "Opt[Choice[Int, Text]]" }),
        reject("owned-left", "cannot alias a non-Copy pattern binding", "let a = §x return 0",
            { ...mixedChoice, type: "Opt[Choice[Text, Int]]", order: true }),
        reject("owner-partial", join, "let a = 1",
            { ...ownedBranch, before: "§if n > 0 { ", after: "} " }),
        reject("owner-loop", join, "let a = 1",
            { ...ownedBranch, before: "§while n > 0 { ", after: "} " }),
        reused("owner-after-twins", "v", "let a = 1",
            { ...ownedBranch, owner, after: siblingTake + "return inspect(§v) " }),
        reused("owner-copy-after-twins", "v", "let a = 1",
            { ...copyBranch, owner, after: siblingTake + "let saved: Packet = §v " }),
        reject("owner-both-exit", "unreachable match scrutinee use", "return 1",
            { ...ownedBranch, after: "} else { return 0 } return inspect(§v) " }),
        reject("read-parameter", consume, arm, { owner, mode: "read" }),
        reject("edit-parameter", consume, arm, { owner, mode: "edit" }),
        reject("nested-take", partial, arm, { ...nested, pattern: "More(Some(§x))" }),
        reject("field-call", partial, "return drain(§x.word)", detail),
        reject("field-call-grouped", partial, "return drain(((§x).word))", { ...read, ...detail }),
        reject("field-result", partial, "return ((§x.word))", { ...text, ...detail }),
        reject("field-value", partial, "(§x.word)", { ...value, ...detail, ...read }),
        reject("field-alias", "cannot alias a non-Copy pattern binding", "let t = §x.word return len(t)", detail),
        reject("field-list", partial, "let a = [§x.word] return 0", { ...read, ...detail }),
        reject("field-typed-take", partial, "return drain((§x.word))", { ...boxDetail, order: true }),
        reject("field-take", partial, "return drain(§take x.field)"),
        reject("borrow-call", borrow, "return drain(§take x)", read),
        reject("borrow-call-bare", borrow, "return drain(§x)", read),
        reject("borrow-grouped", borrow, "return drain((§x))", read),
        reject("borrow-label", borrow, "return drain(word: §x)", read),
        reject("borrow-pipe", borrow, "return (§x) |> drain()", read),
        reject("borrow-result", borrow, "return §x", { ...read, ...text }),
        reject("borrow-result-grouped", borrow, "return ((§x))", { ...read, ...text }),
        reject("borrow-value", borrow, "§x", { ...read, ...value }),
        reject("borrow-constructor", borrow, "return Some(§x)", read),
        reject("same-name-slot", borrow, "let e: Wrap = Envelope(§x) return 0", { ...read, ...sameName }),
        reject("same-name-argument", borrow, "return consume(Envelope(§x))", { ...read,
            declarations: sameName.declarations + "\nfn consume(take g: Wrap) -> Int { return 1 }" }),
        reject("same-name-take", borrow, "return Envelope(§x)", { ...read,
            declarations: sameName.declarations.replace("read word:", "take word:") }),
        reject("same-name-record", borrow, "let e: Envelope = Envelope(word: §x) return 0",
            { ...read, declarations: envelope.declarations + "\nfn Envelope(read word w: Text) -> Int { return 5 }" }),
        reject("borrow-record", borrow, "let a: Envelope = Envelope(word: §x) return 0",
            { ...read, ...envelope }),
        reject("borrow-generic", borrow, "let a: Box[Text] = Box[Text](count: 1, word: ((§x))) return 0",
            { ...read, ...box, order: true }),
        reject("borrow-list", borrow, "return [§x]", read),
        reject("borrow-list-later", borrow, 'let a = ["before", (§x)] return 0', read),
        reject("borrow-owner-store", subject, "let a = [§v] return 0", read),
        reject("guard-list", pending, arm, { guard: "len([§x]) > 0" }),
        reused("record-after", "x", "let a: Envelope = Envelope(word: §x) return len(§x)", envelope),
        reused("list-after", "x", "let a = [§x] return len(§x)"),
        reject("index-unreachable", "unreachable match arm statement",
            "return items[len(x)] §drain(x)", { extra: ", items: List[Int]" }),
        reject("borrow-alias", "cannot alias a non-Copy pattern binding", "let a = (§x) return len(a)", read),
        reject("second-owner", "cannot alias a non-Copy pattern binding", "let a = §x return len(a)"),
        reject("borrow-owner", subject, "let a = discard(§v) return 0", read),
        reject("borrow-owner-alias", subject, "let a = §v return 0", read),
        reject("guard-owner", subject, arm, { guard: "discard(take §v)" }),
        reject("guard-escape", pending, arm, { guard: "test(§take x)" }),
        reject("guard-escape-read", pending, arm, { ...read, guard: "test(§take x)" }),
        reject("guard-implicit", pending, arm, { guard: "test(§x)" }),
        reject("guard-grouped", pending, arm, { guard: "test(((§x)))" }),
        reject("guard-pipe", pending, arm, { guard: "§x |> test()" }),
        reject("guard-after-read", pending, arm, { guard: "len(x) > 0 && test(§take x)" }),
        reject("guard-propagate", "a match guard cannot propagate a pending payload", arm, { guard: "inspect(v)§?" }),
        reject("conditional", join, "§" + branch + " return 0"),
        reject("chain-first", join, "§" + branch + " else if false { let b = 0 } else { let c = 0 } return 0"),
        reject("chain-last", join, "if true { let a = 0 } else §if false { let b = 0 } else { let c = drain(x) } return 0"),
        reject("chain-open", join, "§" + branch + " else if false { let b = 0 } return 0"),
        reject("dead-call", "unreachable match arm statement", "return 0 §len(x)"),
        reject("dead-if-result", "unreachable match arm statement",
            "return if true { 1 } else { 0 } §len(x)"),
        reject("dead-match-result", "unreachable match arm statement",
            "return match t { A => { 1 }, B => { 0 }, } §len(x)", tagged),
        reject("dead-move-result", "unreachable match arm statement", "return take x §len(x)", text),
        reject("dead-if", "unreachable match arm statement", "return 0 §if true { let a = len(x) }"),
        reject("loop", join, "§while true { let a = drain(x) } return 0"),
        reject("loop-predicate", "a loop condition cannot consume a match payload",
            "§while test(x) { let n = 0 } return 1"),
        reject("lazy-and", join, "let b = false §&& test(x) return 0"),
        reject("lazy-or", join, "let b = true §|| test(x) return 0"),
        reject("unreachable-move", "unreachable match arm statement",
            "if len(x) > 1 { return 1 §let n = drain(x) } return 0"),
        reject("unreachable-use", "unreachable match payload use",
            "if true { return 1 } else { return 2 } return len(§x)"),
        reject("over-flow-depth", "ownership depth exceeds 16",
            "if true { ".repeat(16) + "if §true { return 0 " + "} ".repeat(17) + "return 0", { code: "E2S235" }),
        reject("nested-join", join, "§match t { A => { let n = drain(x) }, B => { let m = len(x) }, } return 0",
            tagged),
        reject("nested-conditional", join, "§if true { " + takeInner + " } return 0", inner),
        reused("nested-after-merge", "x", "if true { " + takeInner.replace("take x", "§take x") +
            " } else { " + takeInner + " } return inspect(§x)", inner),
        reused("nested-copy-used", "x", "match §take x { A => { let a = 1 }, B => { let b = 2 }, } " +
            "match §take x { _ => { return 0 }, } return 0", copyInner),
        reused("nested-postguard", "x", "match §take x { Some(y) if inspect(x) > 0 => { return len(y) }, " +
            "_ => { return inspect(§x) }, } return 0", inner),
        reject("missing-owner", "unbound match scrutinee", arm,
            { owner: "take §absent", code: "E2S233", cli: false }),
        reject("invalid-place", "match scrutinee must have an ADT type", arm,
            { owner: "take §v.member", code: "E2S233", cli: false }),
        reject("unknown-constructor", "unknown pattern constructor", arm,
            { ...nested, pattern: "More(§Missing(x))", code: "E2S233" }),
        reject("different-alternatives", "alternatives must bind the same name, type, field path and mode",
            arm, { pattern: "§Some(x) | Some(y)", code: "E2S234" }),
        reject("escape-scope", "pattern binding outside its arm", arm, { after: "let a = len(§x) ",
            code: "E2S233", cli: false }),
        reused("second", "x", "let a = drain(§take x) return drain(§take x)"),
        reused("residual", "x", "let a = drain(§take x) return len(§x)"),
        reused("implicit-residual", "x", "let a = drain(§x) return len(§x)"),
        reused("pipe-residual", "x", "let a = §x |> drain() return len(§x)"),
        reused("guard-success-residual", "x", "let a = drain(§x) return len(§x)", guarded),
        reused("residual-owner", "v", "return inspect(§v)", { owner }),
        reused("after-match", "v", arm, { owner, after: "let a = inspect(§v) " }),
        reused("second-match", "v", arm, { owner, after: "match §take v { _ => { return 0 }, } " }),
    ];
    for (const [label, binding] of [["short", "項目"], ["long", "項目" + "x".repeat(81)]]) {
        for (const [action, again] of [["read", "len(§" + binding + ")"], ["move", "drain(§take " + binding + ")"]]) {
            all.push(reused(label + "-" + action, binding,
                "let n = drain(§take " + binding + ") return " + again, { pattern: "Some(" + binding + ")" }));
        }
    }
    // The flat checker owns these errors and keeps its parse products.
    // A borrowed move later in the program must not displace them.
    const body = "return drain(x)";
    const incomplete = candidate("flat-incomplete", body, { ...read, fallback: "" });
    all.push({ ...incomplete, cli: "flat", diagnostic:
        "error[E2S25]: non-exhaustive enum `Opt[Text]` match; missing constructors `None` at byte " +
        incomplete.source.indexOf("match v") });
    const duplicate = candidate("flat-duplicate", body, { ...read, fallback: "Some(y) => { return 1 }, " + zero });
    all.push({ ...duplicate, cli: "flat", diagnostic:
        "error[E2S26]: duplicate enum constructor pattern `Some` is unreachable at byte " +
        duplicate.source.indexOf("Some(y)") });
    const prefix = candidate("flat-prefix", body, { ...read, declarations:
        "fn f(read t: Tag) -> Int { match t { A => { return 0 }, } return 2 }\n" + tagged.declarations });
    all.push({ ...prefix, cli: "flat", diagnostic:
        "error[E2S25]: non-exhaustive enum `Tag` match; missing constructors `B` at byte " +
        prefix.source.indexOf("match t") });
    for (const [name, head, subject, cliDiagnostic] of [
        ["flat-bool", "n: Int", "n > 1",
            "error[E2S25]: non-exhaustive Bool match; missing pattern `false` at byte 22"],
        ["flat-header", "n: Bool", "n",
            "error[E2S15]: Core parameters must have type Int, Text, a concrete enum, or a nominal record at byte 5"],
    ]) {
        const sample = candidate(name, body, { ...read, declarations: "fn f(" + head + ") -> Int { match " +
            subject + " { true => { return 0 }, } return 1 }\n" + opt });
        all.push({ ...sample, cli: "flat", cliDiagnostic, diagnostic:
            "error[E2S233]: match scrutinee must have an ADT type at byte " +
            (sample.source.indexOf("match ") + "match ".length) });
    }
    // A file containing a Bool match still takes the ordinary ADT path.
    // The ADT-only view itself rejects the Bool subject by design.
    const helper = "fn helper() -> Int { match true { true => { return 1 }, false => { return 0 }, } return 0 }";
    for (const sample of positive().filter(x => ["branch-explicit", "nested-sibling", "nested-twin"].includes(x.name))) {
        const source = sample.source + helper + "\n";
        all.push({ name: "mixed-" + sample.name, source, cli: sample.cli, diagnostic:
            "error[E2S233]: match scrutinee must have an ADT type at byte " + source.indexOf("true { true") });
    }
    const missing = candidate("coverage-first", arm, { ...nested, fallback: "" });
    const start = missing.source.indexOf("match take v");
    const stop = missing.source.indexOf("} return 0", start) + 1;
    all.push({ ...missing, cli: "error", diagnostic:
        "error[E2S25]: non-exhaustive match on `Wrap`; missing pattern `Done` at bytes " + start + ".." + stop });
    // A standalone return or initializer can conditionally consume a
    // subject even without an enclosing if, loop or match arm.
    const right = "yes(match take v { Some(x) => { len(x) }, None => { 0 }, })";
    for (const [name, before, op, after] of [
        ["subject-lazy-return", "return true ", "||", ""],
        ["subject-lazy-let", "let b: Bool = false ", "&&", " return b"],
    ]) {
        const source = opt + "\nfn yes(n: Int) -> Bool { return n > 0 }\n" +
            "fn item(take v: Opt[Text]) -> Bool { " + before + op + " " + right + after + " }\nfn main() {}\n";
        all.push({ name, source, cli: "error", diagnostic: "error[E2S122]: " + join + " at byte " + source.indexOf(op) });
    }
    const depth = limitCases().find(sample => sample.limit === "depth");
    all.push({ name: "over-depth", source: depth.source, cli: "error", diagnostic: budget("depth", depth.at).trim() });
    // Distinct alternatives share the same role. A repeated take cannot
    // make the second, identical alternative reachable.
    const repeated = candidate("duplicate", "return drain(x)", { pattern: "Some(x) | §Some(x)" });
    const at = Buffer.byteLength(repeated.marked.split("§")[0]);
    all.push({ ...repeated, cli: "error", diagnostic:
        "error[E2S26]: unreachable match alternative at bytes " + at + ".." + (at + 7) });
    return all;
}
