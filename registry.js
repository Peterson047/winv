// Persistence layer for WinV.
//
// Text items are stored inline in registry.txt (JSON). Image items are stored
// as separate blob files in the cache dir, referenced by content hash — so the
// JSON stays small and image bytes never go through the string encoder.
//
// Everything is written under GLib.get_user_cache_dir()/<uuid>, i.e. inside
// $HOME, which is an EGO review requirement.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';



const MAX_PAYLOAD_SIZE = 10 * 1024 * 1024; // 10 MiB
const MAX_HISTORY_SIZE = 1000;
const HASH_RE = /^[a-f0-9]{64}$/;

async function _queryInfoAsync(file, attributes, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.query_info_async(attributes, flags, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try { resolve(obj.query_info_finish(res)); }
            catch (e) { reject(e); }
        });
    });
}

async function _readRegularFileBounded(file, maxBytes = MAX_PAYLOAD_SIZE, cancellable = null) {
    const info = await _queryInfoAsync(
        file,
        'standard::type,standard::is-symlink,standard::size',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        cancellable,
    );
    if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.REGULAR)
        throw new Error('WinV: refusing to read non-regular file or symlink');
    const declaredSize = info.get_size();
    if (declaredSize < 0 || declaredSize > maxBytes)
        throw new Error(`WinV: file exceeds ${maxBytes} byte limit`);

    const stream = await new Promise((resolve, reject) => {
        file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try { resolve(obj.read_finish(res)); }
            catch (e) { reject(e); }
        });
    });

    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const bytes = await new Promise((resolve, reject) => {
                stream.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
                    try { resolve(obj.read_bytes_finish(res)); }
                    catch (e) { reject(e); }
                });
            });
            const size = bytes.get_size();
            if (size === 0) break;
            total += size;
            if (total > maxBytes)
                throw new Error(`WinV: file exceeds ${maxBytes} byte limit`);
            chunks.push(new Uint8Array(bytes.get_data()));
        }
    } finally {
        try { stream.close(null); } catch (_) {}
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.length;
    }
    return combined;
}


// ---- ClipboardEntry: one item of history ------------------------------

export class ClipboardEntry {
    #mimetype;
    #content;     // String for text, Uint8Array for image
    #favorite;
    #tag;
    #timestamp;   // epoch ms

    static isTextMimetype(mimetype) {
        return mimetype.startsWith('text/') ||
            mimetype === 'STRING' ||
            mimetype === 'UTF8_STRING';
    }

    // Reconstruct from a JSON record (text inline, image read from disk).
    static async fromJSON(jsonEntry, cacheDir, cancellable = null) {
        if (!jsonEntry || typeof jsonEntry !== 'object') return null;
        const mimetype = jsonEntry.mimetype || 'text/plain;charset=utf-8';
        if (typeof mimetype !== 'string' || !mimetype.length || mimetype.length > 128) return null;
        const favorite = !!jsonEntry.favorite;
        let content;

        if (ClipboardEntry.isTextMimetype(mimetype)) {
            content = jsonEntry.contents;
            if (typeof content !== 'string' || !content.length || content.length > MAX_PAYLOAD_SIZE)
                return null;
            if (content.length > MAX_PAYLOAD_SIZE / 3 &&
                new TextEncoder().encode(content).length > MAX_PAYLOAD_SIZE)
                return null;
        } else if (mimetype.startsWith('image/')) {
            const path = jsonEntry.contents;
            const basename = typeof path === 'string' ? GLib.path_get_basename(path) : '';
            if (!cacheDir || !HASH_RE.test(basename) || path !== `${cacheDir}/${basename}`)
                return null;
            const file = Gio.File.new_for_path(path);
            try {
                content = await _readRegularFileBounded(file, MAX_PAYLOAD_SIZE, cancellable);
            } catch (e) {
                return null;
            }
            if (!content?.length || content.length > MAX_PAYLOAD_SIZE) return null;
        } else {
            return null;
        }

        const entry = new ClipboardEntry(mimetype, content, favorite);
        if (entry.isImage() && entry.hash() !== GLib.path_get_basename(jsonEntry.contents))
            return null;
        if (typeof jsonEntry.tag === 'string' && jsonEntry.tag.length > 0)
            entry.setTag(jsonEntry.tag);
        if (Number.isFinite(jsonEntry.timestamp) && jsonEntry.timestamp > 0)
            entry.#timestamp = jsonEntry.timestamp;
        return entry;
    }

    constructor(mimetype, content, favorite = false) {
        this.#mimetype = mimetype;
        // Store a copy of array so the caller's buffer mutations or GBytes memory GC can't corrupt us.
        this.#content = (typeof content === 'string')
            ? content : new Uint8Array(content);
        this.#favorite = favorite;
        this.#timestamp = Date.now();

        if (this.isText()) {
            this._stringValue = this.#content;
            this._lowerStringValue = this._stringValue.toLowerCase();
        }
    }

    mimetype() { return this.#mimetype; }
    asBytes() {
        if (this.isText()) return GLib.Bytes.new(new TextEncoder().encode(this.#content));
        return GLib.Bytes.new(this.#content);
    }
    isFavorite() { return this.#favorite; }
    set favorite(v) { this.#favorite = !!v; }
    isText() { return ClipboardEntry.isTextMimetype(this.#mimetype); }
    isImage() { return this.#mimetype.startsWith('image/'); }
    getTag() { return this.#tag; }
    setTag(tag) { this.#tag = (typeof tag === 'string' && tag.length > 0) ? tag : null; }
    getTimestamp() { return this.#timestamp || 0; }
    setTimestamp(ts) { this.#timestamp = ts; }

    getStringValue() {
        if (this.isText()) return this._stringValue;
        if (this._stringValue === undefined)
            this._stringValue = `[Image ${this.hash()}]`;
        return this._stringValue;
    }

    getPreviewText(maxChars = 240) {
        if (this._previewText === undefined || this._previewMaxChars !== maxChars) {
            const raw = this.getStringValue();
            // Slice code units first (2x + 4 covers worst-case surrogate pairs)
            // so multi-MB text entries stay O(1) bounded.
            this._previewText = Array.from(raw.slice(0, maxChars * 2 + 4)).slice(0, maxChars).join('');
            this._previewMaxChars = maxChars;
        }
        return this._previewText;
    }

    getLowerStringValue() {
        if (this.isText()) return this._lowerStringValue;
        return this.getStringValue().toLowerCase();
    }

    // Content hash for dedup (SHA256 hex). Stable across runs. Memoized: the
    // bytes are immutable, and hash()/equals() are called repeatedly during
    // dedup checks and searches.
    hash() {
        if (this._hash === undefined)
            this._hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, this.asBytes());
        return this._hash;
    }

    equals(other) {
        return other && this.hash() === other.hash();
    }
}

// Trim a history list to at most `maxSize` non-favorite entries, never dropping
// favorites. Mutates `entries` in place efficiently without quadratic splice costs.
// Returns the dropped entries so the caller can delete their image blobs.
export function trimHistory(entries, maxSize) {
    let nonFavoriteCount = 0;
    for (const e of entries) if (!e.isFavorite()) nonFavoriteCount++;
    if (nonFavoriteCount <= maxSize) return [];

    const dropped = [];
    const kept = [];
    let toDrop = nonFavoriteCount - maxSize;

    // Walk backwards so we drop the oldest non-favorites first
    for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!e.isFavorite() && toDrop > 0) {
            dropped.push(e);
            toDrop--;
        } else {
            kept.push(e);
        }
    }
    
    // Kept elements were collected backwards, so reverse them and mutate original array
    kept.reverse();
    entries.length = 0;
    for (const e of kept) entries.push(e);
    
    return dropped;
}

// ---- Registry: atomic, serialized persistence ---------------------------

export class Registry {
    constructor({ settings, uuid }) {
        if (!uuid || typeof uuid !== 'string' || uuid.includes('/') || uuid.includes('..') || uuid === '.')
            throw new Error(`WinV: invalid extension uuid: ${String(uuid)}`);
        this.uuid = uuid;
        this.settings = settings;
        this.CACHE_DIR = `${GLib.get_user_cache_dir()}/${uuid}`;
        this.REGISTRY_PATH = `${this.CACHE_DIR}/registry.txt`;
        this._writeLock = Promise.resolve();
        this._writable = true;
    }

    async _verifyParentDir() {
        const parentPath = GLib.get_user_cache_dir();
        const parent = Gio.File.new_for_path(parentPath);
        try {
            const pInfo = await _queryInfoAsync(
                parent,
                'standard::type,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            );
            if (pInfo.get_is_symlink() || pInfo.get_file_type() !== Gio.FileType.DIRECTORY)
                throw new Error('WinV: user cache directory is a symlink or invalid file type');
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                throw e;
        }
    }

    async _verifyCacheDirIfExists(cancellable = null) {
        const dir = Gio.File.new_for_path(this.CACHE_DIR);
        try {
            const info = await _queryInfoAsync(
                dir,
                'standard::type,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                cancellable,
            );
            if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.DIRECTORY)
                throw new Error('WinV: cache directory is a symlink or invalid file type');
            return true;
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return false;
            throw e;
        }
    }

    async ensureDir() {
        const dir = Gio.File.new_for_path(this.CACHE_DIR);
        let info;
        try {
            info = await _queryInfoAsync(
                dir,
                'standard::type,standard::is-symlink,unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            );
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) throw e;
            await this._verifyParentDir();
            if (GLib.mkdir_with_parents(this.CACHE_DIR, 0o700) !== 0)
                throw new Error('WinV: could not create cache directory');
            info = await _queryInfoAsync(
                dir,
                'standard::type,standard::is-symlink,unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            );
        }
        if (info.get_is_symlink() || info.get_file_type() !== Gio.FileType.DIRECTORY)
            throw new Error('WinV: cache directory is a symlink or invalid file type');
        if ((info.get_attribute_uint32('unix::mode') & 0o777) !== 0o700) {
            dir.set_attribute_uint32('unix::mode', 0o700,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        }
    }

    imageFilePath(entry) {
        return `${this.CACHE_DIR}/${entry.hash()}`;
    }

    _enqueue(operation) {
        const pending = this._writeLock.then(operation);
        // A failed save must not block all subsequent saves.
        this._writeLock = pending.catch(() => {});
        return pending;
    }

    async _replace(path, bytes) {
        const file = Gio.File.new_for_path(path);
        await new Promise((resolve, reject) => {
            file.replace_contents_bytes_async(bytes, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
                null, (obj, result) => {
                    try { obj.replace_contents_finish(result); resolve(); }
                    catch (e) { reject(e); }
                });
        });
    }

    async writeEntryFile(entry) {
        if (!entry.isImage()) return;
        await this.ensureDir();
        // Atomic replacement also repairs an incomplete blob from an older build.
        await this._replace(this.imageFilePath(entry), entry.asBytes());
    }

    async _deletePath(path) {
        const file = Gio.File.new_for_path(path);
        await new Promise((resolve, reject) => {
            file.delete_async(GLib.PRIORITY_DEFAULT, null, (obj, result) => {
                try { obj.delete_finish(result); resolve(); }
                catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) resolve();
                    else reject(e);
                }
            });
        });
    }

    write(entries) {
        // Snapshot before waiting on I/O; the live history can change meanwhile.
        const snapshot = entries.map(entry => ({
            entry,
            item: {
                favorite: entry.isFavorite(), mimetype: entry.mimetype(),
                timestamp: entry.getTimestamp(), ...(entry.getTag() ? {tag: entry.getTag()} : {}),
            },
        }));
        const cacheImages = this.settings.get_boolean('cache-images');
        return this._enqueue(async () => {
            if (!this._writable) throw new Error('WinV: history backup failed; refusing to overwrite it');
            await this.ensureDir();
            const records = [];
            const imageNames = new Set();
            for (const {entry, item} of snapshot) {
                if (entry.isText()) {
                    item.contents = entry.getStringValue();
                } else if (entry.isImage() && cacheImages) {
                    await this.writeEntryFile(entry);
                    item.contents = this.imageFilePath(entry);
                    imageNames.add(entry.hash());
                } else {
                    continue;
                }
                records.push(item);
            }
            await this._replace(this.REGISTRY_PATH,
                GLib.Bytes.new(new TextEncoder().encode(JSON.stringify(records))));
            // Only delete blobs AFTER the new registry is committed, in this same
            // queue. Deletes racing a save used to resurrect files or lose images.
            await this._collectImages(imageNames);
        });
    }

    async _collectImages(keep) {
        const names = [];
        const dir = Gio.File.new_for_path(this.CACHE_DIR);
        const enumerator = await new Promise((resolve, reject) => {
            dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, null, (obj, result) => {
                    try { resolve(obj.enumerate_children_finish(result)); }
                    catch (e) { reject(e); }
                });
        });
        try {
            let batch;
            do {
                batch = await new Promise((resolve, reject) => {
                    enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, null, (obj, result) => {
                        try { resolve(obj.next_files_finish(result)); }
                        catch (e) { reject(e); }
                    });
                });
                for (const info of batch) names.push(info.get_name());
            } while (batch.length);
        } finally {
            enumerator.close(null);
        }
        // A damaged registry backup may still reference these blobs. Retain
        // them until the backup is recovered/removed, including after restart.
        if (names.some(name => name.startsWith('registry.txt.corrupt-'))) return;
        for (const name of names) {
            if (HASH_RE.test(name) && !keep.has(name)) {
                await this._deletePath(`${this.CACHE_DIR}/${name}`)
                    .catch(e => console.warn('WinV: image cleanup:', e));
            }
        }
    }

    async _readJson(path, cancellable = null) {
        const file = Gio.File.new_for_path(path);
        const bytes = await _readRegularFileBounded(file, MAX_PAYLOAD_SIZE, cancellable);
        return JSON.parse(new TextDecoder().decode(bytes));
    }

    async read(cancellable = null) {
        try {
            const exists = await this._verifyCacheDirIfExists(cancellable);
            if (!exists) return [];
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return [];
            this._writable = false;
            console.error('WinV: invalid cache directory:', e);
            return [];
        }

        let records;
        try {
            records = await this._readJson(this.REGISTRY_PATH, cancellable);
            if (!Array.isArray(records)) throw new Error('History is not an array');
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ||
                e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return [];
            // Preserve the original before the next copy can replace its contents,
            // refusing symlinks, non-regular files, or oversized payloads.
            const sourceFile = Gio.File.new_for_path(this.REGISTRY_PATH);
            const backup = `${this.REGISTRY_PATH}.corrupt-${GLib.uuid_string_random()}`;
            const backupFile = Gio.File.new_for_path(backup);
            try {
                const info = await _queryInfoAsync(
                    sourceFile,
                    'standard::type,standard::is-symlink,standard::size',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                    null,
                );
                if (info.get_is_symlink() ||
                    info.get_file_type() !== Gio.FileType.REGULAR ||
                    info.get_size() < 0 ||
                    info.get_size() > MAX_PAYLOAD_SIZE)
                    throw new Error('WinV: refusing to back up non-regular or oversized history');
                await new Promise((resolve, reject) => {
                    sourceFile.copy_async(
                        backupFile, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                        GLib.PRIORITY_DEFAULT, null, null, (obj, result) => {
                            try { obj.copy_finish(result); resolve(); }
                            catch (error) { reject(error); }
                        });
                });
                backupFile.set_attribute_uint32('unix::mode', 0o600,
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                console.warn(`WinV: unreadable history preserved at ${backup}`);
            } catch (error) {
                this._writable = false;
                console.error('WinV: could not back up history:', error);
            }
            return [];
        }
        const entries = (await Promise.all(records.map(item =>
            ClipboardEntry.fromJSON(item, this.CACHE_DIR, cancellable).catch(() => null))))
            .filter(entry => entry !== null);
        if (cancellable?.is_cancelled()) return [];
        const maxSize = Math.max(0, Math.min(MAX_HISTORY_SIZE, this.settings.get_int('history-size')));
        trimHistory(entries, maxSize);
        return entries;
    }

    async readRecentEmojis(cancellable = null) {
        try {
            const exists = await this._verifyCacheDirIfExists(cancellable);
            if (!exists) return [];
            const records = await this._readJson(`${this.CACHE_DIR}/recent_emojis.json`, cancellable);
            return Array.isArray(records)
                ? records.filter(e => e && typeof e.char === 'string' && e.char.length).slice(0, 16)
                : [];
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn('WinV: could not load recent emojis:', e);
            return [];
        }
    }

    writeRecentEmojis(emojis) {
        const bytes = GLib.Bytes.new(new TextEncoder().encode(JSON.stringify(emojis.slice(0, 16))));
        return this._enqueue(async () => {
            await this.ensureDir();
            await this._replace(`${this.CACHE_DIR}/recent_emojis.json`, bytes);
        });
    }
}
