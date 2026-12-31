# Diagnostic codes

Why a compiler diagnostic was raised and what to change. `at byte N` in a
message is a UTF-8 byte offset into the source. This page covers the
`stage2-*` families of `tests/diagnostics/registry.tsv`.

Generated from `tests/diagnostics/explanations.tsv` by
`sh tests/diagnostics/check.sh --write-page`; edit that file, not this one.

## E2S01

A `Text` literal has no closing quote.

**Fix:** Add the closing `"` to the literal at the reported byte.

## E2S02

A top-level declaration, in this file or in an included one, starts with something other than `fn`, `type`, or `let`.

**Fix:** Start the declaration with `fn`, `type`, or `let`, and move statements into a function body.

## E2S03

A function cannot be delimited: its parameter list, its body braces, or a `for` body is malformed or unclosed.

**Fix:** Check the parentheses and braces of the function at the reported byte.

## E2S04

The source declares no function.

**Fix:** Declare at least `fn main()`.

## E2S10

A statement, expression, operator, builtin call, or type is one that the Stage 2 lowering does not support.

**Fix:** Rewrite the construct at the reported byte in a supported form. The message names the kind of construct.

## E2S11

A `let` statement is incomplete: the binding name, the type, or `=` is missing.

**Fix:** Write `let NAME = VALUE` or `let NAME: Type = VALUE`.

## E2S12

An expression cannot be read or typed: a `Text` literal is unterminated or contains `\0`, an operand or closing bracket is missing, or an operator, return, assignment, or branch mixes types.

**Fix:** Complete the expression at the reported byte and give both sides the same type. `\0` is not a `Text` escape.

## E2S13

A `print` statement is not written as `print(VALUE)`.

**Fix:** Put the value in parentheses.

## E2S14

A statement follows `return` in the same block.

**Fix:** Remove it, or move it before the `return`.

## E2S15

A type does not match what its position requires, or the position does not accept that type: a parameter, initializer, assignment, return value, argument, operand, or the signature of `main`. A program with no `fn main()` is also reported here.

**Fix:** Change the value or the declared type to the one the message names. `print` returns `Void`, so it cannot be used as a value.

## E2S154

A `par` scope is outside the scoped-parallelism profile: its syntax is malformed, scopes are nested, `spawn` is inside a loop, the enclosing function is not `fn main() -> Int`, or the body uses a construct the profile does not check.

**Fix:** Use one `par |scope| { ... }` in `fn main() -> Int`, spawn at fixed places, and `return` after the scope closes.

## E2S157

A list is used outside the supported forms: a constant index is out of range, a literal is malformed or too long (64 elements, or 128 records), or a list is passed, returned, or captured in an unsupported way.

**Fix:** Keep the index below the length and the literal within the limit, bind a literal with `let` before passing or returning it, and leave list parameters without an ownership mode.

## E2S16

A function name does not resolve to one function: it is unknown or declared twice, or a local binding that is not callable is called.

**Fix:** Declare the function once, correct the name, or rename the local binding that hides it.

## E2S17

A call passes the wrong number of arguments.

**Fix:** Match the parameter list of the function that the message names.

## E2S170

A `Bytes` value, or a record that holds one, would get a second owner that the C backend cannot track, for example through a parameter without an ownership mode or a second binding.

**Fix:** Declare the parameter `read` or `edit`, and keep one binding that owns the value.

## E2S175

A generic function reaches a path that cannot handle type parameters, or declares an `edit` parameter.

**Fix:** Remove `edit` from the generic function's parameter, or use a function without type parameters on that path.

## E2S177

A bounded `Bytes` operation receives a temporary instead of a named binding, or `stage2_bytes_append_range` receives the same value twice.

**Fix:** Bind the value with `let` first. To append a value to itself, use `stage2_bytes_append_self`.

## E2S178

A `Bytes` value that is only readable, such as a `read` parameter or a record field read, is used where an edit is required.

**Fix:** Declare the parameter `edit`, or edit through the binding that owns the value.

## E2S179

A `Bytes` builtin that returns nothing is used as a value.

**Fix:** Call it as a statement of its own, without binding or passing a result.

## E2S18

A brace of an `if`, `else`, or `while` block is missing.

**Fix:** Enclose the branch or loop body in `{` and `}`.

## E2S182

A comma-separated list has an empty member: parameters, arguments, enum payload members, or type arguments.

**Fix:** Remove the extra comma or write the missing member.

## E2S19

A function other than `main` that returns a value can reach its end without `return`.

**Fix:** Return a value on every path.

## E2S22

An immutable binding is assigned or edited.

**Fix:** Declare the binding with `let mut`.

## E2S23

The condition of an `if` or `while` is not a `Bool`.

**Fix:** Write a comparison or another `Bool` expression.

## E2S27

An `if` whose value is used, including a final `if` in a function, has no `else`.

**Fix:** Add an `else` branch that yields the same type.

## E2S28

A branch of an `if` used as a value does not end in one `Int` expression.

**Fix:** End each branch with one `Int` expression.

## E2S95

An annotated lambda parameter is written without parentheses.

**Fix:** Write `(value: Int) => ...`.

## E2S96

A lambda passed as an argument reads a binding of the enclosing function.

**Fix:** Make the lambda read only its own parameters, and hand the outer value to the function that calls it.

## E2S97

A callable type is written with the removed `Fn[...]` notation.

**Fix:** Write the arrow form, such as `Int -> Int`. The message gives the replacement.

## E2S98

A numeric literal is malformed: `.` or an exponent has no digits, or `_` is not between two digits.

**Fix:** Write digits after `.` and `e`, and on both sides of `_`.
