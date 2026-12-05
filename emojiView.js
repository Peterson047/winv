// Emoji picker tab content — embedded in the unified window (winvView.js),
// which provides the shared search entry. This view renders the category bar
// and the scrollable emoji grid only.

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GObject from 'gi://GObject';

import { gettext as _ } from './i18n.js';

import { EMOJI_GRID_COLUMNS, normalizeSearch } from './constants.js';
import { winvIcon } from './icons.js';
import { boxOrientation } from './compat.js';

const N_ = s => s;

const CATEGORY_ICONS = {
    'Smileys & Body': 'smile', 'Animals & Nature': 'paw',
    'Food & Drink': 'cup', 'Travel & Places': 'plane', 'Activities': 'court',
    'Objects': 'bulb', 'Symbols': 'asterisk', 'Flags': 'flag',
};
const CATEGORY_LABELS = {
    'Smileys & Body': N_('Smileys & People'),
    'Animals & Nature': N_('Animals & Nature'),
    'Food & Drink': N_('Food & Drink'),
    'Travel & Places': N_('Travel & Places'),
    'Activities': N_('Activities'),
    'Objects': N_('Objects'),
    'Symbols': N_('Symbols'),
    'Flags': N_('Flags'),
};

const EmojiCell = GObject.registerClass({
    GTypeName: 'WinVEmojiCell',
    Signals: {
        'selected': { param_types: [GObject.TYPE_JSOBJECT] },
    },
}, class EmojiCell extends St.Button {
    _init(emoji) {
        super._init({
            label: emoji.char, accessible_name: emoji.keywords?.[0] ?? emoji.char,
            style_class: 'winv-emoji-cell',
            can_focus: true,
        });
        this.emoji = emoji;
        this.connect('clicked', () => this.emit('selected', this.emoji));
    }
});

export class EmojiView {
    constructor({ extension, settings, onClosed, makeDraggable, searchEntry }) {
        this.extension = extension;
        this.settings = settings;
        this.onClosed = onClosed;
        this.makeDraggable = makeDraggable;
        this.searchEntry = searchEntry; // shared with the parent window

        this._all = [];
        this._visible = [];
        this._catButtons = {};
        this._query = '';
        this._category = null; // null = all / search results
        this._destroyed = false;
        this._populated = false;
        this._adjustment = null;
        this._scrollNotifyId = 0;
    }

    build() {
        const box = new St.BoxLayout({ ...boxOrientation(), reactive: true, y_expand: true });

        // Category bar (also a drag handle). Wrapped in a horizontal ScrollView
        // so the nine category buttons scroll instead of overflowing the popup
        // when they don't all fit in 320px (GNOME 46 / small windows).
        const catBar = new St.BoxLayout({
            style_class: 'winv-category-bar',
            reactive: true,
        });
        if (this.makeDraggable) this.makeDraggable(catBar);
        this._catBar = catBar;
        this._buildCategoryBar();
        this._catScroll = new St.ScrollView({
            style_class: 'winv-category-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
        });
        this._catScroll.set_child(catBar);
        box.add_child(this._catScroll);

        // Scrollable grid area.
        this._scrollView = new St.ScrollView({
            style_class: 'winv-emoji-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        const scrollBody = new St.BoxLayout({
            ...boxOrientation(), style_class: 'winv-emoji-body', x_expand: true,
        });
        this._recentSection = new St.BoxLayout({...boxOrientation(), visible: false});
        this._recentSection.add_child(new St.Label({
            text: _('Recently used'), style_class: 'winv-emoji-heading',
        }));
        this._recentRow = new St.BoxLayout({style_class: 'winv-recent-row'});
        this._recentScroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.EXTERNAL, vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
        });
        this._recentScroll.set_child(this._recentRow);
        this._recentSection.add_child(this._recentScroll);
        scrollBody.add_child(this._recentSection);
        this._gridHeading = new St.Label({text: _('All emojis'), style_class: 'winv-emoji-heading'});
        scrollBody.add_child(this._gridHeading);
        this._gridContainer = new St.BoxLayout({
            ...boxOrientation(), style_class: 'winv-emoji-grid-wrapper', x_expand: true,
        });
        scrollBody.add_child(this._gridContainer);
        this._scrollView.set_child(scrollBody);
        box.add_child(this._scrollView);
        const adjustment = this._scrollView.vadjustment ?? this._scrollView.vscroll.adjustment;
        this._adjustment = adjustment;
        this._scrollNotifyId = adjustment.connect('notify::value', () => {
            if (this._destroyed) return;
            if (adjustment.page_size > 0 &&
                adjustment.value + adjustment.page_size >= adjustment.upper - 80)
                this._appendPage();
        });

        this.actor = box;

        return box;
    }

    _buildCategoryBar() {
        const allBtn = this._makeCategoryButton(null, 'grid');
        allBtn.checked = this._category === null;
        this._catBar.add_child(allBtn);
        this._catAll = allBtn;

        this._catButtons = {};
        const cats = [...new Set(this._all.map(e => e.category))];
        for (const cat of cats) {
            const iconName = CATEGORY_ICONS[cat] || 'asterisk';
            const btn = this._makeCategoryButton(cat, iconName);
            this._catBar.add_child(btn);
            this._catButtons[cat] = btn;
            btn.checked = this._category === cat;
        }
    }

    _makeCategoryButton(category, iconName) {
        const btn = new St.Button({
            style_class: 'winv-category-btn',
            can_focus: true,
            toggle_mode: true,
            child: winvIcon(iconName, 18),
            accessible_name: category ? (CATEGORY_LABELS[category] ? _(CATEGORY_LABELS[category]) : category) : _('All emojis'),
        });
        btn.connect('clicked', () => {
            if (this._destroyed) return;
            this._category = category;
            this._catAll.checked = (category === null);
            for (const [c, b] of Object.entries(this._catButtons))
                b.checked = (c === category);
            // Set _query first so clearing searchEntry is a single _populate().
            this._query = '';
            if (this.searchEntry && this.searchEntry.get_text() !== '')
                this.searchEntry.set_text('');
            this._populate();
        });
        return btn;
    }

    _visibleEmojis() {
        const q = normalizeSearch(this._query.trim());
        if (!q) {
            return this._category
                ? this._all.filter(e => e.category === this._category)
                : this._all;
        }
        const tokens = q.split(/\s+/).filter(Boolean);
        const cleanTokens = tokens.map(t => t.replace(/\ufe0f/g, ''));
        return this._all.filter(e => {
            const kws = e.normalizedKeywords ??= (e.keywords ?? e.lowerKeywords ?? []).map(normalizeSearch);
            const ch = e._cleanChar ??= e.char.replace(/\ufe0f/g, '');
            return tokens.every((t, i) => ch.includes(cleanTokens[i]) || kws.some(k => k.includes(t)));
        });
    }

    _populate() {
        if (this._destroyed || !this._gridContainer) return;
        this._populated = true;
        this._grid = null;
        this._visible = [];
        this._rendered = 0;
        this._gridContainer.destroy_all_children();
        const visible = this._visibleEmojis();
        this._gridHeading.text = this._query.trim() ? _('Results')
            : (this._category ? (CATEGORY_LABELS[this._category] ? _(CATEGORY_LABELS[this._category]) : this._category) : _('All emojis'));
        this._recentSection.visible = !this._query.trim() && !this._category &&
            this.extension.recentEmojis.length > 0;
        if (!visible.length) {
            this._gridContainer.add_child(new St.Label({
                text: _('No emojis found'),
                style_class: 'winv-empty-hint',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            return;
        }

        // Match the Mac's flat seven-column grid. Render more on scroll instead
        // of permanently hiding everything after the old 70/140-item limits.
        this._visible = visible;
        this._rendered = 0;
        this._grid = new St.Widget({
            layout_manager: new Clutter.GridLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                row_spacing: 4 * St.ThemeContext.get_for_stage(global.stage).scale_factor,
                column_spacing: 4 * St.ThemeContext.get_for_stage(global.stage).scale_factor,
            }),
            style_class: 'winv-emoji-grid', x_expand: true,
        });
        this._gridContainer.add_child(this._grid);
        this._appendPage();
        if (this._adjustment) this._adjustment.value = 0;
    }

    _appendPage() {
        if (this._destroyed || !this._grid || !this._visible) return;
        const end = Math.min(this._rendered + 70, this._visible.length);
        for (let i = this._rendered; i < end; i++) {
            const cell = new EmojiCell(this._visible[i]);
            cell.connect('selected', (_c, e) => this._onSelected(e));
            this._grid.layout_manager.attach(cell, i % EMOJI_GRID_COLUMNS,
                Math.floor(i / EMOJI_GRID_COLUMNS), 1, 1);
        }
        this._rendered = end;
    }

    _onSelected(emoji) {
        if (this._destroyed || !this.extension) return;
        // Track as recent BEFORE closing (so the row updates on next open too).
        this.extension.pushRecentEmoji(emoji);
        // GNOME reality: the PopupMenu modal grab prevents reliable paste into
        // the focused app while open. So we close the picker first (which
        // restores keyboard focus to the target app), then commit text — same
        // pattern clipboard-indicator uses. commitEmoji() handles the timing.
        this.extension.commitEmoji(emoji.char, () => this.onClosed?.());
    }

    _refreshRecent() {
        if (this._destroyed || !this._recentRow || !this.extension) return;
        this._recentRow.destroy_all_children();
        const recent = this.extension.recentEmojis;
        this._recentSection.visible = recent.length > 0 && !this._query.trim() && !this._category;
        if (!recent.length) {
            this._recentRow.visible = false;
            this._recentScroll.visible = false;
            return;
        }
        this._recentRow.visible = true;
        this._recentScroll.visible = true;
        for (const emoji of recent) {
            const cell = new EmojiCell(emoji);
            cell.connect('selected', (_c, e) => this._onSelected(e));
            this._recentRow.add_child(cell);
        }
    }

    setData(data) {
        if (this._destroyed) return;
        this._all = data || [];
        for (const emoji of this._all) {
            emoji.normalizedKeywords ??= (emoji.keywords ?? emoji.lowerKeywords ?? []).map(normalizeSearch);
            emoji._cleanChar ??= emoji.char.replace(/\ufe0f/g, '');
        }
        if (this._catBar) {
            this._catBar.destroy_all_children();
            this._buildCategoryBar();
        }
        if (this._gridContainer) {
            if (this.actor?.visible) {
                this._populate();
            } else {
                this._populated = false;
            }
        }
    }

    setQuery(query) {
        if (this._destroyed) return;
        const next = query ?? '';
        if (next === this._query && this._populated) return;
        this._query = next;
        this._populate();
    }

    refresh({ resetQuery = false } = {}) {
        if (this._destroyed) return;
        const queryChanged = resetQuery && this._query !== '';
        if (resetQuery) this._query = '';
        if (!this._populated || queryChanged) {
            this._populate();
        } else if (this._adjustment) {
            this._adjustment.value = 0;
        }
        this._refreshRecent();
    }

    refreshRecent() { this._refreshRecent(); }

    destroy() {
        this._destroyed = true;
        this._populated = false;
        if (this._scrollNotifyId && this._adjustment)
            this._adjustment.disconnect(this._scrollNotifyId);
        this._scrollNotifyId = 0;
        this._adjustment = null;
        this.actor?.destroy();
        this.actor = null;
        this._all = [];
        this._visible = [];
        this._catButtons = {};
        this._catAll = null;
        this._grid = null;
        this._gridContainer = null;
        this._catBar = null;
        this._catScroll = null;
        this._recentSection = null;
        this._recentRow = null;
        this._recentScroll = null;
        this._gridHeading = null;
        this._scrollView = null;
        this.searchEntry = null;
        this.extension = null;
        this.settings = null;
        this.onClosed = null;
        this.makeDraggable = null;
    }
}
