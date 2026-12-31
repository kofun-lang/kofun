// #1287. Independent value-arm transfer and failed typed join cases.
export function cases() {
    return [
        {
            name: "explicit-result-call-value",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(take x) }, _ => { 0 }, } }\nfn drain(take word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            output: "3\n",
        },
        {
            name: "explicit-result-value-parent",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(((take ((x))))) }, _ => { 0 }, } }\nfn drain(take word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            output: "3\n",
        },
        {
            name: "explicit-result-value-both",
            source: "type Opt[T] = | That(value: T) | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(take x) }, That(y) => { drain(take y) }, } }\nfn drain(take word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            output: "3\n",
        },
        {
            name: "explicit-result-value-function",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(take(x)) }, _ => { 0 }, } }\nfn take(read y: Text) -> Text { return y + \"!\" }\nfn drain(take word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            output: "4\n",
        },
        {
            name: "explicit-result-value-read",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(take x) }, _ => { 0 }, } }\nfn drain(read word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 109\n" },
        },
        {
            name: "explicit-result-value-after",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Int { return match take v { Some(x) => { drain(take x) + len(x) }, _ => { 0 }, } }\nfn drain(take word: Text) -> Int { return len(word) }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            error: { code: "E2S123" },
        },
        {
            name: "explicit-result-call-ordinary",
            source: "fn drain(take word: Text) -> Int { return len(word) }\nfn item(take x: Text) -> Int { return drain(take x) }\nfn main() -> Int { print(item(\"abc\")) return 0 }\n",
            error: { code: "E2S12" },
        },
        {
            name: "explicit-result-join-double",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Int { let k = drain(match v { A => { take take x }, B => { take take x }, }) return k }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 153\n" },
        },
        {
            name: "explicit-result-result-twice",
            source: "type Opt[T] = | None | Some(value: T)\nfn item(take v: Opt[Text]) -> Text { return match take v { Some(x) => { take take x }, None => { \"\" }, } }\nfn main() -> Int { let v: Opt[Text] = Some(\"abc\") print(item(v)) return 0 }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 120\n" },
        },
        {
            name: "explicit-result-read-return",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Text { return match v { A => { take take x }, B => { \"ok\" }, } }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 147\n" },
        },
        {
            name: "explicit-result-read-if",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Text { return if true { match v { A => { take take x }, B => { \"ok\" }, } } else { \"\" } }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 157\n" },
        },
        {
            name: "explicit-result-joined-double",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Int { let k = pass(match v { A => { drain(take take x) }, B => { drain(take take x) }, }) return k }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\nfn pass(x: Int) -> Int { return x }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 142\n" },
        },
        {
            name: "explicit-result-joined-no-take",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Int { let k = pass(match v { A => { drain(1 2) }, B => { 42 }, }) return k }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\nfn pass(x: Int) -> Int { return x }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 142\n" },
        },
        {
            name: "explicit-result-joined-if",
            source: "type Tag = | A | B\nfn drain(take word: Text) -> Int { return len(word) }\nfn item(v: Tag, take x: Text) -> Int { let k = pass(if true { match v { A => { drain(take take x) }, B => { drain(take take x) }, } } else { 0 }) return k }\nfn main() -> Int { let v: Tag = A print(item(v, \"abc\")) return 0 }\nfn pass(x: Int) -> Int { return x }\n",
            error: { code: "E2S30", message: "error[E2S30]: value-position match arm must contain one final expression at byte 152\n" },
        },
    ];
}
