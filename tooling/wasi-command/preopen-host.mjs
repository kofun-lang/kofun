// Invocation-scoped adapter for the frozen Preview 1 reference host. Only
// supplied guest names and regular-file bytes exist in this namespace.
import {
    executeReferenceCommand, GuestTrap, ReferenceHost, Refusal, requireCapability, validateModule,
} from "../../spec/wasi-command-profile-v1/model.mjs";

const BADF = 8, ISDIR = 31, NOENT = 44;

function deny(detail) {
    throw new Refusal("undeclared-capability", detail);
}

function relative(name) {
    if (typeof name !== "string" || name.startsWith("\uFEFF") || /[\0\\]/.test(name) ||
        Buffer.byteLength(name) > 4096 || Buffer.from(name).toString() !== name) {
        deny("invalid preopen path bytes");
    }
    const parts = name.split("/");
    if (parts.length > 64 || parts.some(p => !p || p === "." || p === ".." ||
        /^[A-Za-z]:/.test(p) || Buffer.byteLength(p) > 255)) {
        deny("invalid preopen path component");
    }
    return parts;
}

function record(value) {
    return value && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function prepare(entry) {
    if (!record(entry) || Object.keys(entry).some(key => key !== "guest" && key !== "files")) {
        deny("expected a guest alias and regular files");
    }
    const { guest, files = {} } = entry;
    if (typeof guest !== "string" || !guest.startsWith("/") || Buffer.byteLength(guest) > 255) {
        deny("invalid guest alias");
    }
    relative(guest.slice(1));
    if (!record(files)) deny("expected a regular-file mapping");
    const snapshot = Object.create(null);
    const directories = new Set();
    for (const [name, bytes] of Object.entries(files)) {
        const parts = relative(name);
        if (!(bytes instanceof Uint8Array)) deny("only regular-file bytes may be supplied");
        for (let i = 1; i < parts.length; ++i) directories.add(parts.slice(0, i).join("/"));
        snapshot[name] = bytes;
    }
    for (const name of directories) {
        if (Object.hasOwn(snapshot, name)) deny("a file cannot also be a directory");
    }
    return { guest, files: snapshot, directories };
}

export class PreopenHost extends ReferenceHost {
    #directories;
    #used = false;

    constructor({ preopens = [], ...options }) {
        if (!Array.isArray(preopens) || preopens.length > 64) deny("expected at most 64 preopens");
        if (preopens.length) requireCapability(options.manifest, "preopen-read");
        const roots = Array.from(preopens, prepare);
        super({ ...options, preopens: roots });
        this.#directories = roots.map(root => root.directories);
    }

    fd_prestat_get(fd, pointer) {
        requireCapability(this.manifest, "preopen-read");
        if (fd === 3 + this.#directories.length) return BADF;
        return super.fd_prestat_get(fd, pointer);
    }

    path_open(fd, flags, pointer, length, oflags, rights, inherit, fdflags, out) {
        requireCapability(this.manifest, "preopen-read");
        const root = this.descriptors.get(fd);
        if (root?.kind !== "preopen" || flags !== 0 || oflags !== 0 || rights !== 2n ||
            inherit !== 0n || fdflags !== 0) deny("only FD_READ without flags is permitted");
        if (length < 1 || length > 4096) deny("invalid preopen path length");
        const bytes = this.readBytes(pointer, length);
        const name = bytes.toString("utf8");
        if (!Buffer.from(name).equals(bytes)) deny("invalid UTF-8");
        relative(name);
        if (this.#directories[fd - 3].has(name)) return ISDIR;
        if (!root.files.has(name)) return NOENT;
        return super.path_open(fd, flags, pointer, length, oflags, rights, inherit, fdflags, out);
    }

    // Cross-check successful provider reports against this invocation's
    // actual mappings. The guest alone cannot detect an alias substitution
    // or an open result pointing at a later preopen.
    #call(name, args) {
        const next = this.nextDescriptor;
        const status = this[name](...args);
        if (status !== 0) return status;
        if (name === "fd_prestat_dir_name") {
            const [fd, pointer, length] = args;
            const expected = Buffer.from(this.descriptors.get(fd).guest);
            if (!this.readBytes(pointer, length).equals(expected)) throw new GuestTrap("invalid-preopen-name");
        } else if (name === "path_open") {
            const fd = this.view().getUint32(args[8], true);
            if (fd !== next || this.descriptors.get(fd)?.kind !== "file") {
                throw new GuestTrap("invalid-opened-descriptor");
            }
        } else if (name === "fd_close" && this.descriptors.has(args[0])) {
            throw new GuestTrap("descriptor-still-open");
        }
        return status;
    }

    run(bytes) {
        if (this.#used) deny("a command invocation cannot be reused");
        this.#used = true;
        try {
            const { imports } = validateModule(bytes, this.manifest);
            const wasi = {};
            for (const name of imports) {
                wasi[name] = (...args) => this.#call(name, args);
            }
            const { memory, _start } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
                wasi_snapshot_preview1: wasi,
            }).exports;
            this.setMemory(memory);
            return executeReferenceCommand(this, _start);
        } catch (error) {
            if (error instanceof WebAssembly.RuntimeError) return { kind: "trap", category: "wasm" };
            throw error;
        } finally {
            // A trap or cancellation can unwind before the guest's fd_close.
            // Reclaim owned descriptors directly, without retrying a provider.
            for (const [fd, descriptor] of this.descriptors) {
                if (descriptor.kind === "file") super.fd_close(fd);
            }
            this.setMemory(null);
        }
    }
}
