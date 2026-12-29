/* Match the byte streams in the conformance contract before main runs.
 * MinGW's default text mode turns every LF into CRLF, even on a pipe.
 * Keep the runner's comparison byte-for-byte on every host. */
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <stdlib.h>

__attribute__((constructor))
static void binary_stdio(void) {
    if (_setmode(_fileno(stdout), _O_BINARY) == -1 ||
        _setmode(_fileno(stderr), _O_BINARY) == -1) {
        abort();
    }
}
