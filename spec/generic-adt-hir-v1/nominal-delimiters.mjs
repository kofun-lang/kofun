// #1930. Keep the spelling with and without a trailing comma distinct until
// after tokenization. Only the checked declarations should be identical.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bytes, loadCompiler, text } from "../../bootstrap/stage2/host-driver.mjs";

const [profile, work, o0, o2] = process.argv.slice(2);
assert.ok(["adt", "record"].includes(profile) && work && o0 && o2);
const input = path.join(work, "nominal.kofun");
const logical = "src/nominal.kofun";
let printed;
const host = loadCompiler({
    print(value) { printed += text(value) + "\n"; },
    validate() { return ""; }, // All generated inputs are valid UTF-8.
});
const rows = [
    ["via-holder", "type Box[T] = { v: T }\ntype Wrapper = { h: Holder[Bool] }\ntype Holder[U] = { v: Box[U@] }", true],
    ["concrete", "type Box[T] = { v: T }\ntype Holder = { value: Box[Int@] }", true],
    ["instantiated", "type Box[T] = { v: T }\ntype Holder[U] = { v: Box[Int@] }\nfn act(v: Holder[Bool]) -> Int { return 0 }", true],
    ["forward", "type Holder = { v: Pair[Text,Int@] }\ntype Pair[A,B] = { left: A, right: B }", true],
    ["payload", "type X = | A | B(v: List[Int]@)", false],
    ["plain", "type X = | A | B(v: Int@)", false],
    ["binder", "type X[T@] = { v: T }", true],
    ["argument", "type X[T] = { v: T } type Y[U] = { v: X[U@] }", true],
    ["variant", "type X[T] = | A | B(v: T@)", false],
    ["nested", "type Box[T] = { value: T }\ntype X[T] = | A | B(v: Box[Box[T@]])", false],
    ["outer", "type Box[T] = { value: T }\ntype X[T] = | A | B(v: Box[Box[T]@])", false],
    ["multi", "pub type Pair[T, U@] = { left: T, right: U }", true],
    ["pair", "type Pair[T,U] = { left: T, right: U }\ntype X[V] = | A | B(p: Pair[Int,V@])", false],
    ["comment", "# ほか [, ,]\ntype Pair[T, U@] = { left: T, right: U }", true],
    ["string", "type X[T] = | A | B(v: T@) # ,(,,)", false],
];
const main = 'fn main() -> Int { print(",,") return 0 }\n';
let checked = 0;

function run(name, source, mode, diagnostic = "") {
    const ordinary = mode === "compile";
    const flag = ordinary ? "--compile-outcome" : `--emit-generic-${mode}-hir`;
    const outputs = (ordinary ? ["c", "ir", "tokens"] : ["json"])
        .map(ext => path.join(work, "nominal." + ext));
    const args = [input, ...outputs];
    if (!ordinary) args.push(logical);
    fs.writeFileSync(input, source);
    let first;
    for (const seed of [o0, o2, null]) {
        for (const warm of [false, true]) {
            const label = [mode, name, seed ?? "Kofun", warm ? "existing" : "absent"].join(" ");
            const prior = Buffer.from([0, 0xff, 10, 1]);
            for (const out of outputs) {
                if (warm) fs.writeFileSync(out, prior);
                else fs.rmSync(out, { force: true });
            }
            let result;
            if (seed) {
                result = spawnSync(seed, [flag, ...args], { encoding: "utf8" });
                if (result.error) throw result.error;
            } else {
                printed = "";
                const status = ordinary ? Number(host.compile_file(...args.map(bytes))) :
                    Number(!host[`emit_generic_${mode}_hir_file`](...args.map(bytes)));
                result = { status, stdout: printed, stderr: "" };
            }
            assert.equal(result.stderr, "", label);
            assert.equal(result.stdout, diagnostic || (ordinary ? outputs[0] + "\n" : ""), label);
            assert.equal(result.status, diagnostic ? 1 : 0, label);
            assert.equal(fs.readFileSync(input, "utf8"), source, label);
            const files = outputs.map(out => fs.existsSync(out) ? fs.readFileSync(out) : null);
            if (diagnostic) {
                assert.deepEqual(files[0], warm ? prior : null, label);
                if (diagnostic.startsWith("error[E2S35]")) {
                    // This control reaches name resolution after parsing.
                    const parsed = files.slice(1);
                    for (const file of parsed) assert.ok(file?.length && !file.equals(prior), label);
                    if (first) assert.deepEqual(parsed, first, label);
                    first = parsed;
                } else {
                    for (const file of files.slice(1)) assert.deepEqual(file, warm ? prior : null, label);
                }
            } else {
                for (const file of files) assert.ok(file?.length && !file.equals(prior), label);
                if (first) assert.deepEqual(files, first, label);
                first = files;
            }
            ++checked;
        }
    }
    return first?.[0];
}

for (const [name, declaration, record] of rows) {
    if (profile === "record" && !record) continue;
    const [left, right] = declaration.split("@");
    const comma = name === "comment" ? ", # 末尾 ],,\n  " : ",";
    const tail = right + "\n" + main;
    const byte = Buffer.byteLength(left + comma);
    const diagnostic = `error[E2S182]: empty member in type declaration at byte ${byte}\n`;
    for (const mode of profile === "adt" ? ["compile", "adt"] : ["record"]) {
        const bare = run(name + "-bare", left + tail, mode);
        const single = run(name + "-single", left + comma + tail, mode);
        if (mode !== "compile") assert.deepEqual(single, bare, name + " changed HIR");
        run(name + "-repeated", left + comma + "," + tail, mode, diagnostic);
    }
}

// The first empty member wins, including a leading comma or one between
// two real parameters. Neither a type nor a payload can fill it later.
for (const [name, marked, record] of [
    ["leading-binder", "type X[@,T] = { v: T }", true],
    ["middle-binder", "type X[T,@,U] = { v: T, u: U }", true],
    ["empty-binder", "type X[@,] = { v: Int }", true],
    ["leading-argument", "type X[T] = { v: T } type Y[T] = { v: X[@,T] }", true],
    ["leading-payload", "type X = | A | B(@,v: Int)", false],
    ["middle-payload", "type X = | A | B(v: Int,@,b: Bool)", false],
    ["triple", "type X[T] = | A | B(v: T,@,,)", false],
]) {
    if (profile === "record" && !record) continue;
    const byte = Buffer.byteLength(marked.split("@")[0]);
    for (const mode of profile === "adt" ? ["compile", "adt"] : ["record"]) {
        run(name, marked.replace("@", "") + "\n" + main, mode,
            `error[E2S182]: empty member in type declaration at byte ${byte}\n`);
    }
}

// Parameters, results, local annotations and constructors are also
// checked by the stand-alone projections, before layout or substitution.
const opt = "type Opt[T] = | Empty | Full(v: T)\n";
const box = "type Box[T] = { v: T }\n";
const modes = profile === "adt" ? ["compile", "adt"] : ["record"];
for (const [name, marked, record] of [
    ["argument-adt", opt + "fn f(v: Opt[Int@]) -> Int { return 0 }", false],
    ["argument-record", box + "fn f(v: Box[Int@]) -> Int { return 0 }", true],
    ["argument-nested", opt + box + "fn f(v: Opt[Box[Int@]]) -> Int { return 0 }", false],
    ["result-adt", opt + "fn f(v: Opt[Int]) -> Opt[Int@] { return v }", false],
    ["result-record", box + "fn f(v: Box[Int]) -> Box[Int@] { return v }", true],
    ["local", opt + "fn f() -> Int { let a: Opt[Int@] = Full(1) return 0 }", false],
    ["constructor", box + "fn f() -> Int { let a: Box[Int] = Box[Int@](v: 1) return 0 }", true],
]) {
    if (profile === "record" && !record) continue;
    const [left, right] = marked.split("@");
    const tail = right + "\n" + main;
    for (const mode of modes) {
        const bare = run(name + "-bare", left + tail, mode);
        const single = run(name + "-single", left + "," + tail, mode);
        if (mode !== "compile") assert.deepEqual(single, bare, name + " changed HIR");
        for (const comma of [",", ", # 続き ,]\n "]) {
            const byte = Buffer.byteLength(left + comma);
            run(name, left + comma + "," + tail, mode,
                `error[E2S182]: empty member in type application at byte ${byte}\n`);
        }
    }
}
for (const [name, marked, record] of [
    ["leading", box + "fn f(x: Box[@,Int]) -> Int { return 1 }", true],
    ["unrelated", opt + box + "fn f(x: Box[@,Int]) -> Int { return 1 }", false],
    ["empty-argument", opt + "fn f(x: Opt[@,]) -> Int { return 1 }", false],
    ["before-arity", opt + "fn f(x: Opt[Int,Bool,@,]) -> Int { return 1 }", false],
    ["nested-record", box + "fn f(x: Box[Box[Int,@,]]) -> Int { return 1 }", true],
]) {
    if (profile === "record" && !record) continue;
    const byte = Buffer.byteLength(marked.split("@")[0]);
    for (const mode of modes) {
        run(name, marked.replace("@", "") + "\n" + main, mode,
            `error[E2S182]: empty member in type application at byte ${byte}\n`);
    }
}
if (profile === "adt") {
    const early = box + "fn f(x: Box[Int,";
    const late = ",]) -> Int { return 0 }\ntype Later[T,,] = { v: T }\n";
    run("earlier-annotation", early + late + main, "compile",
        `error[E2S182]: empty member in type application at byte ${Buffer.byteLength(early)}\n`);
    // Unrelated errors in a function body retain their own diagnostic.
    run("local-type", "fn main() -> Int { type X[T,,] = { v:T } let foo = 0 return 0 }\n",
        "compile", "error[E2S35]: unknown lexical binding `X` at byte 24\n");
}

// Lexing the whole file precedes declaration processing.
const broken = 'type X[T,,] = { v: T }\nfn main() -> Int { print("broken) return 0 }\n';
for (const mode of profile === "adt" ? ["compile", "adt"] : ["record"]) {
    run("lexical", broken, mode, `error[E2S01]: unterminated string at byte ${broken.indexOf('"')}\n`);
}
console.log(`PASS: ${checked} ${profile} declaration delimiter checks, O0/O2 and hosted, cold and warm`);
