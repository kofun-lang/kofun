#ifndef KOFUN_STAGE2_FILE_PUBLISH_H
#define KOFUN_STAGE2_FILE_PUBLISH_H

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
/* The Windows COM spelling collides with the KIF parameter name. */
#ifdef interface
#undef interface
#endif
#include <io.h>

/* Refuse reparse points (including dangling links) without following them.
 * Missing is fine, but a failed inspection must not authorize replacement. */
static inline int kofun_file_destination(const char *path) {
    DWORD attributes = GetFileAttributesA(path);
    if (attributes == INVALID_FILE_ATTRIBUTES) {
        DWORD error = GetLastError();
        return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND ? 0 : -1;
    }
    return (attributes & (FILE_ATTRIBUTE_REPARSE_POINT |
        FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_DEVICE)) == 0 ? 0 : 1;
}

/* All callers write a sibling, flush it with _commit and close it first.
 * Use one same-volume replacement, never a delete or a copy fallback. */
static inline int kofun_file_replace(const char *from, const char *to) {
    if (kofun_file_destination(to) != 0) return -1;
    return MoveFileExA(from, to, MOVEFILE_REPLACE_EXISTING |
        MOVEFILE_WRITE_THROUGH) ? 0 : -1;
}

static inline int kofun_file_create(const char *path) {
    return _open(path, _O_CREAT | _O_EXCL | _O_WRONLY | _O_BINARY |
        _O_NOINHERIT, _S_IREAD | _S_IWRITE);
}

static inline int kofun_file_sync(int descriptor) {
    return _commit(descriptor);
}

/* MinGW stat does not supply a file index. Compare open file identities
 * instead of treating every file on a volume as an alias. */
static inline int kofun_file_identity(const char *path, BY_HANDLE_FILE_INFORMATION *info) {
    HANDLE handle = CreateFileA(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE |
        FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (handle == INVALID_HANDLE_VALUE) {
        DWORD error = GetLastError();
        return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND ? 0 : -1;
    }
    BOOL ok = GetFileInformationByHandle(handle, info);
    CloseHandle(handle);
    return ok ? 1 : -1;
}

static inline int kofun_file_alias(const char *left, const char *right) {
    BY_HANDLE_FILE_INFORMATION a, b;
    int l = kofun_file_identity(left, &a);
    int r = kofun_file_identity(right, &b);
    if (l < 0 || r < 0) return -1;
    return l && r && a.dwVolumeSerialNumber == b.dwVolumeSerialNumber &&
        a.nFileIndexHigh == b.nFileIndexHigh && a.nFileIndexLow == b.nFileIndexLow;
}
#else
#ifndef O_CLOEXEC
#define O_CLOEXEC 0
#endif
#ifndef O_DIRECTORY
#define O_DIRECTORY 0
#endif

static inline int kofun_file_destination(const char *path) {
    struct stat status;
    if (lstat(path, &status) != 0) return errno == ENOENT ? 0 : -1;
    return !S_ISREG(status.st_mode) || S_ISLNK(status.st_mode);
}

static inline int kofun_file_replace(const char *from, const char *to) {
    return rename(from, to);
}

static inline int kofun_file_create(const char *path) {
    return open(path, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0600);
}

static inline int kofun_file_sync(int descriptor) {
    return fsync(descriptor);
}

static inline int kofun_file_alias(const char *left, const char *right) {
    struct stat a, b;
    int l = stat(left, &a);
    if (l != 0 && errno != ENOENT) return -1;
    int r = stat(right, &b);
    if (r != 0 && errno != ENOENT) return -1;
    return l == 0 && r == 0 && a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
#endif

/* KIF uses a mutable sibling template ending in XXXXXX. Never remove a
 * candidate unless this invocation actually created it. */
static inline int kofun_file_temporary(char *name) {
    int fd = mkstemp(name);
    if (fd < 0) return -1;
#ifdef _WIN32
    if (_setmode(fd, _O_BINARY) != -1 &&
        SetHandleInformation((HANDLE)_get_osfhandle(fd), HANDLE_FLAG_INHERIT, 0))
        return fd;
#else
    if (fchmod(fd, S_IRUSR | S_IWUSR) == 0 &&
        fcntl(fd, F_SETFD, FD_CLOEXEC) == 0) return fd;
#endif
    (void)close(fd);
    (void)remove(name);
    return -1;
}

/* Called after successful KIF replacement. The old temporary path is now
 * scratch space. Failure to sync the directory must not undo the rename. */
static inline int kofun_file_sync_parent(char *temporary) {
#ifdef _WIN32
    /* MoveFileEx already requested write-through on this volume. */
    (void)temporary;
    return 0;
#else
    char *slash = strrchr(temporary, '/');
    if (slash != NULL) slash[slash == temporary ? 1 : 0] = '\0';
    int fd = open(slash == NULL ? "." : temporary, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return -1;
    int result = fsync(fd);
    return close(fd) == 0 ? result : -1;
#endif
}

#endif
