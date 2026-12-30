import { example } from "./malformed.mjs";

// The RFC-0020 x18 declaration and a matching implementation. Give the
// test with an executable main to the dictionary gate as well.
const signature = "fn same(read left: T, read right: T) -> Int";
const trait = "trait Same[T] { ‹pure› " + signature + " }\n";
const method = body => "fn same(read left: Int, read right: Int) -> Int { " + body + " }";
const impl = body => "impl Same[Int] for Int { «" + method(body) + "» }\n";
const unit = (body, helpers = "") => trait + impl(body) + helpers;
const helper = (name, body = "print(x) return x") => "fn " + name + "(read x: Int) -> Int { " + body + " }\n";
const unmark = source => source.replace(/[‹›«»]/gu, "");

export function pureExecution() {
    return unmark(unit("return right")) +
        "fn equal[T: Same[T]](x: T, y: T) -> Int { return Same.same(x, y) }\n" +
        "fn main() -> Int { return equal[Int](7, 9) }\n";
}

export function purityCases() {
    const cases = [];
    const ok = (name, source) => cases.push({ name: "pure-" + name, source: unmark(source) });
    const fail = (name, source, via = "", method = "same") => {
        const sample = example("impure-" + name, "impure-method", source);
        const how = via ? "through `" + via + "`" : "directly";
        sample.expected = "error[E2S220]: method `" + method + "` of `impl Same[Int]` reaches `print` " +
            how + ", trait `Same` declares it `pure` (bytes " + sample.related.join("..") +
            ") at bytes " + sample.primary.join("..") + "\n";
        cases.push(sample);
    };
    const direct = unit("print(left) return right");
    const indirect = unit("return log(right)", helper("log"));
    const cycle = helper("a", "return b(x)") + helper("b", "return a(x)");
    ok("x18", trait);
    ok("matching", unit("return right"));
    ok("read-name", unit("return left").replaceAll("read left:", "read:").replace("return left", "return read"));
    ok("qualifier-name", unit("return left").replaceAll("read left:", "read pure:").replace("return left", "return pure"));
    ok("no-requirement", direct.replace("‹pure› ", ""));
    ok("no-requirement-helper", indirect.replace("‹pure› ", "") + "fn main() -> Int { return 0 }\n");
    ok("unrelated-helper", unit("return right", helper("log")));
    ok("helper", unit("return id(left)", helper("id", "return x")));
    ok("shadowed-print", unit("return print(right)", helper("print", "return x")));
    ok("io-spelling", unit("return id(log)", helper("id", "return x") + helper("log"))
        .replace("read left: Int", "read log: Int"));
    ok("comment", unit("# print(left)\n return right"));
    ok("literal", unit("return answer(\"print(1)\")", "fn answer(x: Text) -> Int { return 1 }\n"));
    ok("pure-cycle", unit("return a(left)", cycle + helper("unrelated")));
    ok("second-owner", unit("return right") +
        "trait Other[T] { " + signature + " }\nimpl Other[Int] for Int { " + method("print(left) return right") + " }\n");
    fail("direct", direct);
    fail("through", indirect, "log");
    fail("through-unit", unit("trace(left) return right",
        "fn trace(x: Int) -> Unit { print(x) }\n"), "trace");
    fail("utf8", "# 日本語の注釈\n" + unit("print(\"橋\") return left"));
    fail("impl-first", impl("print(false) return right") + trait);
    fail("helper-first", helper("log") + unit("return log(right)"), "log");
    fail("several-hops", unit("return wrap(right)", helper("wrap", "return log(x)") + helper("log")), "wrap");
    fail("cycle", unit("return a(left)", cycle.replace("return a(x)", "print(x) return a(x)")), "a");
    fail("first-hop", unit("z(left) return a(right)", helper("a") + helper("z")), "z");
    fail("direct-priority", unit("log(left) print(right) return left", helper("log")));
    fail("nested-call-order", unit("return outer(inner(left))", helper("inner") + helper("outer")), "outer");
    fail("reverse-slots", trait.replace("‹pure›", "fn other() -> Int ‹pure›") +
        impl("print(right) return left").replace("» }", "» fn other() -> Int { return 0 } }"));
    fail("first-method", trait.replace("‹pure›", "pure").replace("Int }", "Int ‹pure› fn other() -> Int }") +
        "impl Same[Int] for Int { «fn other() -> Int { print(1) return 1 }» " +
        method("print(left) return right") + " }\n", "", "other");

    const selected = "trait P[T] { fn get(v: T) -> Int }\n" +
        "impl P[Int] for Int { fn get(v: Int) -> Int { print(v) return v } }\n" +
        "impl P[Bool] for Bool { fn get(v: Bool) -> Int { return 1 } }\n" +
        "fn pick[T: P[T]](v: T) -> Int { return P.get(v) }\n";
    fail("selected", unit("return use(left)", helper("use", "return pick[Int](x)") + selected), "use");
    ok("other-selection", unit("return use(left)", helper("use", "return pick[Bool](true)") + selected));
    // Both slots are created at selection even though pick calls only
    // get. Order the implementation differently from the trait.
    const pair = "type Number = Int\n" +
        "trait P[T] { fn get(v: T) -> Int fn audit(v: T) -> Int }\n" +
        "impl P[Int] for Int { fn audit(v: Int) -> Int { print(v) return v } " +
        "fn get(v: Int) -> Int { return v } }\n" +
        "impl P[Bool] for Bool { fn get(v: Bool) -> Int { return 1 } " +
        "fn audit(v: Bool) -> Int { return 2 } }\n" +
        "fn pick[T: P[T]](v: T) -> Int { return P.get(v) }\n";
    const use = unit("return use(left)", helper("use", "return pick[Number](x)") + pair);
    fail("selected-second-slot", use, "use");
    ok("other-second-slot", use.replace("print(v) return v", "return v")
        .replace("return 2", "print(v) return 2"));

    const maybeUnit = "trait P[T] { fn id(x: T) -> T }\n" +
        "fn bad[U: P[U]](x: U) -> U { print(1) «}»";
    const alias = "type U = Unit\n";
    ok("unit-alias", alias + unmark(trait) + "fn trace() -> U { print(1) }\n");
    cases.push(
        example("pure-missing-return", "syntax", maybeUnit),
        example("pure-hidden-unit-alias", "syntax", alias + maybeUnit),
        example("pure-missing-fn", "syntax", unmark(trait).replace("pure fn same", "pure «same»")),
        example("pure-bad-type", "body-value", unmark(unit("return right")).replace("right: T", "right: «Missing»")),
        example("pure-signature-first", "signature", unmark(direct)
            .replace("right: T", "right: ‹T›").replace("right: Int", "right: «Text»")),
        example("pure-wrong-argument", "call-argument", unmark(indirect).replace("log(right)", "log(«true»)")),
        example("pure-print-arity", "call-arity", unmark(direct).replace("print(left)", "«print()»")),
        example("pure-unknown-call", "unknown-method-call", unmark(unit("return absent(left)"))
            .replace("absent", "«absent»"), { rfc: "E2S239" }),
    );
    return cases;
}
