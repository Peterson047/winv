// Resolves keybinding collisions between WinV's shortcuts and other system
// bindings — GNOME Shell, WM/Mutter, media-keys (including custom shortcuts)
// and IBus.
//
// Strategy: for each target binding, snapshot its original accelerators the
// first time we touch it, then strip only accelerators the user approved for
// WinV and write the filtered list back. On disable, every target is restored
// to its exact original value while preserving any edits made in Settings.
// Targets whose schema isn't installed (e.g. no IBus) are skipped silently.

import Gio from 'gi://Gio';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    SHELL_KEYBINDINGS_SCHEMA, MESSAGE_TRAY_KEY,
    IBUS_EMOJI_SCHEMA, IBUS_EMOJI_KEY,
} from './constants.js';

export function acceleratorId(accel) {
    if (!accel || typeof accel !== 'string') return '';
    const modifiers = [...new Set((accel.match(/<[^>]+>/g) ?? []).map(value => {
        const name = value.slice(1, -1).toLowerCase();
        return ({primary: 'ctrl', control: 'ctrl', mod4: 'super', mod1: 'alt'})[name] ?? name;
    }))].sort();
    let key = accel.replace(/<[^>]+>/g, '').toLowerCase();
    key = ({
        '.': 'period',
        ',': 'comma',
        ';': 'semicolon',
        '>': 'greater',
        '<': 'less',
        ':': 'colon',
        '/': 'slash',
        ' ': 'space',
    })[key] ?? key;
    if (modifiers.includes('shift') && key === 'greater')
        key = 'period';
    return `${modifiers.join('+')}:${key}`;
}

export function formatAccelerator(accel) {
    if (!accel || typeof accel !== 'string') return '';
    const mods = (accel.match(/<[^>]+>/g) ?? []).map(value => {
        const raw = value.slice(1, -1);
        const lower = raw.toLowerCase();
        if (lower === 'primary' || lower === 'control' || lower === 'ctrl') return 'Ctrl';
        if (lower === 'mod4' || lower === 'super') return 'Super';
        if (lower === 'mod1' || lower === 'alt') return 'Alt';
        if (lower === 'shift') return 'Shift';
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    });
    let key = accel.replace(/<[^>]+>/g, '');
    const keyMap = {
        period: '.',
        comma: ',',
        semicolon: ';',
        greater: '>',
        less: '<',
        colon: ':',
        slash: '/',
        minus: '-',
        equal: '=',
        plus: '+',
        space: _('Space'),
    };
    key = keyMap[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key);
    return [...mods, key].filter(Boolean).join('+');
}

// Each target is a system binding we may strip our accelerators from.
class Target {
    constructor(schemaId, key, {settings = null, schema = null, path = null, label = null} = {}) {
        this.schemaId = schemaId;
        this.key = key;
        this.path = path;
        this.active = true;
        this.original = null;     // strv snapshot, or null until first touch
        this.effective = null;
        // Constructing Gio.Settings with a missing schema aborts the Shell in
        // native code; a JS try/catch cannot protect systems without IBus.
        const resolvedSchema = schema ?? Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
        const pathValid = resolvedSchema
            ? (path ? resolvedSchema.get_path() === null : resolvedSchema.get_path() !== null)
            : false;
        const valueType = (resolvedSchema && pathValid && resolvedSchema.has_key(key))
            ? resolvedSchema.get_key(key).get_value_type().dup_string()
            : null;
        const hasKey = valueType === 's' || valueType === 'as';
        this.settings = hasKey
            ? (settings ?? new Gio.Settings({settings_schema: resolvedSchema, ...(path ? {path} : {})}))
            : null;
        this.ownsSettings = Boolean(this.settings && !settings);
        this.single = valueType === 's';
        this.label = label || (hasKey ? resolvedSchema.get_key(key).get_summary() : '') || key;
    }

    get available() { return this.settings !== null; }

    read() {
        return this.single
            ? [this.settings.get_string(this.key)].filter(Boolean)
            : this.settings.get_strv(this.key);
    }

    write(values) {
        if (this.single) this.settings.set_string(this.key, values[0] ?? '');
        else this.settings.set_strv(this.key, values);
    }

    conflictId(accel) { return `${this.schemaId}|${this.path ?? ''}|${this.key}|${acceleratorId(accel)}`; }

    snapshot() {
        this.original = this.read();
    }

    refresh() {
        if (!this.original) this.snapshot();
        if (this.effective) {
            const current = this.read();
            if (JSON.stringify(current) !== JSON.stringify(this.effective)) {
                if (this.single && current.length > 0) {
                    this.original = current;
                } else {
                    const effectiveIds = new Set(this.effective.map(acceleratorId));
                    const currentIds = new Set(current.map(acceleratorId));
                    const removed = this.original.filter(a => !effectiveIds.has(acceleratorId(a)));
                    this.original = [...current, ...removed.filter(a => !currentIds.has(acceleratorId(a)))];
                }
            }
        }
    }

    apply(claimed) {
        this.refresh();
        const effective = this.original.filter(a => !claimed.has(acceleratorId(a)));
        if (JSON.stringify(this.read()) !== JSON.stringify(effective))
            this.write(effective);
        this.effective = effective;
    }

    restore() {
        if (!this.original) return;
        const current = this.read();
        // Preserve edits made in Settings while the extension was enabled.
        const unchanged = JSON.stringify(current) === JSON.stringify(this.effective);
        let next;
        if (unchanged) {
            next = this.original;
        } else if (this.single && current.length > 0) {
            next = current;
        } else {
            const effectiveIds = new Set((this.effective ?? []).map(acceleratorId));
            const currentIds = new Set(current.map(acceleratorId));
            const removed = this.original.filter(a => !effectiveIds.has(acceleratorId(a)));
            next = [...current, ...removed.filter(a => !currentIds.has(acceleratorId(a)))];
        }
        if (JSON.stringify(current) !== JSON.stringify(next))
            this.write(next);
        this.original = null;
        this.effective = null;
    }
}

const SYSTEM_KEYBINDING_SCHEMAS = [
    SHELL_KEYBINDINGS_SCHEMA,
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
];

export class KeybindConflictResolver {
    constructor() {
        this._targets = [];
        this._schemaSettings = [];
        this._media = null;
        this._applying = false;
        const source = Gio.SettingsSchemaSource.get_default();
        if (!source) return;

        for (const schemaId of SYSTEM_KEYBINDING_SCHEMAS) {
            const schema = source.lookup(schemaId, true);
            if (!schema) continue;
            const settings = new Gio.Settings({settings_schema: schema});
            this._schemaSettings.push({settings, changedId: null});
            if (schemaId === 'org.gnome.settings-daemon.plugins.media-keys' &&
                schema.has_key('custom-keybindings') &&
                schema.get_key('custom-keybindings').get_value_type().dup_string() === 'as')
                this._media = settings;
            for (const key of schema.list_keys()) {
                if (key === 'custom-keybindings' || key.endsWith('-static')) continue;
                if (schema.get_key(key).get_value_type().dup_string() !== 'as') continue;
                const summary = schema.get_key(key).get_summary() || key;
                const label = schemaId === SHELL_KEYBINDINGS_SCHEMA && key === MESSAGE_TRAY_KEY
                    ? _('GNOME Notifications')
                    : _('GNOME: %s').replace('%s', () => summary);
                this._targets.push(new Target(schemaId, key, {settings, schema, label}));
            }
        }

        const ibusSchema = source.lookup(IBUS_EMOJI_SCHEMA, true);
        if (ibusSchema) {
            const ibusSettings = new Gio.Settings({settings_schema: ibusSchema});
            this._schemaSettings.push({settings: ibusSettings, changedId: null});
            for (const [key, label] of [
                [IBUS_EMOJI_KEY, _('IBus Emoji Picker')],
                ['unicode-hotkey', _('IBus Unicode Input')],
            ]) {
                if (ibusSchema.has_key(key)) {
                    const target = new Target(IBUS_EMOJI_SCHEMA, key, {settings: ibusSettings, schema: ibusSchema, label});
                    if (target.available)
                        this._targets.push(target);
                }
            }
        }

        this._discoverCustomTargets();
    }

    _readCustomLabel(target) {
        const customSchema = target.settings?.settings_schema;
        const name = (customSchema?.has_key('name') &&
            customSchema.get_key('name').get_value_type().dup_string() === 's')
            ? target.settings.get_string('name')
            : '';
        return name || _('Custom shortcut');
    }

    _discoverCustomTargets() {
        const paths = this._media ? this._media.get_strv('custom-keybindings') : [];
        for (const target of this._targets) {
            if (target.path) target.active = paths.includes(target.path);
        }
        for (const path of paths) {
            if (
                !/^\/org\/gnome\/settings-daemon\/plugins\/media-keys\/custom-keybindings\/[A-Za-z0-9_./-]+\/$/.test(path) ||
                path.includes('//') ||
                path.split('/').some(seg => seg === '.' || seg === '..')
            )
                continue;
            if (this._targets.some(target => target.path === path)) continue;
            const target = new Target('org.gnome.settings-daemon.plugins.media-keys.custom-keybinding', 'binding', {path});
            if (!target.available) continue;
            target.label = this._readCustomLabel(target);
            this._targets.push(target);
            this._watchCustomTarget(target);
        }
    }

    findConflicts(accels) {
        this._discoverCustomTargets();
        const uniqueAccels = [];
        const seenIds = new Set();
        for (const accel of accels) {
            if (!accel) continue;
            const id = acceleratorId(accel);
            if (seenIds.has(id)) continue;
            seenIds.add(id);
            uniqueAccels.push(accel);
        }
        const conflicts = [];
        for (const target of this._targets) {
            if (!target.available || !target.active) continue;
            target.refresh();
            if (target.path)
                target.label = this._readCustomLabel(target);
            for (const accel of uniqueAccels) {
                if (target.original.some(value => acceleratorId(value) === acceleratorId(accel)))
                    conflicts.push({id: target.conflictId(accel), label: target.label, accel});
            }
        }
        return conflicts;
    }

    sync(accels, approvals = new Set()) {
        const desired = new Set(accels.filter(Boolean).map(acceleratorId));
        this._discoverCustomTargets();
        this._applying = true;
        try {
            for (const target of this._targets) {
                if (!target.available) continue;
                if (!target.active) { target.restore(); continue; }
                target.refresh();
                const allowed = new Set(target.original.filter(accel =>
                    desired.has(acceleratorId(accel)) && approvals.has(target.conflictId(accel))).map(acceleratorId));
                target.apply(allowed);
            }
        } finally {
            this._applying = false;
        }
    }

    releaseAll() {
        this._applying = true;
        try {
            for (const target of this._targets) {
                if (target.available) target.restore();
            }
        } finally {
            this._applying = false;
        }
    }

    _notifyChange() {
        if (!this._applying && this._onChange) this._onChange();
    }

    _watchCustomTarget(target) {
        if (target.available && target.ownsSettings && this._onChange && !target.changedId) {
            target.changedId = target.settings.connect('changed', (_s, key) => {
                if (key === target.key || key === 'name')
                    this._notifyChange();
            });
        }
    }

    watch(callback) {
        this._onChange = callback;
        for (const entry of this._schemaSettings) {
            if (!entry.changedId) {
                entry.changedId = entry.settings.connect('changed', (_s, key) => {
                    if (entry.settings === this._media) {
                        if (key === 'custom-keybindings') {
                            this._discoverCustomTargets();
                            this._notifyChange();
                            return;
                        }
                        const schema = entry.settings.settings_schema;
                        if (!schema?.has_key(key) || schema.get_key(key).get_value_type().dup_string() !== 'as')
                            return;
                    }
                    this._notifyChange();
                });
            }
        }
        for (const target of this._targets) this._watchCustomTarget(target);
    }

    destroy() {
        for (const entry of this._schemaSettings) {
            if (entry.changedId) {
                entry.settings.disconnect(entry.changedId);
                entry.changedId = null;
            }
        }
        for (const target of this._targets) {
            if (target.changedId) {
                target.settings.disconnect(target.changedId);
                target.changedId = null;
            }
        }
        this._onChange = null;
        this.releaseAll();
        this._targets = [];
        this._schemaSettings = [];
        this._media = null;
    }
}
