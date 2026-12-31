// #1287. Compare only the program's public behavior. A checked transfer
// may be grouped. An unrelated use of the same spelling keeps its error.
const opt = "type Opt[T] = | None | Some(value: T)";
const drain = "fn drain(take word: Text) -> Int { return len(word) }";
const run = 'fn main() -> Int { let v: Opt[Text] = Some("abc") print(item(v)) return 0 }';
const unit = (...lines) => [...lines, ""].join("\n");
const ok = (name, source, output = "3\n") => ({ name: "transfer-" + name, source, output });
function bad(name, source, code, reason) {
    return { name: "transfer-" + name, source, error: { code, message: "error[" + code + "]: " + reason + "\n" } };
}
function call(value = "take x", helper = drain) {
    return unit(opt, "fn item(take v: Opt[Text]) -> Int { match take v { Some(x) => { if true { return " +
        "drain(" + value + ") } return len(x) }, _ => { return 0 }, } return 0 }", helper, run);
}
function argument(value, tail = "return k") {
    return unit("type Tag = | A | B", drain,
        "fn item(v: Tag, take x: Text) -> Int { let k = drain(" + value + ") " + tail + " }",
        'fn main() -> Int { let v: Tag = A print(item(v, "abc")) return 0 }');
}
const joined = "match v { A => { take x }, B => { take x }, }";
const raw = "match v { A => { x }, B => { x }, }";
const result = value => unit(opt,
    'fn item(take v: Opt[Text]) -> Text { return match take v { Some(x) => { ' + value + ' }, None => { "" }, } }', run);

export function cases() {
    const ordinary = unit(drain, "fn item(take x: Text) -> Int { return drain(take x) }",
        'fn main() -> Int { print(item("abc")) return 0 }');
    const outside = call("x").replace("fn main()", "fn outside(take t: Text) -> Int { return drain(take t) }\nfn main()");
    const other = call("take y").replace("item(take v: Opt[Text])", "item(take v: Opt[Text], take y: Text)")
        .replace("item(v)", 'item(v, "other")');
    const nested = unit(opt, "fn item(take v: Opt[Opt[Text]]) -> Int { match take v { Some(x) => { " +
        "match take x { Some(y) => { return drain(take y) }, _ => { return 9 }, } return 5 }, _ => { return 0 }, } return 0 }",
        drain, 'fn main() -> Int { let q: Opt[Text] = Some("hello") let v: Opt[Opt[Text]] = Some(q) print(item(v)) return 0 }');
    return [
        ok("call", call()), ok("group", call("(take x)")), ok("operand", call("(take (x))")),
        ok("comment", call("take # tested\n x")),
        ok("label", call("word: ((take x))", "fn drain(take word w: Text) -> Int { return len(w) }")),
        ok("subject", nested, "5\n"),
        ok("function", call("take(x)", 'fn take(read y: Text) -> Text { return y + "!" }\n' + drain), "4\n"),
        ok("result", result("((take ((x))))"), "abc\n"),
        ok("siblings", argument(joined)),
        ok("derived", argument(raw + ' + "!"', "print(k) return len(x)"), "4\n3\n"),
        ok("derived-group", argument("(" + raw + ') + "!"', "print(k) return len(x)"), "4\n3\n"),
        ok("derived-value", argument("(" + raw + ' + "!")', "print(k) return len(x)"), "4\n3\n"),
        bad("guard", call().replace("Some(x) =>", "Some(x) if drain(take x) > 0 =>"), "E2S122",
            "a match guard can only borrow the pending payload at byte 106"),
        bad("borrow", call().replace("match take v", "match v"), "E2S122",
            "cannot transfer a borrowed match payload at byte 120"),
        bad("borrow-subject", call().replace("take v: Opt", "read v: Opt"), "E2S122",
            "cannot consume a borrowed match scrutinee at byte 80"),
        bad("read", call("take x", drain.replace("take word", "read word")), "E2S12",
            "invalid return expression at byte 119"),
        bad("wrong-type", call("take x", "fn drain(take word: Int) -> Int { return word }"), "E2S12",
            "invalid return expression at byte 119"),
        bad("other-binding", other, "E2S12", "invalid return expression at byte 133"),
        bad("outside", outside, "E2S12", "invalid return expression at byte 274"),
        bad("ordinary", ordinary, "E2S12", "invalid return expression at byte 92"),
        bad("reuse", argument(joined, "return len(x)"), "E2S123",
            "`x` was moved by `take` and cannot be used again at bytes 184..185; moved by `take` at bytes 143..149"),
    ];
}
