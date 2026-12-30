import assert from "node:assert/strict";
import { providerCases } from "../kif-generics-nominal-producer/oracle.mjs";
import {
    constructedTypeId, declarationTypeId, primitiveTypeId, typeParameterId,
} from "../../../../spec/generic-adt-hir-v1/model.mjs";
import { encodeTypeRef } from "../../../../spec/generic-record-hir-v1/model.mjs";
import {
    AVAILABILITY, BINDER_KIND, computeDigests, decodeDocument, encodeDocument, RECORD_KINDS as kind, VISIBILITY,
} from "../../../../spec/kif-generics-v1/model.mjs";

export const external = "a".repeat(64);
export const primitive = name => ({ tag: "primitive", id: primitiveTypeId(name) });
export const nominal = (id, ...args) => ({ tag: "nominal", id, arguments: args });
export const parameter = (declaration, i = 0) => ({ tag: "parameter", id: typeParameterId(declaration, i) });
export const field = (name, type) => ({ name, type, byValue: true });
export const variant = (name, type) => ({ name, payload: type ? [{ type, byValue: true }] : [] });
export const constructed = application => ({ tag: "constructed", id: application.id });
export function application(declaration, ...args) {
    return { kind: kind.ConstructedTypeRef, declaration, arguments: args, id: constructedTypeId(declaration, args) };
}

export function declaration(id, arity, shape, visibility = VISIBILITY.public) {
    const binders = Array.from({ length: arity }, (_, i) => typeParameterId(id, i));
    const bodyAvailability = visibility === VISIBILITY.public ? AVAILABILITY.sourceFree : AVAILABILITY.packageOnly;
    return [
        { kind: kind.GenericTypeDeclaration, id, visibility, binders, shape, bodyAvailability },
        ...binders.map((binder, ordinal) => ({
            kind: kind.TypeBinder, id: binder, owner: id, ordinal, binderKind: BINDER_KIND.type,
        })),
    ];
}

export function profile(path) {
    const examples = providerCases(path);
    const { packageId, moduleId, edition } = decodeDocument(examples[0].bytes);
    const record = name => declarationTypeId(path, name, "record");
    const adt = name => declarationTypeId(path, name, "adt");
    const box = record("Box"), pick = adt("Pick"), hidden = record("Hidden");
    const full = application(box, parameter(pick));
    assert.notEqual(typeParameterId(box, 0), typeParameterId(pick, 0));
    const simple = {
        edition, packageId, moduleId,
        publicRecords: [
            ...declaration(box, 1, { tag: "record", fields: [field("value", parameter(box))] }),
            ...declaration(pick, 1, { tag: "adt", constructors: [
                variant("Empty"), variant("Full", constructed(full)), variant("Marker", primitive("Unit")),
            ] }),
            full,
        ],
        internalRecords: [
            ...declaration(hidden, 1, { tag: "record", fields: [field("保存", parameter(hidden))] }, VISIBILITY.internal),
        ],
    };
    const source = [
        "pub type Box[T] = { value: T }",
        "pub type Pick[T] = | Empty | Full(item: Box[T]) | Marker(item: Unit)",
        "internal type Hidden[T] = { 保存: T }",
        "private type Private[T] = { value: T }",
    ].join("\n") + "\n";
    return { examples, simple, source, bytes: encodeDocument(simple), record, adt, box, pick, hidden };
}

// Build an answer from independently stated concrete types. A zero-length
// payload and the primitive Unit have distinct encodings and identities.
export function request(profile, name, shape, member, args, ordinal, type, local = false) {
    const { moduleId, packageId } = profile.simple;
    const owner = profile[shape](name);
    const result = type?.tag === "nominal" ? constructedTypeId(type.id, type.arguments) : type?.id;
    const binders = args.map((_, i) => typeParameterId(owner, i)).join("");
    const hex = n => n.toString(16).padStart(2, "0");
    const bytes = Buffer.from((local ? "01" : "02") + owner + hex(args.length) + binders +
        constructedTypeId(owner, args) + hex(ordinal >> 8) + hex(ordinal & 255) +
        (result ?? "00".repeat(32)) + (type ? encodeTypeRef(type).toString("hex") : ""), "hex");
    return {
        argv: [packageId, moduleId, local ? packageId : external, shape, name, member,
            ...args.map(arg => encodeTypeRef(arg).toString("hex"))],
        bytes,
    };
}

export function queries(p, sample) {
    const int = primitive("Int"), bool = primitive("Bool"), text = primitive("Text");
    const box = arg => nominal(p.box, arg);
    const choice = (...args) => nominal(p.adt("Choice"), ...args);
    const record = (name, ...rest) => request(p, name, "record", ...rest);
    const adt = (name, ...rest) => request(p, name, "adt", ...rest);
    if (sample === "simple") return [
        record("Box", "value", [int], 0, int),
        adt("Pick", "Full", [bool], 1, box(bool)),
        adt("Pick", "Empty", [bool], 0),
        adt("Pick", "Marker", [int], 2, primitive("Unit")),
        adt("Pick", "Full", [box(text)], 1, box(box(text))),
        record("Hidden", "保存", [bool], 0, bool, true),
    ];
    const value = sample === "public-change" ? "stored" : "value";
    const cache = sample === "internal-change" ? "backup" : "cache";
    const count = box(sample === "payload-change" ? bool : int);
    return [
        record("Box", value, [int], 0, int),
        adt("Choice", "First", [int, bool], 1, box(int)),
        adt("Choice", "Nested", [int, bool], 2, box(box(bool))),
        adt("Choice", "Count", [text, text], 3, count),
        adt("Choice", "Empty", [bool, int], 0),
        adt("Choice", "Nested", [bool, int], 2, box(box(int))),
        record("Entry", "saved", [text], 0, choice(text, box(bool)), true),
        record("Entry", "shared", [bool], 1, box(int), true),
        record("Entry", cache, [text], 2, box(int), true),
        adt("History", "Seen", [int], 1, nominal(p.record("Entry"), int), true),
        adt("History", "Again", [text], 2, nominal(p.record("Entry"), text), true),
    ];
}

// A package-only edit may fill the provider's entire instantiation budget.
// It cannot change the answer to a request based on the same public view.
export function packageVariants(p) {
    const pair = p.record("Pair"), wrapper = p.record("Wrapper");
    const types = ["Int", "Bool", "Text", "Unit"];
    const [int, , text] = types.map(primitive);
    const saved = application(pair, parameter(wrapper), int);
    const publicRecords = [
        ...declaration(pair, 2, { tag: "record", fields: [
            field("left", parameter(pair)), field("right", parameter(pair, 1)),
        ] }),
        ...declaration(wrapper, 1, { tag: "record", fields: [field("saved", constructed(saved))] }),
        saved,
    ];
    const cases = [
        request(p, "Pair", "record", "left", [text, int], 0, text),
        request(p, "Wrapper", "record", "saved", [text], 0, nominal(pair, text, int)),
    ];
    return [7, 8].map(count => {
        const pairs = Array.from({ length: count }, (_, i) => [types[i >> 2], types[i % 4]]);
        const applications = pairs.map(args => application(pair, ...args.map(primitive)));
        const fields = applications.map((app, i) => field("f" + i, constructed(app)));
        const internalRecords = [
            ...declaration(p.hidden, 1, { tag: "record", fields }, VISIBILITY.internal), ...applications,
        ];
        const source = [
            "pub type Pair[A,B] = { left: A, right: B }",
            "pub type Wrapper[T] = { saved: Pair[T,Int] }",
            "internal type Hidden[A] = { " +
                pairs.map((args, i) => "f" + i + ": Pair[" + args.join(",") + "]").join(", ") + " }",
        ].join("\n") + "\n";
        const document = { ...p.simple, publicRecords, internalRecords };
        return { source, bytes: encodeDocument(document), cases, ...computeDigests(document) };
    });
}
