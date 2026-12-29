// The typed frontend predates modes. It checks the same call graph after
// erasing only the parameter prefixes. Require a concrete ordinary program
// to have the same behavior and check the production binding modes in IR.
export function modeCases({ corpus, variant, oracle }) {
    function success(name, source, ordinary, expected, modes) {
        for (const [suffix, code] of [["", source], ["-ordinary", ordinary]]) {
            const id = "mode-" + name + suffix;
            const erased = code.replace(/\b(?:read|take) (?=\w+:)/g, "");
            const ir = oracle(variant(id, erased));
            corpus.push({ name: id, source: code, expected, ir, modes });
        }
    }
    const pick = `fn pick[A, B](read first: A, take second: B) -> B {
    return pass[B](second)
}
fn pass[T](take value: T) -> T {
    return value
}
fn mark(x: Int) -> Int { print(x); return x }
fn label(x: Int, word: Text) -> Text { print(x); return word }
fn main() {
    let result: Text = pick[Int, Text](mark(1), label(2, "done"))
    print(result)
}
`;
    const plainPick = pick.replace(/\[(?:A, B|B|T|Int, Text)\]/g, "")
        .replace(/\bA\b/g, "Int").replace(/\b[BT]\b/g, "Text").replaceAll("; ", "\n");
    success("order", pick, plainPick, "1\n2\ndone\n",
        ["first:Int:read", "second:Text:take", "value:Text:take"]);

    // A template can itself contain several effectful arguments. Its two
    // instances reverse the concrete slot types and share both reporters.
    const ordered = `fn relay[A, B](x: A, y: B) -> B {
    return pick[A, B](report[A](1, x), report[B](2, y))
}
fn report[T](index: Int, read value: T) -> T { print(index); return value }
fn pick[A, B](read first: A, take second: B) -> B { return second }
fn main() {
    print(relay[Bool, Text](false, "done"))
    print(relay[Text, Bool]("first", true))
}
`;
    const name = "mode-template-order";
    const erased = ordered.replace(/\b(?:read|take) (?=\w+:)/g, "");
    corpus.push({ name, source: ordered, ir: oracle(variant(name, erased)),
        expected: "1\n2\ndone\n1\n2\ntrue\n",
        modes: ["value:Bool:read", "value:Text:read", "first:Bool:read", "first:Text:read",
            "second:Bool:take", "second:Text:take"] });

    const borrow = `fn outer[T](read arg: T) -> T {
    let local: T = peek[T](arg)
    return local
}
fn peek[T](read x: T) -> T { return x }
fn main() {
    let word: Text = "kept"
    let echo: Text = outer[Text](word)
    print(echo)
    print(word)
}
`;
    success("borrow", borrow, borrow.replace(/\[(?:T|Text)\]/g, "").replace(/\bT\b/g, "Text"),
        "kept\nkept\n", ["arg:Text:read", "x:Text:read"]);

    const identity = `fn identity[T](read value: T) -> T {
    return value
}
fn main() {
    let n: Int = 42
    print(identity[Int](n))
    print(n)
}
`;
    success("identity", identity, identity.replace(/\[(?:T|Int)\]/g, "").replace(/\bT\b/g, "Int"),
        "42\n42\n", ["value:Int:read"]);

    const pass = "fn pass[T](take v: T) -> T { return v }\n";
    // The same template carries a copyable scalar or a non-Copy Text.
    // Decide the transfer after resolving its enclosing type parameter.
    const twice = pass + `fn use[U](item: U) -> U {
    let result: U = pass[U](item)
    print(item)
    return result
}
`;
    const scalar = twice + "fn main() { print(use[Int](9)) }\n";
    success("copy", scalar, scalar.replace(/\[(?:T|U|Int)\]/g, "").replace(/\b[TU]\b/g, "Int"),
        "9\n9\n", ["v:Int:take"]);
    const ordinary = s => s.replace(/\[(?:T|U|Text)\]/g, "").replace(/\b[TU]\b/g, "Text");
    function reject(name, source, issue) {
        for (const [suffix, text] of [["", source], ["-ordinary", ordinary(source)]]) {
            const sites = [...text.matchAll(/\bitem\b/g)].map(m => m.index + ".." + (m.index + 4));
            corpus.push({ name: "mode-" + name + suffix, source: text, diagnostic: issue(...sites) + "\n" });
        }
    }
    reject("substituted", twice + 'fn main() { print(use[Text]("once")) }\n', (_, first, second) =>
        "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes " + second +
        "; moved by `take` at bytes " + first);
    const moved = pass + `fn main() {
    let item: Text = "once"
    let used: Text = pass[Text](item)
    print(used)
`;
    reject("reuse", moved + "    print(item)\n}\n", (_, first, second) =>
        "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes " + second +
        "; moved by `take` at bytes " + first);
    reject("twice", moved + "    print(pass[Text](item))\n}\n", (_, first, second) =>
        "error[E2S123]: `item` was already moved by `take` at bytes " + second +
        "; first moved by `take` at bytes " + first);
    const local = pass + `fn local[T](value: T) -> T {
    let item: T = value
    let result: T = pass[T](item)
    print(item)
    return result
}
fn main() { print(local[Text]("once")) }
`;
    reject("local", local, (_, first, second) =>
        "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes " + second +
        "; moved by `take` at bytes " + first);
    reject("borrow-to-take", pass + `fn bad[T](read item: T) -> T { return pass[T](item) }
fn main() { print(bad[Text]("borrow")) }
`, (_, use) => "error[E2S122]: cannot pass a borrowed Text binding to `take` at byte " + use.split("..")[0]);
    for (const [kind, label, use] of [
        ["label", "into ", "return pass(into: item)"],
        ["pipeline", "", "return item |> pass()"],
        ["group", "", "return pass(((item)))"],
        ["group-label", "into ", "return pass(into: (item))"],
        ["group-pipeline", "", "return ((item)) |> pass()"],
        ["statement", "", "take item\n    return item"],
    ]) {
        const source = `fn pass(take ${label}v: Text) -> Text { return v }
fn bad(read item: Text) -> Text {
    ${use}
}
fn main() { print(bad("abc")) }
`;
        const at = source.indexOf("item", source.indexOf(use));
        corpus.push({ name: "mode-borrow-" + kind, source,
            diagnostic: "error[E2S122]: cannot pass a borrowed Text binding to `take` at byte " + at + "\n" });
    }

    const tail = `fn pick(read first: Text, take second: Text) -> Text { return second }
fn main() {
    let head: Text = "head"
    let item: Text = "tail"
    print(head |> pick(item))
    print(item)
}
`;
    const [, first, second] = [...tail.matchAll(/\bitem\b/g)].map(m => m.index + ".." + (m.index + 4));
    corpus.push({ name: "mode-pipe-tail", source: tail,
        diagnostic: "error[E2S123]: `item` was moved by `take` and cannot be used again at bytes " + second +
            "; moved by `take` at bytes " + first + "\n" });
    const borrowed = `fn pick(read first: Text, take second: Text) -> Text { return second }
fn bad(read item: Text) -> Text {
    let head: Text = "head"
    return head |> pick(item)
}
fn main() { print(bad("abc")) }
`;
    corpus.push({ name: "mode-borrow-pipe-tail", source: borrowed,
        diagnostic: "error[E2S122]: cannot pass a borrowed Text binding to `take` at byte " +
            borrowed.lastIndexOf("item") + "\n" });

    // Leave room for both ranges in the semantic event, even when the
    // source name would overflow the 160-byte fallback text.
    const long = "example_" + "a".repeat(110);
    for (const [kind, twice] of [["local", false], ["twice", true]]) {
        for (const suffix of ["", "-ordinary"]) {
            const example = corpus.find(row => row.name === "mode-" + kind + suffix);
            const source = example.source.replace(/\bitem\b/g, long);
            const [, first, last] = [...source.matchAll(new RegExp(long, "g"))]
                .map(m => m.index + ".." + (m.index + long.length));
            const diagnostic = "error[E2S123]: " + (twice ? "second move" : "use after move") +
                " at bytes " + last + "; " + (twice ? "first " : "") + "moved by `take` at bytes " + first + "\n";
            corpus.push({ name: "mode-long-" + kind + suffix, source, diagnostic });
        }
    }
}
