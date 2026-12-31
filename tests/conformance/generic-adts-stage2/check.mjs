// Exercise ordinary compilation on both halves. The companion generic-adt-hir
// gate owns the concrete/generic refusal pairs, cycles and profile limits.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const directory = fileURLToPath(new URL(".", import.meta.url));
const [native, compilerSource, work] = process.argv.slice(2);
const cc = process.env.CC || "cc";
const read = file => fs.readFileSync(file, "utf8");

function run(command, args, status = 0, stderr = "") {
    const result = spawnSync(command, args, { encoding: "utf8" });
    if (result.error) throw result.error;
    const label = [command, ...args].join(" ");
    assert.equal(result.status, status, label + "\n" + result.stdout + result.stderr);
    assert.equal(result.stderr, stderr, label + " stderr");
    return result.stdout;
}

let message = "";
const compiler = loadCompiler({
    source: read(compilerSource),
    print: line => { message += text(line) + "\n"; },
    validate: () => "",
});

function compare(source, diagnostic, prior = false) {
    const name = path.basename(source, ".kofun");
    const outputs = [".c", ".ir", ".tokens"].map(ext => path.join(work, name + ext));
    const args = [source, ...outputs];
    const status = diagnostic ? 1 : 0;
    const expected = (diagnostic || outputs[0]) + "\n";
    // Same paths in both invocations, emptied before each. A matching pair
    // of rejections or stale outputs must never count as a successful build.
    function reset() {
        for (const file of outputs) fs.rmSync(file, { force: true });
        if (prior) fs.writeFileSync(outputs[0], "prior C");
    }
    function snapshot() { return outputs.map(file => fs.existsSync(file) ? fs.readFileSync(file) : null); }
    reset();
    const actual = run(native, ["--compile-outcome", ...args], status);
    assert.equal(actual, expected, name + " native diagnostic");
    const artifacts = snapshot();
    if (diagnostic) assert.equal(artifacts[0]?.toString() ?? null, prior ? "prior C" : null,
        name + " refused before emitting C");
    else assert.ok(artifacts.every(file => file?.length), name + " empty or missing artifact");
    reset();
    message = "";
    const code = Number(compiler.compile_file(...args.map(bytes)));
    assert.equal(code, status, name + " hosted\n" + message);
    assert.equal(message, expected, name + " hosted diagnostic");
    assert.deepEqual(snapshot(), artifacts, name + " C, scope IR and token tape");
    return artifacts;
}

process.env.ASAN_OPTIONS = "detect_leaks=1:halt_on_error=1";
process.env.UBSAN_OPTIONS = "halt_on_error=1";

function fixture(name, source) {
    const input = path.join(work, name + ".kofun");
    fs.writeFileSync(input, source);
    return input;
}

function execute(name, expected, input, stderr = "") {
    const source = input === undefined ? path.join(directory, name + ".kofun") : fixture(name, input);
    const artifacts = compare(source);
    const program = path.join(work, name);
    // The translations are byte-identical. Build the unmodified C before
    // any layout assertions or other instrumentation can mask a warning.
    const flags = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"];
    for (const mode of [["-O0"], ["-O2"], ["-O1", "-g", "-fsanitize=address,undefined", "-fno-omit-frame-pointer"]]) {
        run(cc, [...flags, ...mode, program + ".c", "-o", program]);
        assert.equal(run(program, [], stderr ? 1 : 0, stderr), expected, name + " " + mode.join(" "));
    }
    assert.deepEqual(compare(source), artifacts, name + " repeat");
    const copy = path.join(work, name + "-relocated.kofun");
    fs.copyFileSync(source, copy);
    assert.deepEqual(compare(copy), artifacts, name + " depends on the physical path");
    return artifacts[0];
}

function reject(source, name, before, after, diagnostic) {
    assert.equal(source.split(before).length, 2, name + " mutation site");
    compare(fixture(name, source.replace(before, after)), diagnostic);
}

// A comma in the first parameter's type must not hide the next owner.
// Exercise the release of a real allocation and the refusal of a borrow
// escaping from a Bytes producer through the same signature.
const carrier = `type Either[L, R] =
    | Left(value: L)
    | Right(value: R)

fn consume(flag: Either[Int, Text], take b: Bytes) -> Int {
    return 7
}

fn main() -> Int {
    let flag: Either[Int, Text] = Left(1)
    let owned = stage2_bytes_empty()
    stage2_bytes_assign_zeroed(owned, 4096)
    print(consume(flag, owned))
    return 0
}
`;
execute("bytes-after-tuple", "7\n", carrier);
for (const [name, type, initializer] of [
    ["scalar", "Int", "1"],
    ["tuple", "Either[Int, Text]", "Left(1)"],
    ["nested", "Either[Int, Either[Text, Int]]", "Left(1)"],
]) {
    const escaped = carrier.replaceAll("Either[Int, Text]", type).replace("Left(1)", initializer)
        .replace("take b: Bytes) -> Int", "read b: Bytes) -> Bytes")
        .replace("return 7", "return b")
        .replace("print(consume(flag, owned))", "let escaped = consume(flag, owned)");
    compare(fixture("escaping-" + name, escaped),
        "error[E2S170]: Stage 2 Bytes[65536] cannot lower possible managed Bytes alias for `escaped` " +
        "(escaping return) at byte " + escaped.indexOf("consume(flag, owned)"));
}

// #1954. A Bytes field in a record is legal, but an ADT cannot take
// ownership of the record's storage. A layout-only or name-based check
// would also reject an unused argument or a record with a similar name.
const row = "type Row = { data: Bytes }\n";
const maybe = "type Opt[T] = | None | Some(value: T)\n";
const boxed = "type Box[A] = { item: A }\n";
const managedReturn = "# 戻り値\n" + maybe + row + `fn make() -> Opt[Row] {
    let fresh = stage2_bytes_empty()
    stage2_bytes_assign_zeroed(fresh, 512)
    let rec: Row = Row(data: fresh)
    return Some(rec)
}
fn show(item: Opt[Row]) -> Int {
    match item {
        None => { return 0 },
        Some(value) => { return stage2_bytes_len(value.data) },
    }
    return 1
}
fn main() -> Int { print(show(make())) return 0 }
`;
function unsupportedRecord(name, program, application, stored) {
    const at = program.indexOf(application);
    assert.ok(at >= 0, name);
    const expected = "error[E2S201]: unsupported constructor payload type `" + stored +
        "` at byte " + Buffer.byteLength(program.slice(0, at));
    compare(fixture(name, program), expected);
    compare(fixture(name + "-moved", program), expected, true);
}
unsupportedRecord("return-record", managedReturn, "Opt[Row]", "Row");
const either = "type Either[L,R] = | Left(value: L) | Right(value: R)\n";
for (const [label, slot] of [["once", "Box[Row]"], ["twice", "Box[Box[Row]]"]]) {
    const head = "Either[Int," + slot + "]";
    const decl = row + boxed;
    const f = "fn f(value: " + head + ") -> Int { return 1 }\n";
    for (const [order, body] of [["before", decl + f], ["after", f + decl]]) {
        unsupportedRecord("stored-" + label + "-" + order,
            "# 検査\n" + either + body + "fn main() -> Int { return 0 }\n", head, slot);
    }
}
// Reuse a record row built outside the ADT. Declaration order must not
// turn that row into evidence of an owning payload transfer.
const argument = "fn f(item: Opt[Row]) -> Int { return 0 }\n";
const plainMain = "fn main() -> Int { return 0 }\n";
unsupportedRecord("reused-row", maybe + row + boxed +
    "fn remember(value: Box[Row]) -> Int { return 0 }\n" +
    argument.replace("Opt[Row]", "Opt[Box[Row]]") + plainMain,
    "Opt[Box[Row]]", "Box[Row]");

// Any generic ADT declaration sends every enum through this layout, so a
// concrete enum that only declares such a record is refused beside one.
// Without it the declaration stays accepted, and constructing it is E2S32.
const holder = row + "type Holder = | Empty | Full(value: Row)\n" +
    "fn main() -> Int { print(1) return 0 }\n";
execute("declared-record-enum", "1\n", holder);
unsupportedRecord("concrete-enum-record", "type Flag[T] = | On | Off\n" + holder,
    "type Holder", "Row");

// The carrier check runs after the existing layout, type and ownership
// checks. Each of these programs had its own diagnostic before #1954.
const priorCheck = maybe + row + argument + plainMain;
reject(priorCheck, "prior-cycle", "data: Bytes", "data: Bytes, next: Row",
    "error[E2S199]: `Row` holds itself by value at byte 38");
reject(maybe + row + boxed + argument + plainMain, "prior-arity", "Opt[Row]", "Opt[Box[Row,Int]]",
    "error[E2S206]: `Box` expects 1 arguments, got 2 at byte 106");
reject(maybe + boxed + argument + plainMain, "prior-binder", "Opt[Row]", "Opt[Box[Bytes]]",
    "error[E2S205]: unbound type parameter `Bytes` at byte 83");
compare(fixture("prior-type", priorCheck.replace("return 0", "return false")),
    "error[E2S15]: Core function `f` returns Bool, expected Int at byte 102");
compare(fixture("prior-move", priorCheck.replace("return 0", "take item return f(item)")),
    "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes 114..118; moved by `take` at bytes 95..104");

const ignored = "type Phantom[T] = { value: Int }\n";
execute("phantom-record", "42\n", maybe + row + ignored + `fn make() -> Opt[Phantom[Row]] {
    let rec: Phantom[Row] = Phantom[Row](value: 42)
    return Some(rec)
}
fn main() -> Int {
    let item: Opt[Phantom[Row]] = make()
    match item {
        None => { print(1) },
        Some(record) => { print(record.value) },
    }
    return 0
}
`);

// An unused argument can itself be an ADT application. It needs a
// well-formed type, but its constructors do not contribute any storage.
const phantom = maybe + row + ignored + "type Tag[T] = | Alpha | Beta\n";
execute("nested-phantom", "42\n", phantom + `fn choose(item: Tag[Opt[Row]]) -> Int {
    match item {
        Alpha => { return 2 },
        Beta => { return 0 },
    }
    return 1
}
fn main() -> Int {
    let tag: Tag[Opt[Row]] = Alpha
    let rec: Phantom[Opt[Row]] = Phantom[Opt[Row]](value: 40)
    print(rec.value + choose(tag))
    return 0
}
`);
// The closing parenthesis selects the second occurrence, where the
// parameter uses the ADT itself and its payload really needs storage.
unsupportedRecord("stored-after-phantom", phantom +
    "fn ignore(item: Tag[Opt[Row]]) -> Int { return 0 }\n" + argument + plainMain,
    "Opt[Row])", "Row");

// Phantom arguments make the layouts identical. Even here, forwarding a
// Color[Int, Bool] must preserve its nominal type and tag.
execute("color", "1\n42\n");
const color = read(path.join(directory, "color.kofun"));
reject(color, "swapped-call", "show(as: picked)", "show(as: right)",
    "error[E2S32]: concrete enum binding has the wrong type at byte 419");
reject(color, "swapped-return", "-> Color[Int, Bool]", "-> Color[Bool, Int]",
    "error[E2S32]: concrete enum binding has the wrong type at byte 107");
reject(color, "swapped-binding", "picked: Color[Int, Bool]", "picked: Color[Bool, Int]",
    "error[E2S32]: constructor `keep` does not belong to enum `Color[Bool,Int]` at byte 389");
reject(color, "after-move", "    match item {", "    take item\n    match item {",
    "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes 183..187; moved by `take` at bytes 163..172");

const emitted = execute("opt", [
    "42", "9", "17", "17", // Int, including the two ways to pass None
    "23", "29", "19", // Some(true), Some(false), None
    "52", "49", "0", // locally boxed, returned box, empty
    "13", "ready", "4", "failed", "2", "7", "1", "3", // both Event tuples
    "hello", // Opt[Text] through a named catch-all
].join("\n") + "\n");
const opt = read(path.join(directory, "opt.kofun"));
// A guarded arm can leave a value uncovered even when every tag is named.
reject(opt, "guarded-value", "Some(value) => { value + 1 }", "Some(value) if value > 50 => { value + 1 }",
    "error[E2S25]: non-exhaustive enum `Opt[Int]` match; missing constructors `Some` at byte 1584");
reject(opt, "text-for-bool", "Some(true)", 'Some("wrong")',
    "error[E2S32]: constructor payload type mismatch at byte 1786");
reject(opt, "bool-for-text", "return Failed(message)", "return Failed(true)",
    "error[E2S32]: constructor payload type mismatch at byte 942");
reject(opt, "unsupported-carrier", "number(value: Int) -> Opt[Int]", "number(value: Bytes) -> Opt[Bytes]",
    "error[E2S201]: unsupported constructor payload type `Bytes` at byte 180");
const event = opt.indexOf("type Event[");
const box = opt.indexOf("type Box[");
assert.ok(event > 0 && box > event);
const reordered = path.join(work, "reordered.kofun");
fs.writeFileSync(reordered, opt.slice(event, box) + opt.slice(0, event) + opt.slice(box));
assert.deepEqual(compare(reordered)[0], emitted, "declaration order changed generated C");

// The expected payload comes from the instantiation in every position.
// Vary one constructor or pattern at a time from a valid control.
const textOpt = opt.slice(0, event) + `fn make() -> Opt[Text] { return Some("returned") }
fn show(item: Opt[Text]) -> Int {
    match item { Some(_) => { return 1 }, None => { return 0 }, }
    return 2
}
fn main() -> Int {
    let local: Opt[Text] = Some("local")
    let x: Int = match local { Some(_) => { 3 }, None => { 4 }, }
    print(x)
    print(show(make()))
    print(show(Some("call")))
    return 0
}
`;
compare(fixture("text-opt", textOpt));
reject(textOpt, "bare-local", 'Some("local")', "Some",
    "error[E2S32]: constructor `Some` takes one `Text` payload at byte 259");
reject(textOpt, "empty-local", 'Some("local")', "Some()",
    "error[E2S32]: concrete enum payload must be one Text expression at byte 264");
// Explicit constructor arguments must also be refused by the hosted path.
reject(textOpt, "explicit-constructor", 'Opt[Text] = Some("local")', "Opt[Int] = Some[Bool](1)",
    "error[E2S32]: constructor `Some` takes one `Int` payload at byte 258");
reject(textOpt, "bare-argument", 'Some("call")', "Some",
    "error[E2S32]: constructor takes one Text payload at byte 391");
reject(textOpt, "extra-argument", 'Some("call")', 'Some("call", "x")',
    "error[E2S32]: concrete enum payload must be one Text expression at byte 396");
reject(textOpt, "empty-return", 'Some("returned")', "Some()",
    "error[E2S32]: constructor takes one Text payload at byte 79");
const missingBinding = "error[E2S32]: constructor pattern `Some` must bind its one `Text` payload or use `_`";
reject(textOpt, "bare-statement-pattern", "Some(_) => { return 1 }", "Some => { return 1 }",
    missingBinding + " at byte 149");
reject(textOpt, "bare-value-pattern", "Some(_) => { 3 }", "Some => { 3 }",
    missingBinding + " at byte 304");

// A guard precedes the arm brace but sees its payload, including a
// substituted field type and a payload that shadows an outer Int.
const guardedText = `type Opt[T] = | None | Some(value: T)
type Box[T] = { value: T }
fn width(text: Int, item: Opt[Text]) -> Int {
    match item {
        Some(text) if len(text) > 0 => { return len(text) },
        _ => { return text },
    }
    return 0
}
fn count(item: Opt[Box[Text]]) -> Int {
    let n: Int = match item {
        Some(box) if len(box.value) > 0 => { len(box.value) },
        _ => { 0 },
    }
    return n
}
fn main() -> Int {
    print(width(7, Some("abc")))
    print(width(8, Some("")))
    print(width(9, None))
    let box: Box[Text] = Box[Text](value: "test")
    print(count(Some(box)))
    print(count(None))
    return 0
}
`;
execute("guarded-text", "3\n8\n9\n4\n0\n", guardedText);
reject(guardedText, "guard-text-as-int", "len(text) > 0", "len(to_text(text)) > 0",
    "error[E2S15]: builtin `to_text` expects Int for argument 1, got Text at byte 162");

// Exercise dynamically allocated Text through a nested record, a return
// and a labelled take. Check cleanup on both normal and failing exits.
const ownedText = `type Opt[T] = | None | Some(value: T)
type Box[T] = { value: T }
fn pack(s: Text) -> Box[Text] {
    let box: Box[Text] = Box[Text](value: s)
    return box
}
fn make(n: Int) -> Opt[Box[Text]] {
    let s: Text = "id-" + text_slice(to_text(n), 0, 2)
    return Some(pack(s))
}
fn consume(take into item: Opt[Box[Text]]) -> Int {
    match item { Some(s) => { print(s.value) }, None => { return 0 }, }
    return 1
}
fn main() -> Int {
    let item: Opt[Box[Text]] = make(57)
    print(consume(into: item))
    return 0
}
`;
execute("owned-text", "id-57\n1\n", ownedText);
execute("owned-fail", "", ownedText.replace("print(s.value)", "print(text_slice(s.value, 0, 6))"),
    "error[R020]: bounded Text slice out of range\n");
const consume = "    print(consume(into: item))";
reject(ownedText, "owned-twice", consume, consume + "\n" + consume,
    "error[E2S123]: `item` was already moved by `take` at bytes 530..534; first moved by `take` at bytes 499..503");

// Constructor spellings can also be lexical names. Use each binding only
// where visible and keep the exact application through a call or return.
// Inside Some, the expected type is Opt[Int]. Some(None) now selects its
// nullary constructor. Bind a fresh name here, retaining the parameter
// and local named None. The nested pattern is covered by adt-usefulness-stage2.
const shadowedValues = `type Opt[T] = | None | Some(value: T)
fn keep(None: Opt[Int]) -> Opt[Int] { return None }
fn forward(Some: Opt[Int]) -> Opt[Int] { return Some }
fn inner(item: Opt[Opt[Int]]) -> Opt[Int] {
    match item {
        Some(part) => { return part },
        _ => { return None },
    }
    return None
}
fn read(item: Opt[Int]) -> Int {
    match item { None => { return 0 }, Some(v) => { return v }, }
    return 9
}
fn main() -> Int {
    print(read(inner(None)))
    print(read(inner(Some(Some(49)))))
    let None: Opt[Int] = Some(51)
    print(read(None))
    print(read(keep(None)))
    print(read(forward(None)))
    return 0
}
`;
execute("shadowed-values", "0\n49\n51\n51\n51\n", shadowedValues);
reject(shadowedValues, "shadow-return", "keep(None: Opt[Int])", "keep(None: Opt[Bool])",
    "error[E2S32]: concrete enum binding has the wrong type at byte 84");
reject(shadowedValues, "shadow-call", "return Some }", "return Some(9) }",
    "error[E2S32]: concrete enum binding is not a constructor at byte 138");
reject(shadowedValues, "shadow-initializer", "    print(read(None))",
    "    let copy: Opt[Int] = None\n    print(read(copy))",
    "error[E2S32]: concrete enum binding is not a constructor at byte 559");

// Pass the bound inner application through a function before inspecting
// its tag. Both inner None and outer None must reach distinct arms.
const nestedOpt = opt.slice(0, event) + `fn make() -> Opt[Opt[Int]] { return Some(Some(51)) }
fn keep(value: Opt[Int]) -> Opt[Int] { return value }
fn read(item: Opt[Opt[Int]]) -> Int {
    match item {
        Some(inner) => {
            let copy: Opt[Int] = keep(inner)
            match copy {
                Some(number) => { return number },
                None => { return 2 },
            }
        },
        None => { return 3 },
    }
    return 4
}
fn main() -> Int {
    let full: Opt[Opt[Int]] = make()
    print(read(full))
    print(read(Some(None)))
    print(read(None))
    return 0
}
`;
execute("nested-opt", "51\n2\n3\n", nestedOpt);
reject(nestedOpt, "outer-as-inner", "keep(inner)", "keep(item)",
    "error[E2S32]: concrete enum binding has the wrong type at byte 272");
reject(nestedOpt, "inner-as-outer", "-> Opt[Int] { return value", "-> Opt[Opt[Int]] { return value",
    "error[E2S32]: concrete enum binding has the wrong type at byte 151");

// The same bare ADT appears inside an application, as a parameter, in
// return position, and in both statement and value matches.
execute("flat-color", "44\n33\n55\n", `type Opt[T] = | None | Some(value: T)
type Color = | Red | Blue
fn wrap(x: Color) -> Opt[Color] { return Some(x) }
fn pass(x: Color) -> Color { return x }
fn read(w: Opt[Color]) -> Int {
    match w {
        Some(c) => {
            let x: Color = pass(c)
            let n: Int = match x { Red => { 33 }, Blue => { 44 }, }
            return n
        },
        None => { return 55 },
    }
    return 0
}
fn main() -> Int {
    let c: Color = Blue
    print(read(wrap(c)))
    print(read(Some(Red)))
    print(read(None))
    return 0
}
`);

// Declaration order and an unrelated flat ADT must not determine whether
// a generic constructor or binding can reach a scalar C slot.
const positions = `type Opt[T] = | None | Some(value: T)
fn make() -> Opt[Int] { return Some(9) }
fn echo(a: Int) -> Int { return a }
fn main() -> Int {
    let a: Opt[Int] = make()
    match a { Some(v) => { print(v) }, None => { print(0) }, }
    return 0
}
`;
const inspect = "match a { Some(v) => { print(v) }, None => { print(0) }, }";
const onlyTyped = "is only valid in an explicitly typed enum initializer or match pattern";
for (const [name, input, at] of [
    ["generic", positions, 173],
    ["mixed", positions.replace("fn make()", "type Color = | Red | Blue\nfn make()"), 199],
]) {
    compare(fixture(name + "-value", input));
    for (const [label, statement, diagnostic, byte] of [
        ["binding", "print(a)", "concrete enum binding `a` is match-only in this Core slice", at],
        ["empty", "print(None)", "concrete enum constructor `None` " + onlyTyped, at],
        ["full", "print(Some(1))", "concrete enum constructor `Some` " + onlyTyped, at],
        ["call", "print(make())", "enum call requires an enum value position", at],
        ["argument", "print(echo(make()))", "enum call requires an enum value position", at + 5],
        ["match-take", inspect.replace("match a", "match take a"),
            "`match take` scrutinee must be the bounded Result[Fixed[S], DecimalError]", at + 5],
    ]) {
        reject(input, name + "-bad-" + label, inspect, statement,
            "error[E2S32]: " + diagnostic + " at byte " + byte);
    }
}

console.log("PASS: generic ADT execution at O0/O2 and ASan/UBSan, stable artifacts and exact refusals");
