/* This translation unit includes C11 emitted for a real root-aware main.
 * The test copy adds counters and fault sites only. All ownership decisions,
 * including the release on failure, are made by the generated product. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(test) do { if (!(test)) { \
    fprintf(stderr, "root probe line %d: %s\n", __LINE__, #test); exit(80); \
} } while (0)

static unsigned issues, moves, entries, borrows, releases, retirements;
static uint64_t last_generation;
static enum { NORMAL, DUPLICATE, OMIT_RELEASE, REPEAT_RELEASE } fault;
static void entered(const void *slot, uint64_t generation);

#define main kofun_program
#include "product.c"
#undef main

static void entered(const void *slot, uint64_t generation) {
    CHECK(++entries == 1);
    CHECK(issues == 1 && moves == 1 && releases == 0 && retirements == 0);
    CHECK(kofun_root.phase == ROOT_ENTERED);
    CHECK(kofun_root.owner == slot && slot != &kofun_root.issuer);
    CHECK(!kofun_root.issuer.identity.generation);
    CHECK(generation > last_generation && generation == kofun_root.invocation.generation);
    last_generation = generation;
}

static void run(int count, int expected) {
    char *args[] = {"program", "one", "two", NULL};
    args[count + 1] = NULL;
    issues = moves = entries = borrows = releases = retirements = 0;
    CHECK(kofun_program(count + 1, args) == expected);
    CHECK(kofun_root.phase == ROOT_IDLE && !kofun_root.owner);
    CHECK(!kofun_root.issuer.identity.generation);
    CHECK(issues == 1 && retirements == 1);
    if (fault == DUPLICATE) {
        CHECK(!moves && !entries && !borrows && !releases);
    } else {
        CHECK(moves == 1 && entries == 1 && borrows > 0);
        CHECK(releases == (fault == REPEAT_RELEASE ? 2u : 1u));
    }
}

static void refused(KofunRootAuthority *slot, KofunRootIdentity invocation) {
    CHECK(!kofun_root_edit_borrow(slot, invocation));
    CHECK(!kofun_root_release(slot, invocation));
    CHECK(!kofun_root_edit_borrow(slot, invocation));
}

static void boundaries(void) {
    KofunRootAuthority slot = {0}, copy = {0}, other = {0};
    KofunRootIdentity stale = {0};
    CHECK(!kofun_root_issue());
    CHECK(!kofun_root_finish());
    CHECK(kofun_root_begin());
    CHECK(!kofun_root_begin());
    CHECK(!kofun_root_transfer(&slot, kofun_root.invocation));
    CHECK(kofun_root_issue());
    CHECK(!kofun_root_issue());
    CHECK(!kofun_root_transfer(&slot, kofun_root.invocation));
    CHECK(!kofun_root_finish());

    /* Deliberately reuse exactly one destination across invocations. */
    for (unsigned i = 0; i < 64; ++i) {
        CHECK(kofun_root_begin());
        KofunRootIdentity id = kofun_root.invocation;
        CHECK(id.generation > last_generation);
        last_generation = id.generation;
        CHECK(kofun_root_issue());
        CHECK(!kofun_root_edit_borrow(&kofun_root.issuer, id));
        CHECK(!kofun_root_transfer(NULL, id));
        CHECK(!kofun_root_transfer(&kofun_root.issuer, id));
        CHECK(!kofun_root_transfer(&slot, stale));
        if (i) CHECK(!kofun_root_transfer(&copy, id));
        kofun_root.issuer.identity = stale;
        CHECK(!kofun_root_transfer(&slot, stale));
        CHECK(!kofun_root_transfer(&slot, id));
        kofun_root.issuer.identity = id;
        CHECK(kofun_root_transfer(&slot, id));
        CHECK(kofun_root.owner == &slot && !kofun_root.issuer.identity.generation);
        CHECK(!kofun_root_transfer(&other, id));
        refused(&kofun_root.issuer, id);
        refused(NULL, id);
        refused(&slot, stale);
        /* Restore a previous generation in the actual owner slot. */
        slot.identity = stale;
        refused(&slot, stale);
        refused(&slot, id);
        slot.identity = id;
        refused(&copy, stale);
        CHECK(!other.identity.generation);

        unsigned char bytes[sizeof(slot)];
        memcpy(bytes, &slot, sizeof(slot));
        memcpy(&copy, bytes, sizeof(copy));
        refused(&copy, id);
        other.identity.generation = id.generation;
        refused(&other, id);
        other.identity.generation = (uint64_t)(uintptr_t)&slot;
        refused(&other, id);
        other.identity.generation = 0;
        CHECK(kofun_root_edit_borrow(&slot, id));
        CHECK(kofun_root_release(&slot, id));
        CHECK(!slot.identity.generation);
        refused(&slot, id);
        CHECK(!kofun_root_transfer(&other, id));
        CHECK(kofun_root_finish());
        refused(&slot, id);
        stale = id;
    }
    /* A late attempt cannot resurrect the invocation after its drop. */
    CHECK(kofun_root_begin() && kofun_root_issue());
    CHECK(kofun_root_transfer(&slot, kofun_root.invocation));
    CHECK(kofun_root_release(&slot, kofun_root.invocation));
    CHECK(!kofun_root_issue());
    CHECK(!kofun_root_finish());
    CHECK(!kofun_root.owner);
    kofun_root.invocation.generation = UINT64_MAX;
    CHECK(!kofun_root_begin());
    CHECK(!kofun_root_issue());
}

int main(void) {
    run(2, 6);  /* normal return */
    run(-1, 1); /* argc == 0 must not see the preceding arguments */
    run(1, 9);  /* early return */
    run(0, 1);  /* structured arithmetic failure */
    run(2, 6);  /* the failure does not poison the next invocation */
    fault = DUPLICATE;
    run(2, 1);
    fault = OMIT_RELEASE;
    run(1, 1);  /* the backstop retires the owner and reports failure */
    fault = REPEAT_RELEASE;
    run(2, 6);
    fault = NORMAL;
    /* Each run uses to_text. Do not exhaust the 4096 temporary slots. */
    for (unsigned i = 0; i < 10000; ++i) run(2, 6);
    boundaries();
    return 0;
}
