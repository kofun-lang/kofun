import fs from "node:fs";
import { positiveCases } from "../traits-production-hir/oracle.mjs";
import { malformed } from "../traits-production-hir/malformed.mjs";
import { pureExecution } from "../traits-production-hir/purity.mjs";

const fixture = name => fs.readFileSync(new URL(name + ".kofun", import.meta.url), "utf8");
const example = name => positiveCases().find(sample => sample.name === name).source;
const main = value => "\nfn main() -> Int { return " + value + " }\n";
const identity = "trait P[T] { fn id(x: T) -> T }\n" +
    "impl P[Int] for Int { fn id(x: Int) -> Int { return x } }\n" +
    "fn pick[T: P[T]](x: T) -> T { return P.id(x) }\n";
const ordered = example("ordered_calls");
const test = (fn, args, result) => ({ fn, args, result });

// Each level is a separate typed call, not nested expression syntax.
function chain(length, reverse) {
    const levels = Array.from({ length }, (_, i) =>
        "fn at" + i + "[T: P[T]](x: Int) -> Int { return " +
        (i + 1 === length ? "x" : "at" + (i + 1) + "[Int](x)") + " }");
    return identity + (reverse ? levels.reverse() : levels).join("\n") + main("at0[Int](21)");
}

// Keep the maximum expression depth at 16 and vary the number of calls.
// Nominal declarations suffice to test the instance limit before emission.
// They have no executable layout and still stop at E2S244 at the limit.
function callSites(count) {
    let source = identity;
    let ordinal = 0;
    while (count > 0) {
        const n = Math.min(count, 16);
        const name = ordinal === 0 ? "main" : "use" + ordinal;
        source += "fn " + name + "() -> Int { return " + "pick[Int](".repeat(n) +
            "13" + ")".repeat(n) + " }\n";
        count -= n;
        ordinal++;
    }
    return source;
}

function instances(count) {
    let source = "trait P[T] { fn code() -> Int }\n" +
        "fn pick[T: P[T]]() -> Int { return P.code() }\n";
    for (let i = 0; i < count; i++) {
        source += "type X" + i + "\nimpl P[X" + i + "] for X" + i +
            " { fn code() -> Int { return " + i + " } }\n" +
            "fn use" + i + "() -> Int { return pick[X" + i + "]() }\n";
    }
    return source + main(0);
}

export function positives() {
    const calls = [test("use_same_int", "7, 9", "true"), test("use_earlier_int", "7, 9", "true")];
    const both = [...calls, test("use_same_bool", "true, false", "true"),
        test("use_earlier_bool", "true, false", "true")];
    const selection = ordered.replace("return true", "return false");
    const choice = selection.replace("return true", "return false");
    const swap = selection.replace(/(    fn before\([^\n]*: Int\)[^]*?\n    })\n(    fn equal\([^\n]*: Int\)[^]*?\n    })/,
        "$2\n$1");
    const distinct = [calls[0], { ...calls[1], result: "false" }];
    return [
        { name: "choose", source: fixture("choose"), exit: 37 },
        { name: "pure-read", source: pureExecution(), exit: 9 },
        { name: "ordered_slots", source: fixture("ordered_slots"), exit: 23 },
        { name: "equal", source: example("equal_int") + main(0), exit: 0,
            calls: [test("use_int", "7, 9", "true")], oracle: "equal_int" },
        { name: "ordered", source: ordered + main(0), exit: 0, calls, oracle: "ordered_int" },
        { name: "selected", source: selection + main(17), exit: 17, calls: distinct },
        { name: "member-order", source: swap + main(17), exit: 17, calls: distinct },
        { name: "other-value", source: choice + main(17), exit: 17,
            calls: distinct.map(call => ({ ...call, result: "false" })) },
        { name: "multi", source: example("ordered_multi") + main(0), exit: 0, calls: both },
        { name: "reordered", source: example("ordered_reordered") + main(0), exit: 0, calls: both },
        { name: "alias", source: "type Number = Int\n" + identity +
            main("pick[Number](pick[Int](0_0_8))"), exit: 8 },
        { name: "zero", source: "trait P[T] { fn code() -> Int }\n" +
            "impl P[Int] for Int { fn code() -> Int { return 42 } }\n" +
            "fn number[T: P[T]]() -> Int { return P.code() }\n" + main("number[Int]()"), exit: 42 },
        { name: "unused", source: identity +
            "fn unused[T: P[T]](x: T) -> Int { return pick[Int](3) }\n" + main(0), exit: 0 },
        { name: "ignored-bound", source: identity +
            "fn constant[T: P[T]](x: T) -> Int { return 9 }\n" + main("constant[Int](0)"), exit: 9 },
        { name: "max-int", source: identity + main(0) +
            "fn maximum() -> Int { return pick[Int](9_223_372_036_854_775_807) }\n",
            exit: 0, calls: [test("maximum", "", "INT64_MAX")] },
        { name: "text", source: identity +
            "impl P[Text] for Text { fn id(x: Text) -> Text { return x } }\n" +
            "fn echo(x: Text) -> Text { return pick[Text](x) }\n" +
            "fn label() -> Text { return pick[Text](\"|??/ 橋\\n\") }\n" + main(0), exit: 0,
            calls: [test("echo", "borrowed", "borrowed"),
                test("label", "", '"|\\077\\077/ 橋\\n"')] },
        { name: "max-calls", source: callSites(512), exit: 13 },
        { name: "at-depth", source: chain(8, false), exit: 21 },
        { name: "reverse-depth", source: chain(8, true), exit: 21 },
    ];
}

export function refusals() {
    const bad = (name, code) => {
        const { source, primary } = malformed().find(item => item.name === name);
        return { name, code, source: source + main(0), primary };
    };
    return [
        bad("overlap", "E2S240"), bad("orphan", "E2S241"),
        bad("missing", "E2S246"), bad("wrong-parameter", "E2S246"),
        bad("wrong-result", "E2S246"), bad("call-arity", "E2S238"),
        bad("three-members", "E2S242"), bad("arguments-disagree", "E2S247"),
        { name: "unsatisfied", source: fixture("unsatisfied"), code: "E2S247", primary: [346, 362] },
        { name: "recursive", source: fixture("recursive"), code: "E2S83", primary: [230, 242] },
        { name: "mutual", source: identity +
            "fn a[T: P[T]](x: Int) -> Int { return b[Int](x) }\n" +
            "fn b[T: P[T]](x: Int) -> Int { return a[Int](x) }\n" + main(0), code: "E2S83" },
        { name: "one-over", source: callSites(513), code: "E2S84" },
        { name: "eight-instances", source: instances(8), code: "E2S244" },
        { name: "nine-instances", source: instances(9), code: "E2S84" },
        { name: "too-deep", source: chain(9, false), code: "E2S84" },
        { name: "too-deep-reverse", source: chain(9, true), code: "E2S84" },
        { name: "unsupported-type", source: identity + "type Opaque\n" +
            "fn unknown(x: Opaque) -> Opaque { return x }\n" + main(0), code: "E2S244" },
        { name: "library", source: ordered, code: "E2S244" },
        { name: "wrong-entry", source: identity + "fn main(x: Int) -> Int { return x }\n", code: "E2S244" },
    ];
}
