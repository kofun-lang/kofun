// Slots are value positions. Numeric types independently denote binder
// ordinals. None of these provider files contains a single call.
export const identity = { name: "identity", view: "public", arity: 1, parameters: [0], modes: [1], slot: 0 };
export const second = { name: "pick", view: "public", arity: 2, parameters: [1, 0], modes: [2, 3], slot: 1 };
export const left = { name: "choose", view: "public", arity: 1, parameters: [0, 0], modes: [1, 1], slot: 0 };
export const right = { ...left, slot: 1 };
export const local = { ...right, name: "inside", view: "internal" };
export const secret = { ...identity, name: "hidden", view: "private" };
export const mixed = {
    name: "返す", view: "public", arity: 2, slot: 7,
    parameters: [1, "Int", 1, "Bool", "Text", 0, 0, "Text"], modes: [1, 1, 3, 2, 3, 2, 3, 3],
};
export const constant = { ...second, name: "flag", parameters: [0, 1, "Bool"], modes: [1, 2, 3], slot: 2 };

export function source(declarations, rename = false) {
    const names = rename ? ["Outer", "Inner"] : ["A", "B"];
    const param = i => (rename ? "値" : "p") + i;
    const type = x => typeof x === "string" ? x : names[x];
    const mode = ["", "", "read ", "take "];
    return declarations.map(d => {
        const visibility = { public: "pub ", internal: "internal ", private: rename ? "" : "private " }[d.view];
        const binders = names.slice(0, d.arity).join(", ");
        const parameters = d.parameters.map((t, i) => mode[d.modes[i]] + param(i) + ": " + type(t)).join(", ");
        const body = rename ? "# 左右\n  return " + param(d.slot) + ";" : "return " + param(d.slot);
        return visibility + "fn " + d.name + "[" + binders + "](" + parameters + ") -> " +
            type(d.parameters[d.slot]) + " { " + body + " }\n";
    }).join("");
}

export const together = [identity, second, right, mixed, local, secret, constant];
export const examples = [
    [identity], [left], [right], [second], [mixed], [secret], [local], [constant],
    [identity, local], [identity, { ...local, slot: 0 }], together,
    [{ ...identity, name: "take", modes: [3] }, { ...identity, name: "read", modes: [2] }],
    [{ ...identity, name: "n".repeat(127) }],
];

export function many(n, width) {
    return Array.from({ length: n }, (_, i) => ({
        ...second, name: "d" + i,
        parameters: Array.from({ length: width }, (_, j) => j % 2),
        modes: Array(width).fill(1),
    }));
}

const direct = "pub fn identity[T](x: T) -> T { return x }\n";
const invalid = [
    direct + "internal fn fn[T](x:T) -> T { return x }",
    direct + "internal fn return[T](x:T) -> T { return x }",
    direct + "internal fn par[T](x:T) -> T { return x }",
    "", "# empty", direct + direct, direct + "private fn identity[X](s:X) -> X {return s}",
    "fn f[T](x: T) -> T { return 1 }", "pub fn f[T](x: T) -> T { return y }",
    "pub fn f[T](x: T) -> T { return (x) }", "pub fn f[T](x: T) -> T { return x;; }",
    "pub fn f[T](x: T) -> T { return x; return x }", "pub fn f[T](x: T) -> T { let y: T = x; return y }",
    direct + "pub fn f[T](x:T) -> T { return identity[T](x) }",
    "pub fn f[A,B](x:A, y:B) -> B { return x }", "pub fn f[T](edit x:T) -> T { return x }",
    "pub fn f[T](x:T) -> Int { return 1 }", "pub fn f[T](x:T) { return x }",
    "pub fn f(x:Int) -> Int { return x }", "pub fn f[T,T](x:T) -> T { return x }",
    "pub fn f[T,U](x:T) -> T { return x }", "pub fn f[T](x:T,x:Int) -> T { return x }",
    "pub fn f[T: Eq](x:T) -> T { return x }", "pub fn f[T](x:Box[T]) -> T { return x }",
    "pub fn f[A,B,C](x:A,y:B,z:C) -> C { return z }", "pub fn f[T](x:T) -> T { return x",
    direct + "internal fn hidden[T](x:T) -> T { return 0 }",
    "private fn hidden[T](x:T) -> T {return unknown}\n" + direct,
    direct + "pub type Box[T] = { value: T }", "pub type Box[T] = { value: T }\n" + direct,
    direct + "fn main() -> Int { return 0 }", direct + "!", "module test\n" + direct,
    source([{ ...identity, name: "n".repeat(128) }]), source(many(1, 9)),
    source(many(129, 2)), source([...many(64, 8), identity]),
    direct + "#" + "x".repeat(65536 - direct.length),
];

export const refusals = invalid;
export const exact = [
    { declarations: [identity], input: direct },
    { declarations: [identity], input: direct + "#" + "x".repeat(65535 - direct.length) },
    { declarations: many(128, 4) },
];
