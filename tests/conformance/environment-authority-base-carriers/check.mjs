// #1541. Start with a real source unit. Exercise the private C11 functions
// in that same unit, without a source constructor or a host environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../bootstrap/stage2/host-driver.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const cli = path.resolve(here, "../../../bin/kofun");
const work = process.argv[2];
const file = name => path.join(work, name);
const read = filename => fs.readFileSync(filename, "utf8");
const program = read(path.join(here, "helpers.kofun"));
const main = "fn main(take root: RootAuthority) -> Int { return 0 }\n";
let printed = "";
const hosted = loadCompiler({ validate: () => "", print(v) { printed += text(v) + "\n"; } });

function run(binary, args, status = 0, stderr = "") {
    const r = spawnSync(binary, args, { cwd: work, encoding: "utf8" });
    if (r.error) throw r.error;
    const detail = [binary, ...args, r.stdout.slice(-180), r.stderr.slice(-720)].join(" ");
    assert.equal(r.status, status, detail);
    assert.equal(r.stderr, stderr, detail);
    return r.stdout;
}

function compile(name, source, expected = "") {
    const input = file(name + ".kofun");
    fs.writeFileSync(input, source);
    const artifacts = suffix => [".c", ".ir", ".tokens"].map(ext => file(name + suffix + ext));
    const seed = artifacts("");
    const other = artifacts(".host");
    const status = expected ? 1 : 0;
    const message = run(file("seed"), ["--compile-outcome", input, ...seed], status);
    printed = "";
    assert.equal(Number(hosted.compile_file(...[input, ...other].map(bytes))), status, name);
    assert.equal(printed, message.replace(seed[0], other[0]), name);
    for (let i = 0; i < seed.length; ++i) {
        const get = f => fs.existsSync(f) ? read(f) : null;
        const product = get(seed[i]);
        assert.ok(product === get(other[i]), "compiler disagreement for " + seed[i]);
        if (i && product) assert.doesNotMatch(product, /kofun_env_|internal-dropped\||entry-candidate\||\nhelper\|/);
    }
    if (expected) {
        assert.ok(message.startsWith("error[" + expected + "]:"), name + " " + message);
        assert.ok(!fs.existsSync(seed[0]), name);
        return;
    }
    return read(seed[0]);
}

function once(source, match, replacement) {
    const parts = source.split(match);
    assert.equal(parts.length, 2, "expected one site for " + match);
    return parts[0] + replacement + parts[1];
}

function observe(source) {
    const names = [];
    for (const match of program.matchAll(/^fn (\w+)\(/gm)) {
        if (match[1] === "main") continue;
        const fn = "kofun_env_fn_" + Buffer.byteLength(program.slice(0, match.index));
        assert.ok(source.includes("bool " + fn + "("), match[1]);
        names.push("#define helper_" + match[1] + " " + fn);
    }
    source = once(source, "kofun_env_alloc(size_t n) { return malloc(n); }",
        "kofun_env_alloc(size_t n) { return count_alloc(n); }");
    source = once(source, "kofun_env_free(void *p) { free(p); }",
        "kofun_env_free(void *p) { count_free(p); }");
    const root = "static int kofun_root_entry(";
    source = once(source, root, "static void probe_entry(KofunRootAuthority *, KofunRootIdentity);\n" + root);
    const guard = source.match(/if \(!kofun_root_edit_borrow\((k_b\d+), invocation\)\) return 1;/);
    assert.ok(guard);
    source = once(source, guard[0], guard[0] + "\n    probe_entry(" + guard[1] + ", invocation);");

    // Move the actual root release ahead of the sentinel's destructor, or
    // omit exactly one of the two releases. Separate normal and fallback
    // retirements so a leak recovered by the wrapper cannot pass.
    const check = "if (kofun_env_authority_outstanding()) return false;";
    source = once(source, check,
        "++attempts;\n    if (kofun_env_authority_outstanding()) { ++refused; return false; }");
    source = once(source, "    kofun_root_retire();", "    ++clean_releases;\n    kofun_root_retire();");
    const retire = "kofun_root.phase = ROOT_RELEASED;";
    source = once(source, retire, "++retirements; " + retire);
    const release = "kofun_root_release(" + guard[1] + ", invocation);";
    source = once(source, release, "if (fault != REVERSED && fault != MISSING_ROOT) { " + release + " }");
    const dispose = "r->destroy(r->payload);";
    source = once(source, dispose, "if (fault == REVERSED) assert(!kofun_root_release(kofun_root.owner, r->invocation));\n    " + dispose);
    const decl = Buffer.byteLength(program.slice(0, program.indexOf("a:", program.indexOf("fn consume("))));
    const obligation = "    release_" + decl + " = true;";
    source = once(source, obligation, "    release_" + decl + " = fault != MISSING_CHILD;");
    return names.join("\n") + "\n" + source;
}

const product = compile("helpers", program);
assert.doesNotMatch(product, /sentinel|probe_entry|getenv\(|\benviron\b/);
run(cli, ["build", file("helpers.kofun"), "-o", file("plain"), "--emit-c", file("built.c")]);
assert.ok(read(file("built.c")) === product, "build must execute the checked C11 unit");
assert.equal(run(file("plain"), []), "");
fs.writeFileSync(file("product.c"), observe(product));
for (const optimization of ["-O0", "-O2"]) {
    const flags = ["-std=c11", "-pedantic", "-Wall", "-Wextra", "-Werror", optimization];
    run(process.env.CC || "cc", [...flags, "-I", work, path.join(here, "probe.c"), "-o", file("probe")]);
    assert.equal(run(file("probe"), [], 0, "error[R010]: operator `//` failed: division by zero\n"), "");
}
console.log("PASS: C11 carrier calls, variants, managed payloads, refusal, repeated transfers and root release order");

assert.doesNotMatch(compile("root", main), /kofun_env_|KofunEnvironment/);
const shadow = "type Option[T] = | Some(t: T) | None\nfn own(v: Option[Text]) -> Option[Text] { return v }\n";
assert.doesNotMatch(compile("user-option", shadow + main), /kofun_env_|KofunOptionText/);
for (const [name, code, source] of [
    ["guard", "E2S236", "fn inspect(take v: Result[EnvironmentKey, InvalidEnvironmentKey]) -> Int { match take v { Ok(x) if 1 > 2 => { return 1 }, Err(_) => { return 2 }, } }"],
    ["question", "E2S236", "fn f(take v: Result[Option[Text],EnvironmentReadError]) -> Int { let a = v? return 1 }"],
    ["implicit", "E2S236", "fn bad(v: Option[Text]) -> Int { v }"],
    ["value", "E2S236", "fn bad(v: Option[Text]) -> Int { return match v { Some(_) => 1, None => 0, } }"],
    ["missing", "E2S236", "fn bad(v: Result[Option[Text], EnvironmentReadError]) -> Int { match v { Err(e) => { return 1 }, } }"],
    ["mismatch", "E2S236", "fn bad(v: List[EnvironmentKey]) -> EnvironmentKey { return v }"],
    ["split", "E2S236", "fn x(v: List[Environment Key]) -> List[EnvironmentKey] { return v }"],
    ["dupe", "E2S16", "fn key(v: EnvironmentKey) -> EnvironmentKey { return v }\nfn key(v: EnvironmentKey) -> EnvironmentKey { return v }"],
    ["copy", "E353", "fn consume(take a: EnvironmentAuthority) -> Int { let c = a return 2 }"],
    ["reuse", "E354", "fn sink(take a: EnvironmentAuthority) -> Int { return 0 }\nfn give(take a: EnvironmentAuthority) -> Int { let k = sink(take a) return sink(take a) }"],
    ["borrow", "E355", "fn give(read a: EnvironmentAuthority) -> EnvironmentAuthority { return a }"],
    ["forge", "E2S236", "fn forge(v: Int) -> EnvironmentAuthority { return v }"],
    ["compare", "E353", "fn bad(read a: EnvironmentAuthority) -> Int { if a == a { return 1 } return 0 }"],
    ["hash", "E2S236", "fn bad(read a: EnvironmentAuthority) -> Int { return hash(a) }"],
    ["bytes", "E2S236", "fn bad(read a: EnvironmentAuthority) -> Text { return serialize(a) }"],
    ["pointer", "E2S236", "fn bad(read a: EnvironmentAuthority) -> Int { return address(a) }"],
    ["composite", "E2S35", "fn bad(v: Result[EnvironmentAuthority, EnvironmentGrantError]) -> Int { return 0 }"],
    ["spent", "E2S236", "fn bad(take a: EnvironmentAuthority) -> EnvironmentAuthority { let b = take a let c = take b return b }"],
]) compile(name, source + "\n" + main, code);
// A move in a returning branch cannot affect another path. A move on
// any path continuing to a join must prevent a second use at that join.
compile("fallthrough-authority", "fn bad(take a: EnvironmentAuthority, n: Int) -> EnvironmentAuthority {\n" +
    "    let local = take a\n    if n == 0 { let moved = take local }\n    return local\n}\n" + main, "E2S236");
compile("fallthrough-list", "fn bad(take xs: List[EnvironmentKey], v: Option[Text]) -> List[EnvironmentKey] {\n" +
    "    match v { Some(_) => { let moved = take xs }, None => {} }\n    return xs\n}\n" + main, "E2S236");

const keys = "fn count(take v: List[EnvironmentKey]) -> Int { return len(v) }\n";
const typo = main.replace("return 0", "return typo");
for (const [index, source] of [keys + typo, typo + keys].entries()) {
    compile("scope-" + index, source, "E2S35");
}
console.log("PASS: preserved ordinary and nominal types, unsupported matches, invalid calls and authority escapes");

const native = "kofun native: unsupported function Core at byte 10: native Core function parameters require Int or Text";
for (const [target, diagnostic] of [
    ["x86_64-linux", native], ["aarch64-linux", native],
    ["wasm32", "kofun wasm32: line 1: wasm32 Core accepts only Int parameters"],
    ["wasm32-hostabi1", "kofun wasm32: line 1: wasm32-hostabi1 List type must be Text, List[Int], or List[Text]"],
]) {
    const out = file(target);
    for (const prior of [false, true]) {
        if (prior) fs.writeFileSync(out, "previous");
        assert.equal(run(cli, ["build", file("helpers.kofun"), "--target", target, "-o", out], 1, diagnostic + "\n"), "");
        if (prior) assert.equal(read(out), "previous");
        else assert.ok(!fs.existsSync(out), target);
    }
}
console.log("PASS: native and Wasm reject this unit before publishing any output");
