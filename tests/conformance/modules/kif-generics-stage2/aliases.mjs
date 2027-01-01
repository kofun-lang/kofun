// The caller has published Box and identity together and removed their source.
import assert from "node:assert/strict";
import fs from "node:fs";

export function withAlias(source, name) {
    return source.replaceAll("api.", name + ".").replace("import demo.api\n", "import demo.api as " + name + "\n");
}

export function checkAliases({ base, publicAnswer, packageAnswer, packageId, moduleId, external, invoke, reject, out }) {
    const direct = base.replace("return item.value", "return api.identity[Int](item.value)");
    const field = withAlias(base, "lib");
    const call = withAlias(direct, "lib");
    assert.equal(invoke(direct), "");
    const callAnswer = fs.readFileSync(out);
    assert.notDeepEqual(callAnswer, publicAnswer);

    function accept(source, answer, options) {
        fs.writeFileSync(out, "stale");
        assert.equal(invoke(source, options), "");
        assert.deepEqual(fs.readFileSync(out), answer);
    }

    // Same-name aliases are explicit. A qualifier can also coincide with
    // a type, callee or primitive name without renaming that declaration.
    const longest = "測".repeat(85) + "x";
    for (const name of ["api", "Box", "identity", "Int", "資料", longest]) {
        accept(withAlias(base, name), publicAnswer);
        accept(withAlias(direct, name), callAnswer);
    }
    accept(field, packageAnswer, { caller: packageId });
    accept(call.replace("demo.api", "moved.subsystem.reader"), callAnswer,
        { dependency: "moved.subsystem.reader" });
    accept(call.replace("demo.api", "reader"), callAnswer, { dependency: "reader" });
    accept(call.replace("demo.api", "demo.as"), callAnswer, { dependency: "demo.as" });
    accept(call.replace(" as lib", "  as\tlib # alias").replaceAll("\n", "\r\n"), callAnswer);
    // Once renamed, the old final component is free for local use.
    accept(call.replaceAll("item", "api"), callAnswer);
    accept(call.replace("fn project", "fn api"), callAnswer);

    const bad = (program, diagnostic = "KIF-v3-import", options) => reject(program, diagnostic, options, callAnswer);
    // Count dots and UTF-8 bytes in the path, excluding the local alias.
    const path = ("a".repeat(255) + ".").repeat(3) + longest;
    const over = "a" + path;
    accept(call.replace("demo.consumer", path), callAnswer);
    accept(call.replace("demo.api", path), callAnswer, { dependency: path });
    bad(call.replace("demo.consumer", over), "KIF-v3-import:module path exceeds 1024 bytes including dots");
    bad(call.replace("demo.api", over), "KIF-v3-import:import path exceeds 1024 bytes including dots",
        { dependency: over });

    // Use the same spelling at the binding and both uses. A stale
    // qualifier must not mask acceptance of a reserved alias.
    for (const name of [
        "_", "as", "fn", "let", "mut", "own", "read", "edit", "take", "return", "if", "else", "for", "in",
        "while", "break", "continue", "match", "true", "false", "null", "law", "monad", "meta", "type",
    ]) bad(withAlias(direct, name));
    for (const name of [
        "", "1", "lib.more",
        "lib as other", "lib, other", "lib extra", "lib # hidden\nimport demo.api", "\nlib",
    ]) bad(call.replace("as lib", "as " + name));
    bad(call.replace("as lib", "as lib;"), "E2S50");
    bad(withAlias(direct, longest + "x"), "E2S55");
    const start = Buffer.byteLength("module demo.consumer\nimport demo.api as ");
    bad(withAlias(direct, "A\u030a"), `KIF-v3-consumer:identifier at byte ${start} must use NFC spelling`);
    accept(withAlias(direct, "Å"), callAnswer);
    for (const program of [
        call.replace(" as lib", "\nas lib"), call.replace(" as lib", " as # comment\nlib"),
        call.replace("demo.consumer", "demo.consumer as app"), call.replace("demo.consumer", "demo.api"),
        call.replace("demo.api", ".api"), call.replace("demo.api", "vendor:demo.api"),
        call.replace("demo.api", "demo.api.{Box}"), call.replace("import", "pub import"),
        call.replace("import", "from demo.api import Box\nimport"),
        call.replace("as lib", "as lib\nimport demo.other as lib"),
        call.replaceAll("item", "lib"), call.replace("fn project", "fn lib"),
        call.replace("lib.Box", "api.Box"), call.replace("lib.Box", "Lib.Box"),
    ]) bad(program);
    bad(call, "KIF-v3-import:expected DEPENDENCY_PATH to match the imported path demo.api", { dependency: "lib" });
    bad(call, "KIF-v3-import", { dependency: "demo.lib" });
    const stale = call.replace("lib.identity", "api.identity");
    bad(stale, "KIF-v3-consumer:expected a field of item or a qualified call via lib");
    bad(stale.replace("lib.Box[Int]", "Int").replace("item.value", "item"),
        "KIF-v3-consumer:expected a qualified call via lib");
    bad(call.replace("lib.identity", "identity"), "KIF-v3-consumer");
    bad(call.replace("lib.identity", "lib.missing"), "KIF-call-lookup:not-found (requested function missing)");
    bad(call.replace("identity[Int]", "identity[Bool]"), "KIF-call-argument");
    bad(call.replace("item.value", "item.missing"), "KIF-record-lookup");
    bad(field.replace("lib.Box", "lib.Hidden").replace("item.value", "item.保存"),
        "KIF-record-lookup:visibility");
    bad(call, "KIF-call-lookup:provider (check package ID against the resolved dependency)",
        { ids: ["--provider", external, moduleId] });
    bad(field, "KIF-record-lookup:provider (check module ID against the resolved dependency)",
        { ids: ["--provider", packageId, external] });
    bad(call, "KIF-unsupported-schema", { ids: [] });
    assert.equal(invoke(field), "");
    assert.deepEqual(fs.readFileSync(out), publicAnswer);
}
