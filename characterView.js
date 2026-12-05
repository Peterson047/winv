// Kaomojis and symbols use the same plain-text paste path as the emoji picker.
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Pango from 'gi://Pango';
import {gettext as _} from './i18n.js';
import {KAOMOJI_GROUPS, SYMBOL_GROUPS} from './characterData.js';
import {normalizeSearch} from './constants.js';
import {boxOrientation} from './compat.js';

export class CharacterView {
    constructor({kind, extension, onClosed}) {
        Object.assign(this, {kind, extension, onClosed});
        this._groups = kind === 'kaomoji' ? KAOMOJI_GROUPS : SYMBOL_GROUPS;
        this._query = null;
        this._cells = [];
        this._destroyed = false;
        this._groupHay = new Map();
        this._itemHay = new Map();
    }

    build() {
        this.actor = new St.ScrollView({
            style_class: 'winv-emoji-scroll', x_expand: true, y_expand: true,
            overlay_scrollbars: true, hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, visible: false,
        });
        this._body = new St.BoxLayout({...boxOrientation(), x_expand: true});
        this.actor.set_child(this._body);
        return this.actor;
    }

    setQuery(query) {
        if (this._destroyed || !this._body || !this.actor) return;
        const next = (query ?? '').trim();
        if (next === this._query) return;
        this._query = next;
        this._body.destroy_all_children();
        this._cells = [];
        const q = normalizeSearch(next);
        const tokens = q.split(/\s+/).filter(Boolean);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        for (const group of this._groups) {
            let groupHay = this._groupHay.get(group);
            if (groupHay === undefined) {
                groupHay = normalizeSearch(`${group.title} ${_(group.title)} ${group.aliases}`);
                this._groupHay.set(group, groupHay);
            }
            const items = !tokens.length ? group.items : group.items.filter(item => {
                let itemHay = this._itemHay.get(item);
                if (itemHay === undefined) {
                    itemHay = normalizeSearch(`${item.name} ${_(item.name)} ${item.keywords ?? ''} ${item.text}`);
                    this._itemHay.set(item, itemHay);
                }
                const hay = `${groupHay} ${itemHay}`;
                return tokens.every(t => hay.includes(t));
            });
            if (!items.length) continue;
            this._body.add_child(new St.Label({text: _(group.title), style_class: 'winv-emoji-heading'}));
            const grid = new St.Widget({layout_manager: new Clutter.GridLayout({
                row_spacing: 4 * scale, column_spacing: 4 * scale,
            }), style_class: 'winv-character-grid', x_expand: true});
            const columns = this.kind === 'kaomoji' ? 2 : 7;
            items.forEach((item, index) => {
                const label = new St.Label({text: item.text,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
                label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
                const button = new St.Button({
                    child: label, accessible_name: `${_(item.name)}: ${item.text}`, can_focus: true,
                    style_class: `winv-emoji-cell ${this.kind === 'kaomoji' ? 'winv-kaomoji-cell' : 'winv-symbol-cell'}`,
                });
                button.connect('clicked', () => {
                    if (!this._destroyed) this.extension.copyAndPaste(item.text, this.onClosed);
                });
                grid.layout_manager.attach(button, index % columns, Math.floor(index / columns), 1, 1);
                this._cells.push({item, button});
            });
            this._body.add_child(grid);
        }
        if (!this._cells.length) this._body.add_child(new St.Label({
            text: _('No results found'), style_class: 'winv-empty-hint',
        }));
        const adjustment = this.actor.vadjustment ?? this.actor.vscroll.adjustment;
        adjustment.value = 0;
    }

    destroy() {
        this._destroyed = true;
        this._cells = [];
        this._groupHay.clear();
        this._itemHay.clear();
        this.actor?.destroy();
        this.actor = null;
        this._body = null;
        this.extension = null;
        this.onClosed = null;
    }
}
