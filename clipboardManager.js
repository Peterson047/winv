// Clipboard history controller.
//
// Listens for clipboard changes via Meta.Selection::'owner-changed' (NOT polling),
// reads the new content (text or image), dedupes by content hash, enforces the
// history-size cap, and persists to disk via the Registry.
//
// Key API (verified against GNOME 50.1):
//   const selection = Shell.Global.get().get_display().get_selection();
//   selection.connect('owner-changed', (sel, type, _source) => {...});
//   type === Meta.SelectionType.SELECTION_CLIPBOARD

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { ClipboardEntry, trimHistory } from './registry.js';
import { CLIPBOARD_MIMETYPES, MIMETYPE_NORMALIZE } from './constants.js';

const SAVE_DEBOUNCE_MS = 400;
const MAX_PAYLOAD_SIZE = 10 * 1024 * 1024; // 10MB limit

const CLIPBOARD_TYPE = St.ClipboardType.CLIPBOARD;

export class ClipboardManager {
    constructor({ settings, registry }) {
        this.settings = settings;
        this.registry = registry;
        this.clipboard = St.Clipboard.get_default();

        this.entries = [];           // newest first
        this._selectionOwnerChangedId = null;
        this._selection = null;
        this._destroyed = false;
        this._saveTimeoutId = null;

        // Reentrancy guard: when WE write to the clipboard (item reselected),
        // owner-changed fires again — skip it.
        this._writingClipboard = false;
        this._ownSource = null;
        this._readGeneration = 0;
        this._initialized = false;
        this._settingsIds = [];

        this._listeners = [];
    }

    connect(callback) {
        this._listeners.push(callback);
        return () => {
            this._listeners = this._listeners.filter(cb => cb !== callback);
        };
    }

    _emitChanged() {
        for (const cb of this._listeners) {
            try {
                cb();
            } catch (e) {
                console.error('WinV: callback error in manager:', e);
            }
        }
    }

    async init(cancellable = null) {
        // Load persisted history first so the popup is populated immediately.
        const entries = await this.registry.read(cancellable);
        if (this._destroyed || cancellable?.is_cancelled()) return;
        this.entries = entries;
        this._initialized = true;
        this._emitChanged();
    }

    start() {
        if (this._destroyed || this._selection) return;
        const display = Shell.Global.get().get_display();
        this._selection = display.get_selection();
        this._selectionOwnerChangedId =
            this._selection.connect('owner-changed', (_sel, type, source) => {
                if (type !== Meta.SelectionType.SELECTION_CLIPBOARD) return;
                ++this._readGeneration;
                if (this._writingClipboard) {
                    this._ownSource = source;
                    return;
                }
                if (!source || source === this._ownSource) return;
                this._ownSource = null;
                this._onClipboardChanged().catch(e => console.error('WinV owner-changed:', e));
            });
        this._settingsIds.push(this.settings.connect('changed::history-size', () => {
            this._trim();
            this._scheduleSave();
            this._emitChanged();
        }));
        this._onClipboardChanged().catch(e => console.error('WinV initial clipboard:', e));
    }

    stop() {
        this._destroyed = true;
        ++this._readGeneration;
        if (this._selectionOwnerChangedId && this._selection) {
            this._selection.disconnect(this._selectionOwnerChangedId);
            this._selectionOwnerChangedId = null;
        }
        for (const id of this._settingsIds) this.settings.disconnect(id);
        this._settingsIds = [];
        this._selection = null;
        this._ownSource = null;
        this._listeners = [];
        return this._flushSaveNow();
    }

    // Request only advertised types: St.Clipboard callbacks can run synchronously
    // for unsupported formats. Prefer images, then fall back to plain text.
    async _readContent() {
        const available = this.clipboard.get_mimetypes(CLIPBOARD_TYPE) ?? [];
        const sensitive = ['x-kde-passwordManagerHint', 'application/x-keepass-clipboard',
            'x-mac-creds', 'secret'];
        if (sensitive.some(type => available.includes(type))) return null;

        for (const type of CLIPBOARD_MIMETYPES) {
            if (!available.includes(type)) continue;
            if (type.startsWith('image/') && !this.settings.get_boolean('cache-images')) continue;
            const data = await new Promise((resolve, reject) =>
                this.clipboard.get_content(CLIPBOARD_TYPE, type, (_clipboard, bytes) => {
                    try {
                        if (!bytes || !bytes.get_size() || bytes.get_size() > MAX_PAYLOAD_SIZE) {
                            resolve(null);
                            return;
                        }
                        // St lends this GBytes only for the callback. Copy before
                        // returning to native code; awaiting the wrapper uses freed memory.
                        resolve(new Uint8Array(bytes.get_data()));
                    } catch (e) { reject(e); }
                }));
            if (this._destroyed) return null;
            if (!data?.length) continue;
            const mimetype = MIMETYPE_NORMALIZE[type] ?? type;
            const content = ClipboardEntry.isTextMimetype(mimetype)
                ? new TextDecoder().decode(data) : data;
            if (mimetype.startsWith('image/') && !this.settings.get_boolean('cache-images')) continue;
            return new ClipboardEntry(mimetype, content);
        }
        return null;
    }

    async _onClipboardChanged() {
        if (this._destroyed || this._writingClipboard) return;
        const generation = ++this._readGeneration;

        let entry = await this._readContent();
        // The clipboard read is async; disable()/stop() may have run while we
        // awaited. Re-check before mutating state or scheduling a save, otherwise
        // we'd enqueue a debounced write that stop() has already passed (leak).
        if (this._destroyed || generation !== this._readGeneration || !entry) return;

        // Optional whitespace trim for text.
        if (entry.isText() && this.settings.get_boolean('strip-text')) {
            const trimmed = entry.getStringValue().trim();
            if (trimmed === '') return;
            entry = new ClipboardEntry(entry.mimetype(), trimmed);
        }

        this._addEntry(entry);
    }

    _addEntry(entry) {
        // Dedup: if the same content already exists, optionally move it to top.
        const existingIdx = this.entries.findIndex(e => e.equals(entry));
        if (existingIdx >= 0) {
            if (this.settings.get_boolean('move-item-first')) {
                const [existing] = this.entries.splice(existingIdx, 1);
                existing.setTimestamp(entry.getTimestamp());
                this.entries.unshift(existing);
            }
            this._scheduleSave();
            this._emitChanged();
            return;
        }

        this.entries.unshift(entry);

        // Enforce cap: drop oldest non-favorite(s) until within size. Single
        // pass (see trimHistory). Registry cleans image blobs after committing.
        this._trim();

        this._scheduleSave();
        this._emitChanged();
    }

    selectItem(entry) {
        if (this._destroyed) return;
        ++this._readGeneration;
        this._writingClipboard = true;
        try {
            if (entry.isText()) {
                this.clipboard.set_text(CLIPBOARD_TYPE, entry.getStringValue());
            } else {
                this.clipboard.set_content(CLIPBOARD_TYPE, entry.mimetype(), entry.asBytes());
            }
        } finally {
            // Suppress our source, not all copies during an arbitrary time window.
            this._writingClipboard = false;
        }

        if (this.settings.get_boolean('move-item-first')) {
            const idx = this.entries.indexOf(entry);
            if (idx > 0) {
                const [e] = this.entries.splice(idx, 1);
                e.setTimestamp(Date.now());
                this.entries.unshift(e);
                this._scheduleSave();
                this._emitChanged();
            }
        }
    }

    toggleFavorite(entry) {
        if (this._destroyed) return;
        entry.favorite = !entry.isFavorite();
        this._trim();
        this._scheduleSave();
        this._emitChanged();
    }

    deleteEntry(entry) {
        if (this._destroyed) return;
        const idx = this.entries.indexOf(entry);
        if (idx >= 0) {
            this.entries.splice(idx, 1);
            this._scheduleSave();
            this._emitChanged();
        }
    }

    async clearAll() {
        if (this._destroyed) return;
        // Keep favorites, drop everything else.
        this.entries = this.entries.filter(e => e.isFavorite());
        this._scheduleSave();
        this._emitChanged();
    }

    // Debounced persistence: coalesce rapid bursts of copies.
    _trim() {
        trimHistory(this.entries, Math.max(0, Math.min(1000, this.settings.get_int('history-size'))));
    }

    _scheduleSave() {
        if (this._destroyed || this._saveTimeoutId) return;
        this._saveTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SAVE_DEBOUNCE_MS, () => {
            this._saveTimeoutId = null;
            if (!this._destroyed)
                this.registry.write(this.entries).catch(e => console.error('WinV save:', e));
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushSaveNow() {
        if (this._saveTimeoutId) {
            GLib.source_remove(this._saveTimeoutId);
            this._saveTimeoutId = null;
        }
        if (this._initialized)
            return this.registry.write(this.entries).catch(e => console.error('WinV save:', e));
        return Promise.resolve();
    }
}
