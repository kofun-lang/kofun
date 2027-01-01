// #1287. Independent observations for the handoff from checked matches to C.
// Run each program separately. A marker identifies the offending byte even
// if the declaration or the source prefix later changes.
const tag = "type Tag = | A | B";
const opt = "type Opt[T] = | None | Some(value: T)";
const consume = "fn consume(x: Int) -> Int { return x + 20 }";
const drain = "fn drain(take word: Text) -> Int { return len(word) }";
const number = "match v { A => { 3 }, B => { 6 }, }";
const payload = 'match take v { Some(x) => { x }, None => { "" }, }';

function unit(...lines) {
    return lines.join("\n") + "\n";
}

function success(name, source, output) {
    return { name, source, output };
}

function reject(name, marked, code, message) {
    const error = { code };
    if (message !== undefined) {
        const [before, after, extra] = marked.split("§");
        if (!after || extra !== undefined) throw new Error("missing or duplicate marker in " + name);
        error.message = "error[" + code + "]: " + message.replace("@", Buffer.byteLength(before)) + "\n";
    }
    return { name, source: marked.replaceAll("§", ""), error };
}

function divisionFailure(name, source) {
    return { name, source, runtime: {
        status: 1, stdout: "", stderr: "error[R010]: operator `//` failed: division by zero\n",
    } };
}

function tagged(body, helpers = consume) {
    return unit(tag, helpers, "fn item(v: Tag) -> Int { " + body + " }",
        "fn main() -> Int { let a: Tag = A print(item(a)) return 0 }");
}

function argumentsAndResults() {
    const call = "consume(" + number + ")";
    const asText = "fn consume(x: Int) -> Text { return to_text(x) }";
    const fallible = "fn consume(x: Int) -> Int { return 10 // (x - 3) }";
    const tracing = unit("fn consume(x: Int) -> Int { print(x) return x + 20 }",
        "fn extra() -> Int { print(4) return 4 }").trimEnd();
    return [
        success("join-call", tagged("return " + call), "23\n"),
        success("join-call-add", tagged("return consume(" + number + " + 4)"), "27\n"),
        success("join-grouped-add", tagged("return consume((" + number + ") + 4)"), "27\n"),
        success("join-call-effect", tagged("return consume(" + number + " + extra())", tracing), "4\n7\n27\n"),
        divisionFailure("join-call-divide", tagged("return consume(" + number + " // 0)")),
        divisionFailure("join-main-failure", unit(tag, fallible,
            "fn main() -> Int { let v: Tag = A return " + call + " }")),
        divisionFailure("join-let-failure", tagged("let k = " + call + " print(99) return k", fallible)),
        success("join-builtin-len", tagged('return len(match v { A => { "ok" }, B => { "yes" }, })'), "2\n"),
        reject("join-call-extra", tagged("return §consume(" + number + ", 99)"), "E2S17",
            "Core function `consume` expects 1 arguments, got 2 at byte @"),
        reject("join-call-label", tagged("return consume(§wrong: " + number + ")"), "E2S162",
            "unknown call label `wrong` at byte @"),
        success("join-call-update", tagged("let mut k = 7 k = " + call + " return k"), "23\n"),
        reject("join-call-immutable", tagged("let k = 7 §k = " + call + " return k"), "E2S22",
            "cannot assign to immutable binding `k` at byte @; declare it with `let mut`"),
        success("join-call-typed-int", tagged("let k: Int = " + call + " return k"), "23\n"),
        success("join-call-typed-text", tagged("let k: Text = " + call + " return len(k)", asText), "1\n"),
        reject("join-call-wrong-slot", tagged("let k: Int = §" + call + " return k", asText), "E2S15",
            "initializer type mismatch at byte @"),
    ];
}

function guards() {
    const helper = "fn good(x: Int) -> Int { return x }";
    function guarded(condition, wrapped) {
        const expr = "match v { A if " + condition + " => { 3 }, _ => { 4 }, }";
        return wrapped ? tagged("return consume(" + expr + ")", consume + "\n" + helper)
            : tagged("return " + expr, helper);
    }
    const programs = [
        success("join-guard-true", guarded("good(1) > 0", true), "23\n"),
        success("join-guard-false", guarded("good(1) < 0", true), "24\n"),
        divisionFailure("join-guard-failure", guarded("8 // 0 == 0", true)),
    ];
    // Moving the same guarded expression into an argument preserves its
    // diagnostic. An arbitrary Int must never become a C truth value.
    for (const [name, expression] of [
        ["call", "good(1)"], ["literal", "7"], ["negative", "-1"], ["sum", "good(1) + false == 3"],
    ]) {
        for (const wrapped of [false, true]) {
            programs.push(reject((wrapped ? "join-guard-" : "flat-guard-") + name,
                guarded("§" + expression, wrapped), "E2S29",
                "match guard must be Bool or an Int comparison at byte @"));
        }
    }
    return programs;
}

function externalOwner() {
    // Both continuing alternatives refer to the same external owner.
    // Only the chosen use transfers it. The other alternative can also
    // terminate, so no single pair of transfer spans is required here.
    function item(body, options = {}) {
        const value = options.value ?? "x";
        const match = "match v { A => { " + value + " }, B => { " + (options.other ?? value) + " }, }";
        return unit(tag, options.borrow ? "fn look(read word: Text) -> Int { return len(word) }" : drain,
            "fn item(v: Tag, take x: Text) -> Int { " + body.replace("$", match) + " }",
            'fn main() -> Int { let v: Tag = A print(item(v, "abc")) return 0 }');
    }
    return [
        success("join-owner-once", item("let k = drain($) return k"), "3\n"),
        success("join-owner-read", item("let k = look($) return len(x)", { borrow: true }), "3\n"),
        success("join-owner-derived", item("let k = drain($) return len(x)", { value: 'x + "!"' }), "3\n"),
        reject("join-owner-reused", item("let k = drain($) return len(x)"), "E2S123"),
        reject("join-owner-retaken", item("let k = drain($) return drain(x)"), "E2S123"),
        reject("join-owner-grouped", item("let k = drain(($)) return len(x)"), "E2S123"),
        reject("join-owner-early", item("let k = drain($) return len(x)", { other: "return 9" }), "E2S123"),
        reject("join-owner-before", item("let k = drain(x) return drain($)"), "E2S123"),
    ];
}

function owned(body, type = "Int") {
    return unit(opt, drain, "fn item(take v: Opt[Text]) -> " + type + " { " + body + " }",
        'fn main() -> Int { let v: Opt[Text] = Some("abc") print(item(v)) return 0 }');
}

function payloadResults() {
    const programs = [
        success("join-payload-return", owned("return " + payload, "Text"), "abc\n"),
        success("join-payload-take", owned("return " + payload.replace("{ x }", "{ take x }"), "Text"), "abc\n"),
        success("join-payload-grouped-take", owned("return " + payload.replace("{ x }", "{ (take x) }"), "Text"), "abc\n"),
        success("join-payload-take-arg", owned("return drain(" + payload.replace("{ x }", "{ take x }") + ")"), "3\n"),
    ];
    // The guard is checked before the arm body. An invalid body has its
    // own diagnostic once the comparison is corrected.
    function arm(guard, expression) {
        return owned("return match take v { Some(x) if " + guard + " => { " + expression +
            ' }, _ => { "fallback" }, }', "Text");
    }
    for (const [name, expression] of [["valid", "x"], ["invalid", "x + 1"]]) {
        programs.push(reject("join-guard-before-" + name, arm('0 §== "abc"', expression), "E2S15",
            "operator `==` is not defined on Int and Text at byte @"));
    }
    programs.push(reject("join-arm-type", arm("0 == 0", "x §+ 1"), "E2S155",
        "operator `+` requires Text + Text or matching numeric operands at byte @"));
    for (const annotation of ["", ": Text"]) {
        const prefix = annotation ? "join-typed-" : "join-inferred-";
        const binding = "let result" + annotation + " = " + payload + " ";
        programs.push(
            success(prefix + "print", owned(binding + "print(result) return 0"), "abc\n0\n"),
            success(prefix + "length", owned(binding + "return len(result)"), "3\n"),
            success(prefix + "return", owned(binding + "return result", "Text"), "abc\n"),
            success(prefix + "take", owned(binding + "return drain(result)"), "3\n"),
            reject(prefix + "reused", owned(binding + "let q = drain(result) return len(result)"), "E2S123"),
            reject(prefix + "retaken", owned(binding + "let q = drain(result) return drain(result)"), "E2S123"),
        );
    }
    return programs;
}

export function cases() {
    return [...argumentsAndResults(), ...guards(), ...externalOwner(), ...payloadResults()];
}
