# When two programs look the same

What would make us change our minds about a program? A useful first question
is which difference our experiment could possibly reveal.

Run [observations.kofun](../../examples/observations.kofun) with
`bin/kofun run examples/observations.kofun`. Its three lines are `7`, `3`,
and `1`. The example gate also checks them against a saved result.

Two points start at −2 and +2 and approach each other at one unit per tick.
In one model they continue through each other. In the other, equal masses
collide elastically and exchange their velocities. Both are idealized, exact
one-dimensional models. The observation at the collision retains two points,
including when both positions are zero.

| Tick | Positions without identity, both models | A passes through | A bounces | A held still in a third run |
| --- | --- | --- | --- | --- |
| 0 | −2, 2 | −2 | −2 | −2 |
| 1 | −1, 1 | −1 | −1 | −2 |
| 2 | 0, 0 | 0 | 0 | −2 |
| 3 | −1, 1 | 1 | −1 | −2 |
| 4 | −2, 2 | 2 | −2 | −2 |
| 5 | −3, 3 | 3 | −3 | −2 |
| 6 | −4, 4 | 4 | −4 | −2 |

* All **seven** samples agree when the only observation is the unordered
  pair of positions. In this model exchanging velocities just permutes the
  two trajectories. Extending that observation alone cannot settle the question.
* Tracking A in the same histories distinguishes the models at **tick 3**.
  The label lives in the observer. It has no effect on the motion.
* Holding A still changes the initial conditions. A difference appears at
  **tick 1** even with the same pass-through rule. Reporting that earlier
  difference as evidence of a collision would be a mistake.

The example enumerates seven ticks. The reasoning about permutations needs
the independent assumptions above. A finite run alone would not justify it.

## How this changes a design decision

A one-off request can be spoken, demonstrated, drawn or expressed by editing
the desired output. Repeating the action requires some way to distinguish
what may vary from what must survive the variation. Even a system that
directly transforms a graph needs a rule for which transformations preserve
meaning. That rule is the part worth specifying. A new surface language
earns its cost only if it improves on an existing tool for the actual job.

For example, two photo organizers produce the same album. One deletes the
originals. Compare the resulting album alone and the program that loses
data passes. Give each candidate a snapshot, keep the original inaccessible
for writing, and observe requested effects as well as the resulting album.
A preview cannot undo a sent message. Test irreversible effects with a
substitute and distinguish its observations from a live delivery.
This is an experiment design, not a Kofun filesystem guarantee.

The same problem appears in our own tools.

| Observation | Agreement can hide | Useful next experiment |
| --- | --- | --- |
| A program prints 42 | A sibling is still running when the parent returns | Let the sibling edit a place, omit its explicit join, then read the place after scope exit |
| Two tasks fail | Completion order chooses a different primary error | Join the later task first, observe the primary and related messages, and check the sibling still ran |
| Two signatures match | A Boolean body returns an integer, or two valid bodies compute different values | Mutate just the body, check the rejected span, then compare checked data for true and false |
| A clone succeeds | The original was silently moved or a failed allocation leaked | Refuse each allocation, use the source again, and count live allocations |
| An argument reads correctly | A nearby list literal accidentally enabled indexing | Remove the literal, repeat with an empty argument, then exceed the literal capacity |

The runnable checks live in [the concurrency corpus](../../tests/conformance/concurrency/runtime/programs.mjs),
[the law gate](../../spec/law-declaration-hir-v1/check-bodies.mjs),
[the allocation seam](../../tests/conformance/decimal-fixed/crossings/clone_seam.c)
and [the text I/O gate](../../tests/conformance/core-text-io/run.sh).

## Questions for the next experiment

Keep competing implementations runnable against the same input. Record what
agreed, where observations first diverged and whether the measurement itself
changed the input or scheduling. A trace that exposes private data or changes
the race under investigation has a cost. Start with a small public example,
measure again without tracing, and retain only the information needed for a
replay. A schedule cannot in general be reconstructed from stdout.

Compare this approach against a normal test and an existing tool on the same
change. Count missed differences, false alarms, elapsed time to a reproducible
case, runtime, memory and the size of the evidence retained. Include a
change whose expected behavior is deliberately ambiguous. If the observations
cannot distinguish the alternatives, say so. If an ordinary test explains
the issue just as well, keep the ordinary test.

For a concrete precedent, [Gulwani's work on spreadsheet examples](https://www.microsoft.com/en-us/research/publication/automating-string-processing-spreadsheets-using-input-output-examples/)
identifies inputs on which possible transformations disagree. Here we also
vary what is observed while holding the input fixed. No inference engine or
new syntax is required to run the example.
