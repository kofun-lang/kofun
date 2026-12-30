import assert from "node:assert/strict";

// Independent half-open UTF-8 spans. «...» marks the offending source and
// ‹...› marks an earlier declaration or the requirement being checked.
// RFC-0005 assigns the three closed-scope diagnostics.
export function example(name, kind, marked, extra = {}) {
    const result = { name, kind, ...extra };
    let source = "", pos = 0;
    for (const token of marked.matchAll(/«([^»]*)»|‹([^›]*)›/gu)) {
        source += marked.slice(pos, token.index);
        const key = token[1] === undefined ? "related" : "primary";
        assert.equal(result[key], undefined, name);
        const start = Buffer.byteLength(source);
        source += token[1] ?? token[2];
        result[key] = [start, Buffer.byteLength(source)];
        pos = token.index + token[0].length;
    }
    assert.ok(result.primary, name);
    result.source = source + marked.slice(pos);
    if (!result.source.endsWith("\n")) result.source += "\n";
    assert.doesNotMatch(result.source, /[«»‹›]/u, name);
    return result;
}

const method = "fn ok(x: T) -> Bool";
const trait = "trait P[T] { " + method + " }\n";
const bounded = "fn test[T: P[T]](x: T) -> Bool { return P.ok(x) }\n";
const impl = (type, self = type) => "impl P[" + type + "] for " + self +
    " { fn ok(x: " + type + ") -> Bool { return true } }";
const decl = (type, self = type) => impl(type, self) + "\n";
const probe = value => "fn probe() -> Bool { return " + value + " }";

export function malformed() {
    const cases = [];
    const add = (...args) => cases.push(example(...args));
    add("duplicate-member", "duplicate-member",
        "trait P[T] { ‹fn ok(x: T) -> Bool› «fn ok(y: T) -> Bool» }", { rfc: "E370" });
    add("duplicate-member-utf8", "duplicate-member",
        "trait P[T] { ‹fn 比較(x: T) -> Bool› «fn 比較(x: T) -> Bool» }", { rfc: "E370" });
    // The 159-byte event fallback ends inside the final UTF-8 character.
    const longName = "比較".repeat(20) + "法";
    add("duplicate-member-fallback", "duplicate-member",
        `trait P[T] { ‹fn ${longName}(x: T) -> Bool› «fn ${longName}(x: T) -> Bool» }`,
        { rfc: "E370" });
    add("extends", "inherited-member", trait + "trait Q[T] «extends P[T]» { fn q(x: T) -> Bool }",
        { rfc: "E371" });
    add("supertrait-bound", "inherited-member", trait + "trait Q[T«: P[T]»] { fn q(x: T) -> Bool }",
        { rfc: "E371" });
    add("default", "default-body", "trait P[T] { " + method + " «{ return true }» }",
        { rfc: "E372" });
    add("empty", "trait-size", "«trait P[T] {}»");
    add("three-members", "trait-size",
        "trait P[T] { fn a(x: T) -> Bool fn b(x: T) -> Bool «fn c(x: T) -> Bool» }");
    add("two-parameters", "trait-parameters", "trait P[T, «U»] { " + method + " }");
    add("duplicate-trait", "duplicate-trait", "trait ‹P›[T] { " + method +
        " }\ntrait «P»[T] { " + method + " }");
    add("unknown-trait", "unknown-trait", "impl «Q»[Int] for Int { fn ok(x: Int) -> Bool { return true } }");
    add("trait-arity", "trait-arity", trait + impl("Int").replace("[Int]", "[Int, «Bool»]"));
    add("orphan", "orphan", "foreign " + trait + "foreign type F\n«" + impl("F") + "»",
        { requested: "P[F] for F" });
    add("orphan-alias", "orphan", "foreign " + trait + "foreign type F\ntype A = F\n«" + impl("A") + "»",
        { requested: "P[F] for F" });
    add("orphan-builtin", "orphan", "foreign " + trait + "«" + impl("Int") + "»",
        { requested: "P[Int] for Int" });
    add("overlap", "overlap", trait + "‹" + impl("Int") + "›\n«" + impl("Int") + "»",
        { requested: "P[Int] for Int" });
    add("overlap-alias", "overlap", trait + "type A = Int\n‹" + impl("Int") + "›\n«" + impl("A") + "»",
        { requested: "P[Int] for Int" });
    add("blanket", "unsupported-impl", trait + "impl«[T]» P[T] for T { fn ok(x: T) -> Bool { return true } }");
    // DD-032 bars these forms, but does not specify the token spellings.
    add("negative", "unsupported-impl", trait + impl("Int").replace("impl ", "impl «!»"), { spelling: "probe" });
    add("specialization", "unsupported-impl", trait + "«specialize» " + impl("Int"), { spelling: "probe" });
    add("fallback", "unsupported-impl", trait + "«fallback» " + impl("Int"), { spelling: "probe" });
    add("missing", "missing-member", "trait P[T] { " + method + " ‹fn next(x: T) -> Bool› }\n«" +
        impl("Int") + "»");
    add("extra", "extra-member", trait + impl("Int").slice(0, -1) + "«fn next(x: Int) -> Bool { return true }» }");
    add("duplicate-impl-member", "duplicate-impl-member", trait +
        "impl P[Int] for Int { fn ‹ok›(x: Int) -> Bool { return true } fn «ok»(x: Int) -> Bool { return false } }");
    add("wrong-member", "wrong-member", trait.replace("ok", "‹ok›") + impl("Int").replace("ok", "«other»"));
    const pair = "trait P[T] { fn first(x: T) -> T fn second(x: T) -> Bool }\n";
    const second = "fn second(n: Int) -> Bool { return true }";
    const first = "fn first(n: Int) -> Int { return n }";
    add("wrong-last", "wrong-member", pair.replace("first", "‹first›") +
        "impl P[Int] for Int { " + second + " " + first.replace("first", "«other»") + " }");
    add("wrong-first", "wrong-member", pair.replace("second", "‹second›") +
        "impl P[Int] for Int { " + second.replace("second", "«other»") + " " + first + " }");
    add("wrong-arity", "signature", trait.replace("(x: T)", "‹(x: T)›") + impl("Int").replace("(x: Int)", "«()»"));
    add("wrong-parameter", "signature", trait.replace("x: T", "x: ‹T›") + impl("Int").replace("x: Int", "x: «Bool»"));
    add("wrong-result", "signature", trait.replace("Bool", "‹Bool›") + impl("Int").replace("-> Bool", "-> «Int»").replace("true", "1"));
    add("second-bound", "second-bound", trait + bounded.replace("P[T]]", "P[T], U«: P[U]»]"));
    add("recursive-bound", "recursive-bound", trait + bounded.replace("T: P[T]", "T«: P[Int]»"));
    add("bare-trait", "syntax", "trait P «{»}");
    add("impl-without-types", "syntax", "impl P «{»}");
    add("bare-impl", "syntax", impl("Int").replace("P[Int] for", "P «for»"));
    add("bound-shadowed-by-parameter", "unknown-trait", trait +
        "fn f[P: «P»[P]](x: P) -> Bool { return P.ok(x) }");
    add("unknown-bound", "unknown-trait", trait + bounded.replace("T: P[T]", "T: «Q»[T]"));
    add("unbounded-call", "missing-bound", trait + "fn test[T](x: T) -> Bool { return «P».ok(x) }");
    add("unknown-method", "unknown-method", trait + bounded.replace("P.ok", "P.«missing»"));
    add("method-call-arity", "call-arity", trait + bounded.replace("P.ok(x)", "«P.ok()»"));
    add("method-call-type", "call-argument", trait + bounded.replace("P.ok(x)", "P.ok(«true»)"));
    add("call-type-argument", "explicit-type", trait + bounded + probe("«test»(1)"));
    add("call-arity", "call-arity", trait + decl("Int") + bounded + probe("«test[Int]()»"));
    add("overflow-call", "body-value", trait + decl("Int") + bounded +
        probe("test[Int](«9223372036854775808»)"));
    add("overflow-method", "body-value", "trait P[T] { fn id(x: T) -> T }\n" +
        "impl P[Int] for Int { fn id(x: Int) -> Int { return «9223372036854775808» } }");
    add("call-type", "call-argument", trait + decl("Int") + bounded + probe("test[Int](«true»)"));
    const requirement = bounded.replace("P[T]", "‹P[T]›");
    add("unsatisfied", "unsatisfied", trait + requirement + probe("«test[Text](\"x\")»"),
        { requested: "P[Text] for Text", candidates: [] });
    for (const [name, order] of [["candidates", ["Int", "Bool"]], ["reordered", ["Bool", "Int"]]]) {
        add(name, "unsatisfied", trait + order.map(t => decl(t)).join("") + requirement +
            probe("«test[Text](\"x\")»"), { requested: "P[Text] for Text",
                candidates: ["P[Bool] for Bool", "P[Int] for Int"] });
    }
    // These two differ on just one part of the coherence key.
    add("arguments-disagree", "unsatisfied", trait + decl("Bool", "Int") + requirement + probe("«test[Int](1)»"),
        { requested: "P[Int] for Int", candidates: ["P[Bool] for Int"] });
    add("self-disagrees", "unsatisfied", trait + decl("Int", "Bool") + requirement + probe("«test[Int](1)»"),
        { requested: "P[Int] for Int", candidates: ["P[Int] for Bool"] });
    add("bad-escape", "escape", trait + 'fn f() -> Text { return "x«\\q»" }');
    add("nul-escape", "escape", trait + decl("Text") + bounded + probe('test[Text]("«\\0»")'));
    add("trait-primitive", "reserved", "trait P[«Int»] { fn ok(x: Int) -> Bool }");
    add("bound-primitive", "reserved", trait +
        "fn f[«Int»: P[Int]](x: Int) -> Bool { return P.ok(x) }");
    add("reserved-type", "reserved", trait + "type «RootAuthority»");
    add("empty-parameter", "empty-parameter", "trait P[T] { fn ok(x: T,«,») -> Bool }");
    add("empty-first-parameter", "empty-parameter", "trait P[T] { fn ok(«,») -> Bool }");
    add("empty-argument", "empty-argument", trait + bounded.replace("P.ok(x)", "P.ok(x,«,»)"));
    add("empty-first-argument", "empty-argument", trait + bounded.replace("P.ok(x)", "P.ok(«,»)"));
    add("cycle", "cyclic-alias", trait + "type A = «B»\ntype B = A");
    add("return-type", "return-type", trait + impl("Int").replace("true", "«1»"));
    add("unknown-body-value", "body-value", trait + impl("Int").replace("true", "«absent»"));
    return cases;
}

// A narrower syntax rule can reject a source before an aggregate count.
// Mark the first failing construct even in these oversized inputs.
export function malformedLimits() {
    const cases = [];
    const add = (name, limit, marked, kind = "limit") =>
        cases.push(example(name, kind, marked, { limit }));
    const list = (size, f, separator = "") => Array.from({ length: size }, (_, i) => f(i)).join(separator);
    const types = list(64, i => "type A" + i + "\n");
    const many = n => "A".repeat(n);
    const simple = i => "trait P" + i + "[T] { " + method + " }\n";
    const ordered = "trait P[T] { fn ok(x: T) -> Bool fn next(x: T) -> Bool }\n";
    const pair = t => impl(t).slice(0, -1) + "fn next(x: " + t + ") -> Bool { return false } }\n";
    add("trait-65", 64, list(64, simple) + "«trait» P64[T] { " + method + " }");
    add("type-65", 64, trait + types + "«type» A64");
    add("impl-129", 128, trait + trait.replace("P[T]", "Q[T]") + types +
        list(64, i => decl("A" + i) + decl("A" + i).replace("P[", "Q[")) +
        impl("Int").replace("impl", "«impl»"));
    add("function-129", 128, trait + list(128, i => "fn f" + i + "() -> Int { return 0 }\n") +
        "«fn» f128() -> Int { return 0 }");
    add("impl-method-129", 128, ordered + types + list(64, i => pair("A" + i)) +
        pair("Int").replace("fn ok", "«fn» ok").trim());
    add("parameter-513", 512, "trait P[T] { fn ok(" +
        list(512, i => "x" + i + ": T, ") + "«x512: T») -> Bool }");
    add("trait-method-129", 128, "trait P[T] { " +
        list(129, i => (i === 2 ? "«fn m2(x: T) -> Bool»" : "fn m" + i + "(x: T) -> Bool") + " ") +
        "}", "trait-size");
    add("type-parameter-257", 256, "trait P[" +
        list(257, i => i === 1 ? "«T1»" : "T" + i, ", ") + "] { fn ok(x: T0) -> Bool }", "trait-parameters");
    add("impl-type-argument-5", 4, trait + impl("Int").replace("[Int]", "[Int, «Int», Int, Int, Int]"),
        "trait-arity");
    add("bound-type-argument-5", 4, trait + bounded.replace("P[T]", "P[T«,» T, T, T, T]"), "syntax");
    add("call-type-argument-5", 4, trait + bounded + probe("test[Int«,» Int, Int, Int, Int](1)"), "syntax");
    add("call-argument-5", 4, trait + decl("Int") + bounded + probe("test[Int](1, 2, 3, 4, «5»)"));
    // Production permits one return expression. The second return fails first.
    add("call-513", 512, trait + decl("Int") + bounded + "fn probe() -> Bool {\n" +
        "return test[Int](1)\n«return» test[Int](1)\n" + "return test[Int](1)\n".repeat(511) + "}", "syntax");
    add("method-call-513", 512, trait + "fn test[T: P[T]](x: T) -> Bool {\n" +
        "return P.ok(x)\n«return» P.ok(x)\n" + "return P.ok(x)\n".repeat(511) + "}", "syntax");
    // The scanner enforces its token budget before syntax analysis.
    add("token-8193", 8192, trait + "fn probe() -> Bool {\n" +
        "return true\n".repeat(4084) + "return «true»\n}");
    add("terminal-comma-token-8193", 8192, trait.replace("x: T)", "x: T,)") +
        "fn probe() -> Bool {\n" + "return true\n".repeat(4084) + "«return» true\n}");
    add("nested-calls-17", 16, trait + decl("Bool") + bounded +
        probe("test[Bool](".repeat(16) + "«test»[Bool](true)" + ")".repeat(16)));
    add("identifier-128", 127, "trait «" + many(128) + "»[T] { " + method + " }");
    add("source-1048577", 1048576, trait.padEnd(1048576, " ") + "«\n»");
    return cases;
}
