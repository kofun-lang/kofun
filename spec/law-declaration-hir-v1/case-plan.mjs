// The standard-v1 case budget in docs/LAW_SYSTEM.md applies to the whole check.
const caseLimit = 100_000;

function refuse(code, message) {
    throw Object.assign(new Error(message), {code});
}

// Accept sizes separately so the exact limit is testable even when a single
// product of the supported carriers cannot have that cardinality.
export function countCases(products) {
    let total = 0;
    const counts = [];
    for (const sizes of products) {
        let count = 1; // An equation without parameters has one substitution.
        for (const size of sizes) {
            if (!Number.isSafeInteger(size) || size < 1)
                refuse('invalid-domain', 'Expected a complete nonempty domain');
            if (size > Math.floor((caseLimit - total) / count))
                refuse('case-budget', 'More than 100000 planned cases');
            count *= size;
        }
        if (total + count > caseLimit)
            refuse('case-budget', 'More than 100000 planned cases');
        counts.push(count);
        total += count;
    }
    return {counts, total};
}

// The rightmost coordinate varies fastest, for both tables and binders.
function tuple(axes, ordinal) {
    const values = new Array(axes.length);
    for (let i = axes.length - 1; i >= 0; --i) {
        const axis = axes[i];
        values[i] = axis.at(ordinal % axis.size);
        ordinal = Math.floor(ordinal / axis.size);
    }
    return values;
}

function carrier(domain, earlier) {
    const {type, origin} = domain;
    if (origin === 'all' && (type === 'Bool' || type === 'Bool?')) {
        const values = type === 'Bool' ? [false, true] : [null, false, true];
        return {type, size: values.length, at: i => values[i]};
    }

    // v1 requires both references to point backwards. This also rejects
    // cycles, including a domain referring to itself.
    const input = earlier.get(domain.input);
    const output = earlier.get(domain.output);
    if (origin !== 'all_functions' || !input || !output || input.table || output.table ||
        type !== `(${input.type})->${output.type}`)
        refuse('invalid-domain', 'Expected all or a total function between complete carriers');

    // A table contains at most three outputs, so its space has at most 3^3
    // members. Decode a single table on demand, without constructing the set.
    const axes = Array(input.size).fill(output);
    return {type, table: true, size: output.size ** input.size, at: i => tuple(axes, i)};
}

function identity(declaration) {
    const offset = declaration?.span?.[0];
    if (!Number.isSafeInteger(offset) || offset < 0)
        refuse('invalid-declaration', 'Missing declaration offset');
    return offset;
}

// Consume the typed declaration HIR, without evaluating operations or
// consulting requested_assurance. Planning never creates law evidence.
export function planCases(hir, {signal} = {}) {
    const check = hir?.check;
    const equations = hir?.family?.equations;
    if (hir?.schema !== 'kofun.law-declaration-hir/v1' || check?.budget !== 'standard' ||
        !Array.isArray(check.domains) || !Array.isArray(equations) || !equations.length)
        refuse('invalid-declaration', 'Expected a standard v1 law check');

    const checkpoint = () => {
        if (signal?.aborted) refuse('cancelled', 'Case planning cancelled');
    };
    checkpoint();
    const domains = new Map();
    for (const domain of check.domains) {
        const id = identity(domain);
        if (domains.has(id)) refuse('invalid-domain', 'Duplicate domain declaration');
        domains.set(id, carrier(domain, domains));
    }
    const rows = equations.map(equation => {
        checkpoint();
        const id = identity(equation);
        if (!Array.isArray(equation.parameters))
            refuse('invalid-declaration', 'Missing equation parameters');
        const parameters = equation.parameters.map(parameter => {
            const axis = domains.get(parameter?.domain);
            if (!axis || axis.type !== parameter.type)
                refuse('invalid-domain', 'Missing or mistyped parameter domain');
            return {id: identity(parameter), axis};
        });
        return {id, parameters, axes: parameters.map(p => p.axis)};
    });
    const {counts, total} = countCases(rows.map(row => row.axes.map(axis => axis.size)));

    return {
        domains: Array.from(domains, ([id, axis]) => ({id, size: axis.size})),
        equations: rows.map((row, i) => ({id: row.id, count: counts[i]})),
        total,
        *cases() {
            for (const [i, row] of rows.entries()) {
                for (let index = 0; index < counts[i]; ++index) {
                    checkpoint();
                    const values = tuple(row.axes, index);
                    yield {
                        equation: row.id,
                        bindings: row.parameters.map((p, j) => ({parameter: p.id, value: values[j]})),
                    };
                }
            }
        },
    };
}
