// #1923. Both gates use the same source and expected byte ranges. The
// affine-state gate already builds the command/API adapters at O0 and O2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const [work, mode] = process.argv.slice(2);
assert.ok(work && ["structural", "adapters"].includes(mode));
const dir = fs.mkdtempSync(path.resolve(work, "payloads-"));
const main = "fn main() -> Int { return 0 }\n";
const cases = [];
function example(name, program, error = null, span = null) {
    assert.ok(!cases.some(test => test.name === name), "duplicate fixture " + name);
    cases.push({ name, source: program + "\n" + main, error, span });
}
function owned(name, element, trace, { before = "", after = "", payload, use = "" } = {}) {
    const slot = payload ?? "items: List[" + element + "]";
    const source = before + "type Batch = | Empty | Many(" + slot + ")" + after + use;
    const start = Buffer.byteLength(source.slice(0, source.indexOf(slot) + slot.lastIndexOf(element)));
    const end = start + Buffer.byteLength(element);
    example(name, source, "error[E362]: List[" + element + "]#1 -> " + trace +
        " is owned. v1 has no deterministic element cleanup " +
        "(section 10 forbids relying on finalizers) at byte " + start, [start, end]);
}
owned("root", "RootAuthority", "RootAuthority");
owned("other-variant", "EnvironmentAuthority", "EnvironmentAuthority", {
    use: "\nfn empty() -> Batch { return Empty }",
});
owned("positional", "RootAuthority", "RootAuthority", { payload: "Int, List[RootAuthority]" });
owned("spaced", "EnvironmentAuthority", "EnvironmentAuthority", {
    before: "# 前置き\n", payload: "n: Int, items: List [ EnvironmentAuthority ]",
});
const grant = "type Grant = { first: RootAuthority, second: EnvironmentAuthority }";
owned("record", "Grant", "Grant.first -> RootAuthority", { before: grant + "\n" });
owned("forward", "Grant", "Grant.first -> RootAuthority", { after: "\n" + grant });
owned("field-order", "Grant", "Grant.second -> EnvironmentAuthority", {
    before: "type Grant = { second: EnvironmentAuthority, first: RootAuthority }\n",
});
owned("choice", "Choice", "Choice.Full.handle -> Grant.first -> RootAuthority", {
    before: grant + "\ntype Choice = | Null | Full(n: Int, handle: Grant)\n",
});
owned("recursive", "Choice", "Choice.Full#2 -> RootAuthority", {
    before: "type Choice = | Again(Choice) | Full(Int, RootAuthority)\n",
});
owned("mutual", "Left", "Left.R.child -> Right.End#1 -> EnvironmentAuthority", {
    before: "type Left = | R(child: Right)\ntype Right = | Back(Left) | End(EnvironmentAuthority)\n",
});
for (const type of ["Int", "Bool", "Text", "Float", "Unit", "Bytes", "EnvironmentKey"]) {
    example("managed-" + type, "type Batch = | Empty | Many(List[" + type + "])");
}
example("recursive-managed", "type Value = | Null | Array(List[Value]) | Object(List[Member])\n" +
    "type Member = { key: Text, ordinal: Int }");
example("managed-cycle", "type Loop = | More(Loop) | Stop\ntype Batch = | Many(List[Loop])");

owned("second-list", "RootAuthority", "RootAuthority", {
    payload: "List[Int], List[RootAuthority]",
});
owned("optional-list", "EnvironmentAuthority", "EnvironmentAuthority", {
    payload: "items: List[EnvironmentAuthority]?",
});
example("decimal-error", "type Batch = | Many(List[DecimalError])");
example("optional-managed", "type Batch = | Many(items: List[Text]?)");

// A binary expansion of a shared type should visit each declaration once.
const levels = ["type T0 = | Leaf"];
for (let i = 1; i <= 20; i++) {
    const prev = "T" + (i - 1);
    levels.push("type T" + i + " = | Fork" + i + "(" + prev + ", " + prev + ")");
}
example("shared-managed", levels.join("\n") + "\ntype Batch = | Many(List[T20])");
owned("shared-owned", "Choice", "Choice.Right#1 -> RootAuthority", {
    before: levels.join("\n") + "\ntype Choice = | Left(T20) | Right(RootAuthority)\n",
});

for (const type of ["_", "List", "Fixed", "Box"]) {
    const before = type === "Box" ? "type Box[T] = { value: T } " : "";
    const at = before.length + 25;
    example("incomplete-" + type, before + "type Batch = | Many(List[" + type + "])",
        "error[E2S31]: enum constructor `Many` payload 0 has undeclared type `" + type + "` at byte " + at,
        [at, at + type.length]);
}
for (const [name, field] of [
    ["double-suffix", "items: List[Int][Missing]"],
    ["missing-comma", "items: List[Int] x: List[RootAuthority]"],
    ["after-scalar", "text: Text items: List[RootAuthority]"],
]) {
    example(name, "type Batch = | Empty | Many(" + field + ")",
        "error[E2S31]: enum constructor `Many` payload 0 is malformed at byte 28");
}
example("type-comma", "type Pair[A, B] = { a: A, b: B } " +
    "type Batch = | Many(pair: Pair[Int, Bool], items: List[Missing])",
    "error[E2S31]: enum constructor `Many` payload 1 has undeclared type `Missing` at byte 88", [88, 95]);
example("named-path", "type Hold = | Nope | Some(handle: RootAuthority) fn f(x: Hold) -> Int { return 0 }",
    "error[E353]: Hold.Some.handle -> RootAuthority is owned and cannot be copied; pass it with `take` or borrow it at byte 54");

const missing = "type Batch = | Many(Int, values: List[Missing])";
const at = missing.indexOf("Missing");
for (const [name, decoy] of [
    ["comment", "# type Missing = { x: Int }"],
    ["field", "type Label = { Missing: Int }"],
    ["function", "fn Missing() -> Int { return 0 }"],
    ["local", "fn f() -> Int { let Missing = 0 return Missing }"],
]) {
    example("unknown-" + name, missing + "\n" + decoy,
        "error[E2S31]: enum constructor `Many` payload 1 has undeclared type `Missing` at byte " + at,
        [at, at + 7]);
}

// These forms already have earlier owners. No K-LIST diagnostic should
// replace a parser, generic-application or ordinary copy refusal.
example("empty-element", "type Crate = | Box(List[])",
    "error[E2S31]: enum constructor `Box` payload 0 has undeclared type `List` at byte 19");
example("alias", "type Alias = RootAuthority",
    "error[E2S31]: malformed concrete enum declaration at byte 0");
example("field", "type Box = { x: List[EnvironmentAuthority] }",
    "error[E2S32]: record `Box` has a field type outside the Stage 2 Int/Bool/Text/List[Int] slice at byte 0");
example("signature", "fn f(read x: List[EnvironmentAuthority]) -> Int { return 0 }",
    "error[E2S157]: Stage 2 function list signatures require List[Int] or a bounded record list at byte 13");
example("generic-record", "type Box[T] = { value: T } fn f(x: Box[RootAuthority]) -> Int { return 0 }",
    "error[E2S194]: unbound type parameter `RootAuthority` at byte 39");
example("generic-adt", "type Opt[T] = | None | Some(value: T) fn f(x: Opt[RootAuthority]) -> Int { return 0 }",
    "error[E2S201]: unsupported constructor payload type `RootAuthority` at byte 46");
example("direct", "type Hold = | Nope | Some(value: RootAuthority) fn f(x: Hold) -> Int { return 0 }",
    "error[E353]: Hold.Some.value -> RootAuthority is owned and cannot be copied; pass it with `take` or borrow it at byte 53");

// #1952. A concrete enum's payload can be the only application in the
// file. Mark its expected primary location independently of the compiler.
// TypeRef diagnostics use a point. Delimiters and list elements use ranges.
function atMarker(name, marked, code, detail, width = 0) {
    const [prefix, suffix, ...rest] = marked.split("@");
    assert.ok(suffix && !rest.length, name);
    const start = Buffer.byteLength(prefix);
    example(name, prefix + suffix, "error[" + code + "]: " + detail + " at byte " + start,
        [start, start + width]);
}
const box = "type Box[T] = { item: T }\n";
const pair = "type Pair[T,U] = { first: T, second: U }\n";
const point = "type Point = { n: Int }\n";
const scaled = "type Scaled[const scale: Int] = { value: Int }\n";
const pack = payload => "# 型\n" + box + pair + point + "type Pack = | Empty | Carry(" + payload + ")";
const copy = "\nfn f(x: Pack) -> Int { return 1 }";
for (const type of ["RootAuthority", "EnvironmentAuthority", "Missing"]) {
    const message = "unbound type parameter `" + type + "`";
    atMarker("boxed-" + type, pack("item: Box[@" + type + "]") + copy, "E2S205", message);
    atMarker("later-" + type, pack("Pair[Int,Bool], Box[Box[@" + type + "]]?"), "E2S205", message);
}
atMarker("forward-generic", "# 未使用\ntype Pack = | Carry(item: Box[@Missing])\n" + box,
    "E2S205", "unbound type parameter `Missing`");
atMarker("unknown-application", pack("Box[@Missing[Int]]"), "E2S207", "unknown nominal type `Missing`");
for (const [name, member] of [["bare", "@Box"], ["empty", "@Box[]"], ["nested", "Box[@Box]"]]) {
    atMarker("arity-" + name, pack(member), "E2S206", "`Box` expects 1 arguments, got 0");
}
atMarker("extra-actual", pack("@Box[Int,Bool]"), "E2S206", "`Box` expects 1 arguments, got 2");
for (const [name, member] of [
    ["scalar", "@Int[Missing]"], ["nominal", "@Point[Missing]"],
    ["nested-scalar", "Box[@Bool[Int]]"], ["empty-nominal", "Box[@Point[]]"],
]) atMarker("non-generic-" + name, pack(member), "E2S213", "type does not take arguments");
atMarker("missing-type-comma", pack("Pair[Int @Bool]"), "E2S213", "expected comma between arguments");
atMarker("empty-member", pack("Box[@,Int]"), "E2S182", "empty member in type declaration", 1);
atMarker("depth", pack("Box[".repeat(9) + "@Int" + "]".repeat(9)),
    "E2S209", "constructed TypeRef depth above eight");
example("valid-slots", pack("Pair[Int,Bool], Box[Point]?, Box[Box[Int]], Int") + copy);
example("valid-const", scaled + pack("Scaled[2], Box[Scaled[3]]") + copy);
atMarker("const-actual", scaled + pack("Scaled[@RootAuthority]"),
    "E2S149", "const argument to `Scaled` is not an integer literal; const expressions are out of scope");
atMarker("duplicate-after", pack("Box[Int]") + "\n@type Pack = | Other",
    "E2S31", "duplicate concrete enum type `Pack`");
atMarker("constant-after", pack("Box[Int]") + '\n@let k = "x"',
    "E2S159", "module constant must be `let NAME = <integer literal>`", 3);

// Substitution matters only along stored fields. A phantom argument carries
// no authority. A repeated application must retain its own field type.
const holder = "type Grant = | Absent | Full(root: RootAuthority)\n";
const stored = holder + pack("first: Box[Int], next: Box[Box[Grant]]?");
const trace = "Pack.Carry.next -> Box[Box[Grant]].item -> Box[Grant].item -> Grant.Full.root -> RootAuthority";
atMarker("stored-copy", stored + copy.replace("x:", "@x:"), "E353",
    trace + " is owned and cannot be copied; pass it with `take` or borrow it");
atMarker("stored-list", stored + "\ntype Batch = | Many(List[@Pack])", "E362",
    "List[Pack]#1 -> " + trace + " is owned. v1 has no deterministic element cleanup " +
    "(section 10 forbids relying on finalizers)", 4);
example("phantom", stored.replace("item: T", "item: Int") + copy);
example("unused-owner", stored);

const grow = "type Grow[A] = { next: Grow[Box[A]], x: A }\n";
for (const [name, type] of [["direct", "Grow[Int]"], ["wrapped", "Box[Grow[Int]]"]]) {
    atMarker("growing-" + name, grow + pack("item: @" + type) + copy,
        "E2S198", "constructed TypeRef exceeds its display bound");
}
example("phantom-growth", grow + pack("Skip[Grow[Int]]") + "\ntype Skip[T] = { n: Int }" + copy);
atMarker("boxed-list", pack("Box[@List[Int]]"), "E2S207", "unknown nominal type `List`");
atMarker("boxed-bytes", pack("Box[@Bytes]"), "E2S205", "unbound type parameter `Bytes`");

// #1975. A `read` borrow of an authority composite is not an owner. It can be
// neither returned nor moved; `@` marks the borrowed name.
const held = "type Held = { slot: RootAuthority, n: Int }\n";
const sealed = "type Sealed = | None | Full(root: RootAuthority)\n";
const relay = "fn relay(take h: Held) -> Held { return h }\n";
const look = "fn look(read h: Held) -> Int { return h.n }\n";
const eat = "fn eat(take h: Held) -> Int { return 0 }\n";
const owned1975 = "`v` is a read authority borrow and cannot be returned as an owned value";
const moved1975 = "unsupported authority flow shape";
// E355 covers the returned name and relates the parameter it borrows.
function escapes(name, marked) {
    atMarker(name, marked, "E355", owned1975, 1);
    const sample = cases.at(-1);
    const at = Buffer.byteLength(sample.source.slice(0, sample.source.indexOf("read v:") + "read ".length));
    sample.related = ["related|" + at + "|" + (at + 1) + "|borrowed here"];
}
escapes("borrow-return-record", held + "fn f(read v: Held) -> Held { return @v }");
escapes("borrow-return-enum", sealed + "fn f(read v: Sealed) -> Sealed { return @v }");
escapes("borrow-return-branch",
    held + relay + "fn f(read v: Held, n: Int) -> Held {\n    if n == 0 {\n        return @v\n    }\n    return relay(v)\n}");
escapes("borrow-return-environment",
    "type Granted = { grant: EnvironmentAuthority }\nfn f(read v: Granted) -> Granted { return @v }");
atMarker("borrow-take", held + eat + "fn f(read v: Held) -> Int { return eat(@v) }", "E2S236", moved1975);
atMarker("borrow-take-second",
    held + "fn two(n: Int, take h: Held) -> Int { return n }\nfn f(read v: Held) -> Int { return two(1, @v) }",
    "E2S236", moved1975);
atMarker("borrow-take-statement", held + "fn f(read v: Held) -> Int {\n    take @v\n    return 0\n}",
    "E2S236", moved1975);
atMarker("borrow-take-pipeline", held + relay + "fn f(read v: Held) -> Held { return @v |> relay() }",
    "E2S236", moved1975);
example("borrow-read-argument", held + look + "fn f(read v: Held) -> Int { return look(v) }");
example("borrow-read-pipeline", held + look + "fn f(read v: Held) -> Int { return v |> look() }");
example("borrow-read-field", held + "fn f(read v: Held) -> Int { return v.n }");
example("borrow-shadowed",
    held + relay + "fn f(read v: Held, take w: Held) -> Held {\n    let v: Held = relay(w)\n    return v\n}");
example("borrow-owner-return", held + "fn f(take v: Held) -> Held { return v }");
example("borrow-no-authority", "type Plain = { n: Int }\nfn f(read v: Plain) -> Plain { return v }");

function run(tool, args, sample) {
    const r = spawnSync(tool, args, { encoding: "utf8" });
    if (r.error) throw r.error;
    const context = [sample.name, tool, ...args, r.stdout, r.stderr].join(" ");
    assert.equal(r.status, sample.error ? 1 : 0, context);
    const diagnostics = args[0] === "build" ? "stderr" : "stdout";
    assert.equal(diagnostics === "stderr" ? r.stdout : r.stderr, "", context);
    if (sample.error) assert.equal(r[diagnostics], sample.error + "\n", context);
}

function hostedChecks() {
    let printed;
    const compiler = loadCompiler({
        source: fs.readFileSync(path.join(root, "bootstrap/stage2/compiler.kofun"), "utf8"),
        print(line) { printed += text(line) + "\n"; },
        validate() { return ""; },
    });
    return (sample, input, prefix) => {
        printed = "";
        const outputs = [".c", ".ir", ".tokens"].map(s => prefix + s);
        const result = compiler.compile_file(bytes(input), ...outputs.map(bytes));
        assert.equal(Number(result), sample.error ? 1 : 0, sample.name + "\n" + printed);
        if (sample.error) assert.equal(printed, sample.error + "\n", sample.name);
        assert.equal(fs.existsSync(outputs[0]), !sample.error, input);
        if (sample.error && sample.span) {
            const bin = prefix + ".bin";
            fs.writeFileSync(bin, "prior output");
            fs.writeFileSync(outputs[0], "prior C");
            run(path.join(root, "bin/kofun"), ["build", input, "-o", bin, "--emit-c", outputs[0]], sample);
            assert.equal(fs.readFileSync(bin, "utf8"), "prior output");
            assert.equal(fs.readFileSync(outputs[0], "utf8"), "prior C");
        }
    };
}

function adapters(sample, input, prefix) {
    for (const level of [0, 2]) {
        const driver = path.resolve(work, "driver-O" + level);
        for (const entry of ["cli", "api"]) {
            const out = prefix + "-" + entry + level;
            run(driver, [entry, input, out], sample);
            const rows = fs.readFileSync(out + ".diagnostic", "utf8").trimEnd().split("\n");
            const code = sample.error ? /^error\[(\w+)\]/.exec(sample.error)[1] : "-";
            assert.equal(rows[2], "code|" + code, sample.name);
            if (sample.span) {
                assert.equal(rows[0], "count|0", sample.name);
                assert.deepEqual(rows.slice(3),
                    ["primary|" + sample.span.join("|"), ...(sample.related ?? [])], sample.name);
            }
            assert.equal(fs.existsSync(out + ".c"), !sample.error && entry === "cli", out);
        }
    }
}

const check = mode === "structural" ? hostedChecks() : adapters;
for (const pass of ["first", "remapped"]) {
    const directory = path.join(dir, pass);
    fs.mkdirSync(directory);
    for (const sample of cases) {
        const prefix = path.join(directory, sample.name);
        const input = prefix + ".kofun";
        fs.writeFileSync(input, sample.source);
        check(sample, input, prefix);
    }
}
console.log("PASS: " + cases.length + " payload type and authority controls, " + mode + ", twice with path remap");
