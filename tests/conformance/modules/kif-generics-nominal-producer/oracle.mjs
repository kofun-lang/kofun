import assert from "node:assert/strict";
import { declarationTypeId as adtId } from "../../../../spec/generic-adt-hir-v1/model.mjs";
import {
    constructedTypeId, declarationTypeId as recordId, framedHash, primitiveTypeId, typeParameterId,
} from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    AVAILABILITY, BINDER_KIND, RECORD_KINDS as kind, VISIBILITY,
    computeDigests, decodeDocument, encodeDocument, sortRecords,
} from "../../../../spec/kif-generics-v1/model.mjs";

const parameter = (owner, ordinal = 0) => ({ tag: "parameter", id: typeParameterId(owner, ordinal) });
const primitive = name => ({ tag: "primitive", id: primitiveTypeId(name) });
const nominal = (id, ...args) => ({ tag: "nominal", id, arguments: args });
const constructed = row => ({ tag: "constructed", id: row.id });
const field = (name, type) => ({ name, type, byValue: true });
const variant = (name, type) => ({ name, payload: type ? [{ type, byValue: true }] : [] });

function application(declaration, ...args) {
    return { kind: kind.ConstructedTypeRef, id: constructedTypeId(declaration, args), declaration, arguments: args };
}

function declaration(id, visibility, arity, shape) {
    const binders = Array.from({ length: arity }, (_, ordinal) => typeParameterId(id, ordinal));
    const bodyAvailability = visibility === VISIBILITY.public ? AVAILABILITY.sourceFree : AVAILABILITY.packageOnly;
    return [
        { kind: kind.GenericTypeDeclaration, id, visibility, binders, shape, bodyAvailability },
        ...binders.map((binder, ordinal) => ({
            kind: kind.TypeBinder, id: binder, owner: id, binderKind: BINDER_KIND.type, ordinal,
        })),
    ];
}

export function providerCases(logicalPath = "provider.kofun") {
    const pkg = "kofun.package-id/v1\nkind=anonymous-single-file\nlogical-source=" + logicalPath + "\n";
    const header = {
        edition: "kofun-2026",
        packageId: framedHash("kofun.id.package/v1", Buffer.from(pkg)),
        moduleId: framedHash("kofun.id.module/v1", Buffer.from(
            "kofun.module-id-input/v1\npackage-payload-begin\n" + pkg + "package-payload-end\nkind=synthetic-root\n",
        )),
    };
    const box = recordId(logicalPath, "Box");
    const choice = adtId(logicalPath, "Choice", "adt");
    const entry = recordId(logicalPath, "Entry");
    const history = adtId(logicalPath, "History", "adt");

    // The base provider has five distinct outer applications. Box[Int] is
    // shared across views. Box[U] and Box[Bool] occur only inside arguments.
    const shared = application(box, primitive("Int"));
    const first = application(box, parameter(choice));
    const nested = application(box, nominal(box, parameter(choice, 1)));
    const saved = application(choice, parameter(entry), nominal(box, primitive("Bool")));
    const seen = application(entry, parameter(history));

    function sample(name) {
        const value = name === "public-change" ? "stored" : "value";
        const changed = name === "payload-change";
        const count = changed ? application(box, primitive("Bool")) : shared;
        const cache = name === "internal-change" ? "backup" : "cache";
        const secret = name === "private-change" ? "Unit" : "Text";
        const lines = [
            `pub type Box[T] = { ${value}: T }`,
            `pub type Choice[T, U] = | Empty | First(item: Box[T]) | Nested(inner: Box[Box[U]]) | Count(n: Box[${changed ? "Bool" : "Int"}])`,
            `internal type Entry[T] = { saved: Choice[T, Box[Bool]], shared: Box[Int], ${cache}: Box[Int] }`,
            "internal type History[T] = | Start | Seen(entry: Entry[T]) | Again(other: Entry[T])",
            `private type Scratch[T] = { data: T, hidden: Box[${secret}] }`,
        ];
        const publicRecords = [
            ...declaration(box, VISIBILITY.public, 1, { tag: "record", fields: [field(value, parameter(box))] }),
            ...declaration(choice, VISIBILITY.public, 2, { tag: "adt", constructors: [
                variant("Empty"), variant("First", constructed(first)), variant("Nested", constructed(nested)),
                variant("Count", constructed(count)),
            ] }),
            first, nested, count,
        ];
        const internalRecords = [
            ...declaration(entry, VISIBILITY.internal, 1, { tag: "record", fields: [
                field("saved", constructed(saved)), field("shared", constructed(shared)), field(cache, constructed(shared)),
            ] }),
            ...declaration(history, VISIBILITY.internal, 1, { tag: "adt", constructors: [
                variant("Start"), variant("Seen", constructed(seen)), variant("Again", constructed(seen)),
            ] }),
            saved, seen, ...(changed ? [shared] : []),
        ];
        if (name === "trailing") {
            // Commas terminate the binder, both nested applications, and
            // the payload independently. The comment closes no list.
            lines[1] = lines[1].replace("Choice[T, U]", "Choice[T, U,]")
                .replace("Box[Box[U]])", "Box[Box[U, # 末尾 ]\n ],],)");
        }
        if (name === "reordered") {
            lines.reverse().unshift("# Discover the internal use of Box[Int] before its public use.");
            publicRecords.reverse();
            internalRecords.reverse();
        }
        const bytes = encodeDocument({ ...header, publicRecords, internalRecords });
        const decoded = decodeDocument(bytes);
        assert.deepEqual(decoded, {
            ...header,
            publicRecords: sortRecords(publicRecords),
            internalRecords: sortRecords(internalRecords),
        });
        assert.deepEqual(encodeDocument(decoded), bytes);
        return { name, source: lines.join("\n") + "\n", bytes };
    }

    const cases = ["base", "reordered", "public-change", "internal-change", "private-change", "payload-change", "trailing"]
        .map(sample);
    assert.equal(new Set(cases.map(item => item.source)).size, cases.length);
    const [base, reordered, external, internal, hidden, payload, trailing] = cases;
    assert.deepEqual(reordered.bytes, base.bytes);
    assert.deepEqual(hidden.bytes, base.bytes);
    assert.deepEqual(trailing.bytes, base.bytes);
    const digests = item => computeDigests(decodeDocument(item.bytes));
    const original = digests(base);
    const visible = digests(external);
    const local = digests(internal);
    assert.notDeepEqual(visible.publicDigest, original.publicDigest);
    assert.notDeepEqual(visible.internalDigest, original.internalDigest);
    assert.deepEqual(local.publicDigest, original.publicDigest);
    assert.notDeepEqual(local.internalDigest, original.internalDigest);
    assert.notDeepEqual(digests(payload).publicDigest, original.publicDigest);
    assert.notDeepEqual(digests(payload).internalDigest, original.internalDigest);
    return cases;
}
