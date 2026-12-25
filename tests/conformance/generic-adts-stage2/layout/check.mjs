import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bytes, loadCompiler, text } from "../../../../bootstrap/stage2/host-driver.mjs";
import { primitiveTypeId, validateDocument } from "../../../../spec/generic-adt-hir-v1/model.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../../../..");
const [binary, work, mode] = process.argv.slice(2);
assert.ok(binary && work && ["--self-test", "--generated"].includes(mode));
const source = join(here, "constructors.kofun");
const cc = process.env.CC || "cc";
const flags = ["-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic"];
const read = file => readFileSync(file, "utf8");
const output = name => join(work, name);
const run = (command, args) => execFileSync(command, args, { encoding: "utf8" });
const primitive = { Bool: "bool", Int: "int64_t", Text: "const char *" };

// Each entry binds a concrete type to one factory per constructor, in tag
// order. The expected shapes are independent of both emitted C and HIR.
const cases = [
    ["Flag[Bool]", [["Up", null, "flag_up"], ["Down", null, "flag_down"]]],
    ["Flag[Int]", [["Up", null, "other_up"], ["Down", null, "other_down"]]],
    ["Opt[Bool]", [["None", null, "absent"], ["Some", "Bool", "present"]]],
    ["Opt[Int]", [["None", null, "missing"], ["Some", "Int", "number"]]],
    ["Either[Int,Text]", [["Left", "Int", "left_number"], ["Right", "Text", "right_text"]]],
    ["Either[Text,Int]", [["Left", "Text", "left_text"], ["Right", "Int", "right_number"]]],
    ["Either[Nine[Bool],Int]", [["Left", "Nine[Bool]", "nested"], ["Right", "Int", "fallback"]]],
];
const shapes = [
    ...cases.map(([id, variants]) => ({
        id, kind: "adt", constructors: variants.map(([name, payload]) => ({ name, payload })),
    })),
    { id: "Nine[Bool]", kind: "record", fields: [..."abcdefghi"].map(name => ({ name, type: "Bool" })) },
];

let printed = "";
const kofun = loadCompiler({ print: line => { printed += text(line) + "\n"; }, validate: () => "" });
function checkHir() {
    const logical = "main.kofun";
    const native = output("native.json"), hosted = output("hosted.json");
    run(binary, ["--emit-generic-adt-hir", source, native, logical]);
    assert.ok(kofun.emit_generic_adt_hir_file(bytes(source), bytes(hosted), bytes(logical)), printed);
    assert.equal(read(hosted), read(native), "both halves must emit identical ADT HIR");
    const hir = JSON.parse(read(native));
    validateDocument(hir, logical);
    const names = new Map(hir.declarations.map(d => [d.id, d.name]));
    for (const name of Object.keys(primitive)) names.set(primitiveTypeId(name), name);
    const nominal = (name, args) => name + "[" + args.map(typeName).join(",") + "]";
    function typeName(ref) {
        const name = names.get(ref.id);
        assert.ok(name, "unresolved payload type");
        return ref.tag === "primitive" ? name : nominal(name, ref.arguments);
    }
    const actual = hir.declarations.flatMap(d => d.applications.map(app => {
        const id = nominal(d.name, app.arguments);
        const kind = d.kind;
        if (kind === "record") {
            return { id, kind, fields: app.fields.map(f => ({ name: f.name, type: typeName(f.type) })) };
        }
        return { id, kind, constructors: app.constructors.map(c => ({
            name: c.name, payload: c.payload.length ? typeName(c.payload[0].type) : null,
        })) };
    }));
    assert.deepEqual(actual, shapes, "all source applications and substituted members");
}

function describe() {
    const types = [
        { id: "Bool", kind: "scalar", scalar: "Bool" },
        { id: "Int", kind: "scalar", scalar: "Int" },
        { id: "Text", kind: "text" },
        ...shapes,
    ];
    const layout = join(root, "spec/aggregate-layout-v1");
    const file = output("input.json");
    writeFileSync(file, JSON.stringify({ schema: "kofun.aggregate-layout-document/v1", types }));
    const { layouts } = JSON.parse(run(process.execPath, [
        join(layout, "layout.mjs"), "describe", join(layout, "targets/x86_64-linux.json"), file,
    ]));
    return new Map(layouts.map(x => [x.id, x]));
}

// Only this adapter depends on backend names. Recover the concrete type from
// each factory's C definition, without using its layout as the expectation.
function probe(c, layouts) {
    const returns = new Map([...c.matchAll(/^static\s+(\w+)\s+kofun_fn_(\w+)\(void\)\s*\{/gm)]
        .map(([, type, name]) => [name, type]));
    const types = new Map(Object.entries(primitive));
    types.set("Nine[Bool]", returns.get("bits"));
    for (const [id, variants] of cases) types.set(id, returns.get(variants[0][2]));
    const checks = ["#include <stddef.h>", "#include <stdbool.h>", "#include <stdint.h>", "#include <string.h>"];
    const tags = [];
    const check = (expr, label) => checks.push(`_Static_assert(${expr}, "${label}");`);
    const seen = [];
    for (const { id } of shapes) {
        const type = types.get(id);
        assert.ok(type, "missing C factory for " + id);
        const layout = layouts.get(id);
        for (const other of seen) {
            check(`_Generic((${type} *)0, ${other} *: 0, default: 1)`, id + " distinct type");
        }
        seen.push(type);
        check(`sizeof(${type}) == ${layout.size}`, id + " size");
        check(`_Alignof(${type}) == ${layout.align}`, id + " alignment");
        function member(field, expected, offset, size) {
            const value = `((${type} *)0)->${field}`;
            check(`offsetof(${type}, ${field}) == ${offset}`, id + " " + field + " offset");
            check(`sizeof(${value}) == ${size}`, id + " " + field + " width");
            check(`_Generic(&(${value}), ${expected} *: 1, default: 0)`, id + " " + field + " type");
        }
        if (layout.kind === "record") {
            for (const f of layout.fields) member("f_" + f.name, types.get(f.type), f.offset, f.size);
            continue;
        }
        member("tag", "uint8_t", layout.tag_offset, layout.tag_width);
        const variants = cases.find(([name]) => id === name)[1];
        for (const variant of layout.constructors) {
            const factory = variants[Number(variant.tag)][2];
            assert.equal(returns.get(factory), type, "wrong return type for " + factory);
            tags.push(`    ${type} v_${factory} = kofun_fn_${factory}();\n` +
                `    if (v_${factory}.tag != ${variant.tag}) return ${tags.length + 1};`);
            // A union rounds up to its alignment. Its largest member can be
            // nine bytes even though the union itself occupies sixteen.
            if (variant.payload) member("payload_" + variant.name, types.get(variant.payload),
                layout.payload_offset, variant.payload_size);
        }
    }
    // Observe the active arm directly. A generator that swaps both the
    // constructor and match tags would otherwise agree with itself.
    const values = [
        "    if (!v_present.payload_Some) return 20;",
        "    if (v_number.payload_Some != 42) return 21;",
        "    if (v_left_number.payload_Left != 7 || v_right_number.payload_Right != 9) return 22;",
        '    if (!v_left_text.payload_Left || strcmp(v_left_text.payload_Left, "left")) return 23;',
        '    if (!v_right_text.payload_Right || strcmp(v_right_text.payload_Right, "right")) return 24;',
        "    if (v_fallback.payload_Right != 17) return 25;",
        ...[..."abcdefghi"].map((field, i) =>
            `    if (v_nested.payload_Left.f_${field} != ${i % 2 === 0}) return ${26 + i};`),
    ];
    return [...checks, "int main(void) {", ...tags, ...values, "    return 0;", "}"].join("\n") + "\n";
}

function compile(c, layouts, optimization, expectedError) {
    const file = output("checked.c"), exe = output("checked");
    writeFileSync(file, "#define main kofun_program_main\n" + c + "\n#undef main\n" + probe(c, layouts));
    const result = spawnSync(cc, [...flags, optimization, file, "-o", exe], { encoding: "utf8" });
    if (result.error) throw result.error;
    if (expectedError) {
        assert.equal(result.status, 1, "accepted mutation: " + expectedError);
        assert.ok(result.stderr.includes(expectedError), result.stderr);
        return;
    }
    assert.equal(result.status, 0, result.stderr);
    return spawnSync(exe, [], { encoding: "utf8" });
}

function standalone(c, optimization) {
    const file = output("standalone.c"), exe = output("standalone");
    writeFileSync(file, c);
    run(cc, [...flags, optimization, file, "-o", exe]);
    assert.equal(run(exe, []), "", "unexpected output from the fixture main");
}

function selfTest(layouts) {
    const ref = read(join(here, "reference.c"));
    for (const opt of ["-O0", "-O2"]) assert.equal(compile(ref, layouts, opt).status, 0);
    const mutations = [
        ["uint8_t tag; } Flag;", "uint8_t tag; int64_t spare; } Flag;", "Flag[Bool] size"],
        ["struct { uint8_t tag; } OtherFlag;", "Flag OtherFlag;", "Flag[Int] distinct type"],
        ["uint8_t tag; int64_t payload_Some", "uint64_t tag; int64_t payload_Some", "Opt[Int] tag width"],
        ["const char *payload_Right", "const void *payload_Right", "Either[Int,Text] payload_Right type"],
        ["union { Nine", "struct { Nine", "Either[Nine[Bool],Int] payload_Right offset"],
    ];
    for (const [from, to, reason] of mutations) {
        const bad = ref.replace(from, to);
        assert.notEqual(bad, ref, reason);
        // Reject a well-formed layout for the specified reason. A syntax
        // error in the control is a broken test, never a successful refusal.
        standalone(bad, "-O0");
        compile(bad, layouts, "-O0", reason);
    }
    const badTag = ref.replace("(Flag){.tag = 1}", "(Flag){.tag = 0}");
    assert.equal(compile(badTag, layouts, "-O0").status, 2, "wrong Down tag must be observed");
    const badValue = ref.replace("(OptInt){1, 42}", "(OptInt){1, 0}");
    assert.equal(compile(badValue, layouts, "-O0").status, 21, "lost Some payload must be observed");
    console.log("PASS: both HIRs, C11 reference and seven bad controls (no generated C tested)");
}

function generated(layouts) {
    const files = prefix => ["c", "ir", "tokens"].map(ext => output(prefix + "." + ext));
    const native = files("native"), hosted = files("hosted");
    const result = spawnSync(binary, ["--compile-outcome", source, ...native], { encoding: "utf8" });
    if (result.error) throw result.error;
    printed = "";
    const status = Number(kofun.compile_file(...[source, ...hosted].map(bytes)));
    assert.equal(status, result.status, "pair disagreement on constructor program");
    assert.equal(result.status, 0, result.stdout + result.stderr + printed);
    for (const [i, file] of native.entries()) assert.equal(read(file), read(hosted[i]), file);
    for (const opt of ["-O0", "-O2"]) {
        standalone(read(native[0]), opt);
        assert.equal(compile(read(native[0]), layouts, opt).status, 0);
    }
    console.log("PASS: emitted C11 layouts, tags and payloads at -O0 and -O2");
}

checkHir();
const layouts = describe();
if (mode === "--self-test") selfTest(layouts);
else generated(layouts);
