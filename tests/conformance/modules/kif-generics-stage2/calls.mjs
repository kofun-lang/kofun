// A compiler-made interface is the only provider input to the resolver.
// Compute every output byte independently from the requested bindings and
// the generic HIR and KIF models, including the open and closed masks.
import assert from "node:assert/strict";
import fs from "node:fs";
import { constructedTypeId, typeParameterId } from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    computeDigests, decodeDocument, encodeDocument, encodeTypeRef, RECORD_KINDS as kind, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";
import { external, primitive, profile } from "../kif-generics-nominal-reader/fixtures.mjs";
import { wire } from "../kif-generics-nominal-reader/invalid.mjs";
import {
    constant, identity, left, local, mixed, right, second, secret, source,
} from "../kif-generics-function-templates/examples.mjs";
import { functionId, instanceId, provider, seal } from "../kif-generics-function-templates/oracle.mjs";

const select = { ...second, name: "second", modes: [1, 2] };
const discard = { ...second, name: "discard", modes: [3, 2] };
const wide = { ...mixed, modes: [1, 1, 3, 2, 2, 2, 1, 2] };
const longName = { ...identity, name: "x".repeat(127) };
const functions = [identity, select, left, second, discard, constant, wide, local, secret, longName];
const pair = (a, b) => ({ name: "Pair", args: [a, b], fields: [["left", a], ["right", b], ["flag", "Bool"]] });
const box = t => ({ name: "Box", args: [t], fields: [["value", t]] });
const hidden = { name: "Hidden", args: ["Text"], fields: [["保存", "Text"]], view: "internal" };
const type = name => encodeTypeRef(primitive(name)).toString("hex");
const names = ["Int", "Bool", "Text"];

function application(receiver, fn, args, values, result) {
    return "module demo.consumer\nimport demo.api\nfn useValue(read item: " + receiver + ") -> " +
        result + " { return api." + fn + "[" + args + "](" + values + ") }\n";
}

function expected(doc, logical, fn, types, record, slots, samePackage) {
    const digest = computeDigests(doc);
    const view = samePackage ? "package-internal" : "public";
    const rows = [
        "kofun-kif-generic-call/v1",
        `compiled-interface|package=${doc.packageId}|module=${doc.moduleId}|view=${view}|digest=` +
            (samePackage ? digest.internalDigest : digest.publicDigest).toString("hex"),
    ];
    function binding(label, id, visibility, args, instance) {
        const binders = args.map((_, i) => typeParameterId(id, i));
        return `${label}|declaration=${id}|visibility=${visibility}|binders=${binders}` +
            `|arguments=${args.map(type)}|instance=${instance}`;
    }
    if (record) {
        const id = profile(logical).record(record.name);
        rows.push(binding("record-receiver", id, record.view || "public", record.args,
            constructedTypeId(id, record.args.map(primitive))));
    }
    const id = functionId(logical, fn.name);
    const records = fn.view === "internal" ? doc.internalRecords : doc.publicRecords;
    const body = records.find(r => r.kind === kind.GenericBodyTemplate && r.declaration === id);
    rows.push(binding("generic-call", id, fn.view, types, instanceId(id, types)) +
        `|template=${body.id}|body=${body.bodyDigest}`);
    const parameters = fn.parameters.map(t => Number.isInteger(t) ? types[t] : t);
    const result = parameters[fn.slot];
    let text = result === "Text" ? 256 : 0;
    parameters.forEach((t, i) => {
        const origin = record ? "field|ordinal=" + slots[i] : "parameter";
        const mode = ["", "plain", "read", "take"][fn.modes[i]];
        if (t === "Text") {
            assert.notEqual(mode, "take");
            text |= 1 << i;
        }
        rows.push(`argument|index=${i}|source=${origin}|mode=${mode}|type=${type(t)}`);
    });
    rows.push(`return|slot=${fn.slot}|type=${type(result)}|type-id=${primitive(result).id}` +
        `|layout-inputs=${body.layoutInputs}|cleanup-inputs=${body.cleanupInputs}|text=${text}|taken=0|cleanup=0`);
    return Buffer.from(rows.join("\n") + "\n");
}

export function checkCalls({ logical, nominal, types, publish, invoke, reject, moved, kif, out, legacy, consumer }) {
    function combined(declarations) {
        const f = provider(logical, declarations).document;
        const merge = view => sortRecords([...nominal[view], ...f[view]]);
        return { ...f, publicRecords: merge("publicRecords"), internalRecords: merge("internalRecords") };
    }
    let positives = 0;
    function check(doc, fn, args, parameter, slots = [], samePackage = false) {
        const record = typeof parameter === "string" ? null : parameter;
        const receiver = record ? `api.${record.name}[${record.args}]` : parameter;
        const values = record ? slots.map(i => "item." + record.fields[i][0]) : fn.parameters.map(() => "item");
        const result = record ? record.fields[slots[fn.slot]][1] : parameter;
        const program = application(receiver, fn.name, args, values, result);
        assert.equal(invoke(program, { caller: samePackage ? doc.packageId : external }), "");
        const answer = fs.readFileSync(out);
        assert.deepEqual(answer, expected(doc, logical, fn, args, record, slots, samePackage));
        ++positives;
        return answer;
    }
    const plain = provider(logical, functions).document;
    const doc = combined(functions);
    for (const [text, model] of [[source(functions), plain], [types + source(functions), doc]]) {
        publish(text, model);
        for (const t of names) {
            for (const same of [false, true]) {
                check(model, identity, [t], t, [], same);
                check(model, select, [t, t], t, [], same);
            }
            check(model, local, [t], t, [], true);
        }
        check(model, longName, ["Int"], "Int");
    }
    for (const a of names) {
        check(doc, identity, [a], box(a), [0]);
        for (const b of names) {
            const receiver = pair(a, b);
            check(doc, select, [b, a], receiver, [0, 1]);
            check(doc, select, [a, b], receiver, [1, 0], true);
            check(doc, constant, [a, b], receiver, [0, 1, 2]);
            if (b !== "Text") check(doc, second, [b, a], receiver, [0, 1]);
            if (a !== "Text") check(doc, discard, [b, a], receiver, [0, 1]);
        }
    }
    check(doc, identity, ["Text"], hidden, [0], true);
    check(doc, identity, ["Int"], pair("Int", "Unit"), [0]);
    check(doc, wide, ["Text", "Int"], pair("Int", "Text"), [0, 0, 0, 2, 1, 1, 1, 1]);
    const same = pair("Text", "Text");
    const picked = check(doc, left, ["Text"], same, [0, 1]);
    assert.notDeepEqual(check(doc, left, ["Text"], same, [1, 0]), picked);
    check(doc, left, ["Text"], same, [0, 0]);
    const input = application("api.Pair[Int,Text]", "second", ["Text", "Int"], ["item.left", "item.right"], "Text");
    const answer = check(doc, select, ["Text", "Int"], pair("Int", "Text"), [0, 1]);
    const internal = check(doc, select, ["Text", "Int"], pair("Int", "Text"), [0, 1], true);
    publish(source([...functions].reverse(), true) + types, doc, moved);
    const renamed = input.replaceAll("item", "entry").replaceAll("api.", "tools.")
        .replace("demo.api", "other.tools").replace("useValue", "client");
    assert.equal(invoke("# renamed\n" + renamed, { dependency: "other.tools" }), "");
    assert.deepEqual(fs.readFileSync(out), answer);
    assert.deepEqual(check(doc, select, ["Text", "Int"], pair("Int", "Text"), [0, 1], true), internal);

    // A new slot affects the body even when its two closed parameter types
    // agree. A package-only edit leaves the public answer unchanged.
    for (const target of [left, local]) {
        const edited = functions.map(f => f !== target ? f : f === left ? right : { ...local, slot: 0 });
        const changed = combined(edited);
        publish(types + source(edited), changed);
        if (target === left) {
            const other = check(changed, right, ["Text"], same, [0, 1]);
            const instance = b => b.toString().match(/generic-call\|.*?\|instance=([a-f0-9]{64})/)[1];
            assert.equal(instance(picked), instance(other));
            assert.notDeepEqual(picked, other);
        } else {
            assert.deepEqual(check(changed, select, ["Text", "Int"], pair("Int", "Text"), [0, 1]), answer);
            assert.notDeepEqual(check(changed, select, ["Text", "Int"], pair("Int", "Text"), [0, 1], true), internal);
        }
    }
    console.log("PASS: " + positives + " source-free generic calls, field ordinals, return slots and selected digests");
    publish(types + source(functions), doc);
    const bytes = fs.readFileSync(kif);
    const bad = (text, diagnostic, options) => reject(text, diagnostic, options, answer);
    const unary = application("Int", "identity", "Int", "item", "Int");
    const two = (name, args = "Text,Int", values = "item.left,item.right", result = "Text") =>
        application("api.Pair[Int,Text]", name, args, values, result);
    const lookup = why => "KIF-call-lookup:" + why;
    bad(input, "KIF-unsupported-schema:unsupported KIF schema; rebuild from source\n" +
        "For KIF v3 record fields or generic calls, retry with --provider PACKAGE_ID MODULE_ID after OUTPUT_HIR.",
        { ids: [] });
    bad(input, lookup("schema"), { artifact: legacy });
    bad(input, lookup("provider (check package ID against the resolved dependency)"),
        { ids: ["--provider", external, doc.moduleId] });
    bad(unary, lookup("provider (check module ID against the resolved dependency)"),
        { ids: ["--provider", doc.packageId, external] });
    bad(input, lookup("provider (check package and module IDs against the resolved dependency)"),
        { ids: ["--provider", doc.moduleId, doc.packageId] });
    bad(input, "KIF-call-identity", { caller: "0".repeat(64) });
    bad(input, "KIF-call-identity:expected a nonzero provider package ID (64 lowercase hex digits)",
        { ids: ["--provider", "a", doc.moduleId] });
    bad(unary, "KIF-call-identity:expected a nonzero provider module ID (64 lowercase hex digits)",
        { ids: ["--provider", doc.packageId, "a"] });
    for (const length of [128, 256]) {
        bad(unary.replace("identity", "x".repeat(length)),
            "KIF-call-consumer:expected a function name of at most 127 bytes");
    }
    bad(unary.replace("identity", "x".repeat(257)), "E2S55");
    bad(unary.replace("identity", "unknown"), lookup("not-found (requested function unknown)"));
    bad(unary.replace("identity", "hidden"), lookup("not-found (requested function hidden)"),
        { caller: doc.packageId });
    bad(application("Int", "inside", "Int", "item,item", "Int"), lookup("visibility (requested function inside)"));
    bad(application("api.Hidden[Text]", "identity", "Text", "item.保存", "Text"), "KIF-record-lookup:visibility");
    bad(two("second", "Text,Int", "item.left,item.unknown"),
        "KIF-record-lookup:not-found (requested Pair.unknown with 2 type arguments)");
    bad(input.replace("Pair[Int,Text]", "Pair[Int]"), "KIF-record-lookup:argument (requested Pair.left with 1 type argument)");
    bad(application("api.Wrapper[Int]", "identity", "Int", "item.inner", "Int"),
        "KIF-call-argument:value argument 1 must be Int, Bool or Text");
    bad(application("api.Box[Unit]", "identity", "Bool", "item.value", "Bool"),
        "KIF-call-argument:value argument 1 must be Int, Bool or Text");
    bad(unary.replace("[Int]", "[Unit]"), "KIF-call-argument:type argument 1 must be Int, Bool or Text");
    bad(unary.replace("item: Int", "item: Unit"), "KIF-call-argument:value argument 1 must be Int, Bool or Text");
    bad(two("second", "Text,"), "KIF-call-consumer:remove the trailing comma after type argument 1");
    bad(input.replace("item.right)", "item.right,)"), "KIF-call-consumer:remove the trailing comma after argument 2");
    bad(two("second", "Text,Integer"), "KIF-call-consumer:type argument 2 must be Int, Bool or Text");
    bad(two("second", "Boolish,Int"), "KIF-call-consumer:type argument 1 must be Int, Bool or Text");
    bad(two("second", "Text,Int", "item.left,1"), "KIF-call-consumer:expected a direct field of item at argument 2");
    bad(unary.replace("(item)", "(42)"), "KIF-call-consumer:expected parameter item at argument 1");
    bad(two("second", "Text"), "KIF-call-argument:function 'second' expects 2 type and 2 value arguments, received 1 and 2");
    bad(two("second", "Text,Int", "item.right"),
        "KIF-call-argument:function 'second' expects 2 type and 2 value arguments, received 2 and 1");
    bad(two("second", "Int,Text"), "KIF-call-argument:function 'second', argument 1 (index 0) is Int but the parameter expects Text");
    bad(two("second", "Text,Int", "item.left,item.left"),
        "KIF-call-argument:function 'second', argument 2 (index 1) is Int but the parameter expects Text");
    bad(two("pick"), "KIF-call-argument:function 'pick', argument 2 (index 1) cannot pass borrowed Text to take");
    bad(two("discard", "Int,Text", "item.right,item.left", "Int"),
        "KIF-call-argument:function 'discard', argument 1 (index 0) cannot pass borrowed Text to take");
    bad(application("Text", "pick", "Text,Text", "item,item", "Text"),
        "KIF-call-argument:function 'pick', argument 2 (index 1) cannot pass borrowed Text to take");
    bad(input.replace("-> Text", "-> Int"), "KIF-call-type:function 'second' returns Text but the declared return type is Int");
    bad(unary.replace("-> Int", "-> Text"), "KIF-call-type:function 'identity' returns Int but the declared return type is Text");
    bad(input, "KIF-v3-import", { dependency: "another.api" });
    for (const program of [
        input.replace("module demo.consumer\n", ""), input.replace("import demo.api", "import demo.api as api"),
        input.replace("import", "import other.tools\nimport"), input.replace("import", "pub import"),
        input.replaceAll("item", "api"), unary.replace("fn useValue", "fn api"),
    ]) bad(program, "KIF-v3-import");
    for (const program of [
        input.replace("fn useValue", "pub fn useValue"), input.replace("read item", "take item"),
        input.replace("api.second", "other.second"), input.replace("api.second", "second"),
        unary.replace("api.identity[Int](item)", "item"), unary.replace("identity", "e\u0301"),
    ]) bad(program, "KIF-v3-consumer");
    for (const program of [
        input.replace("[Text,Int]", ""), input + "fn extra() {}\n", unary + "!",
        unary.replace("[Int]", ""),
        two("second", ""), two("second", "Text,Int,Bool"),
        two("second", "T,Int"), two("second", "api.Box[Int],Int"),
        two("second", "Text,Int", "item.left,other.right"), two("second", "Text,Int", "item.left,item"),
        two("second", "Text,Int", Array(9).fill("item.left").join(",")),
        input.replace("item.left", "item.left.more"), input.replace("item.left", "label: item.left"),
        input.replace("item.left", "api.identity[Int](item.left)"),
        input.replace("item.right)", "item.right) + 1"),
        unary.replace("(item)", "()"), unary.replace("(item)", "(item.value)"),
    ]) bad(program, "KIF-call-consumer");
    // The unused view and unused templates are checked even for calls on
    // primitive parameters. Recompute digests to reach semantic validation.
    function invalid(data, reason) {
        assert.notDeepEqual(data, bytes);
        fs.writeFileSync(kif, data);
        for (const program of [unary, input]) bad(program, lookup(reason));
        assert.deepEqual(fs.readFileSync(kif), data);
    }
    invalid(bytes.subarray(0, -1), "malformed");
    const broken = Buffer.from(bytes);
    broken[broken.length - 1] ^= 1;
    invalid(broken, "digest");
    invalid(wire(doc, { count: 65537 }), "limit");
    const hiddenBinder = decodeDocument(bytes);
    hiddenBinder.internalRecords.find(r => r.kind === kind.TypeBinder && r.owner === profile(logical).hidden).ordinal++;
    invalid(wire(hiddenBinder), "reference");
    const noBody = decodeDocument(bytes);
    noBody.publicRecords = noBody.publicRecords.filter(r =>
        r.kind !== kind.GenericBodyTemplate || r.declaration !== functionId(logical, "second"));
    invalid(wire(noBody), "reference");
    // typedCore is a slice of the input. Keep the valid retry bytes intact.
    const shifted = decodeDocument(Buffer.from(bytes));
    const decl = shifted.publicRecords.find(r => r.id === functionId(logical, "second"));
    const template = shifted.publicRecords.find(r => r.kind === kind.GenericBodyTemplate && r.declaration === decl.id);
    template.typedCore[3] = 0;
    template.typedCore[4] = decl.modes[0];
    seal(decl, template);
    invalid(wire(shifted), "reference");
    fs.writeFileSync(kif, bytes);
    const alias = kif + ".alias";
    fs.linkSync(kif, alias);
    for (const target of [kif, alias, consumer, kif + ".missing/answer"]) {
        assert.match(invoke(input, { target, code: 1 }), /^error\[E2S68\]:/);
        assert.deepEqual(fs.readFileSync(kif), bytes);
        assert.deepEqual(fs.readFileSync(out), answer);
    }
    assert.equal(fs.statSync(alias).ino, fs.statSync(kif).ino);
    assert.equal(invoke(input), "");
    assert.deepEqual(fs.readFileSync(out), answer);
}
