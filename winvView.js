// Unified WinV content — built into a PopupMenu.PopupMenu (owned by the
// PanelMenu.Button indicator). PopupMenu handles modal grab, keyboard nav,
// Esc, and click-outside; we just lay out widgets directly in menu.box.
//
// We do NOT use PopupBaseMenuItem/ActorMenuItem to wrap our custom widgets,
// because PopupBaseMenuItem injects an ornament icon and a ClickGesture that
// desalign and interfere with our own buttons. Instead we add raw St actors
// straight to menu.box — the same St.BoxLayout the menu uses for its items.
//
// Layout (top to bottom in menu.box):
//   [top bar: WinV Clipboard ............. ⚙ ✕] <- drag handle + actions
//   [navigation: 📋 😀 (•_•) ƒ(x) ♡]           <- 5-tab switcher
//   [search entry]                              <- Emojis / Kaomojis / Symbols tabs
//   [content: active tab view]

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GLib from 'gi://GLib';

import { gettext as _ } from './i18n.js';

import { ClipboardView } from './clipboardView.js';
import { EmojiView } from './emojiView.js';
import { winvIcon } from './icons.js';
import { CharacterView } from './characterView.js';
import { boxOrientation } from './compat.js';

const TAB_CLIPBOARD = 'clipboard';
const TAB_EMOJI = 'emoji';
const TAB_FAVORITES = 'favorites';
const TAB_KAOMOJI = 'kaomoji';
const TAB_SYMBOLS = 'symbols';

const TAB_ICONS = {
    [TAB_CLIPBOARD]: 'clipboard',
    [TAB_EMOJI]: 'smile',
    [TAB_FAVORITES]: 'heart',
    [TAB_KAOMOJI]: 'kaomoji',
};

const SEARCH_DEBOUNCE_MS = 45;

export class WinvContent {
    constructor({ manager, settings, extension, popup, emojiData, onClosed }) {
        this.manager = manager;
        this.settings = settings;
        this.extension = extension;
        this.popup = popup;
        this.onClosed = onClosed;
        this._emojiData = emojiData || [];

        this._activeTab = TAB_CLIPBOARD;
        this._clipboardView = null;
        this._emojiView = null;
        this._characterViews = null;
        this._tabButtons = null;
        this._menu = null;
        this._search = null;
        this._contentBox = null;
        this._dragHandle = null;
        this._settingsButton = null;
        this._menuStateId = 0;
        this._searchTextChangedId = 0;
        this._searchMappedId = 0;
        this._dragPressId = 0;
        this._prefsIdleId = null;
        this._searchTimeoutId = null;
        this._syncingSearch = false;
        this._dragId = null;
        this._dragActor = null;
        this._destroyed = false;
    }

    buildInto(menu) {
        this._menu = menu;

        // ---- Top bar: draggable title + settings/close (right) ----
        const topBar = new St.BoxLayout({
            style_class: 'winv-topbar',
        });
        this._dragHandle = new St.Label({
            text: _('WinV Clipboard'), style_class: 'winv-title',
            x_expand: true, y_align: Clutter.ActorAlign.FILL, reactive: true,
        });
        this._makeDraggable(this._dragHandle);
        topBar.add_child(this._dragHandle);
        this._settingsButton = this._iconButton('settings', () => {
            this.onClosed?.();
            if (this._prefsIdleId) return;
            this._prefsIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._prefsIdleId = null;
                if (!this._destroyed) this.extension?.openPreferences();
                return GLib.SOURCE_REMOVE;
            });
        }, _('Preferences'));
        topBar.add_child(this._settingsButton);
        topBar.add_child(this._iconButton('close', () => this.onClosed?.(), _('Close')));
        menu.box.add_child(topBar);

        const navigation = new St.BoxLayout({style_class: 'winv-navigation'});
        this._tabButtons = new Map();
        for (const [id, label] of [[TAB_CLIPBOARD, _('Clipboard')],
            [TAB_EMOJI, _('Emojis')], [TAB_KAOMOJI, _('Kaomojis')],
            [TAB_SYMBOLS, _('Symbols')], [TAB_FAVORITES, _('Pinned')]]) {
            const button = this._tabButton(id, label);
            this._tabButtons.set(id, button);
            navigation.add_child(button);
        }
        navigation.add_child(new St.Widget({x_expand: true}));
        menu.box.add_child(navigation);

        // ---- Conditional search (Emojis, Kaomojis, and Symbols tabs; Clipboard/Pinned have none) ----
        this._search = new St.Entry({
            style_class: 'winv-search',
            can_focus: true,
            hint_text: _('Search emojis…'),
            track_hover: true,
            x_expand: true,
        });
        this._search.set_primary_icon(winvIcon('search', 16));
        this._searchTextChangedId = this._search.get_clutter_text().connect('text-changed',
            () => this._onSearchChanged());
        this._search.visible = false; // hidden on clipboard/pinned tabs
        menu.box.add_child(this._search);

        // ---- Content area ----
        this._contentBox = new St.BoxLayout({ ...boxOrientation(), x_expand: true, y_expand: true });
        menu.box.add_child(this._contentBox);

        // Instantiate all views once for fast tab switching.
        this._clipboardView = new ClipboardView({
            manager: this.manager,
            settings: this.settings,
            extension: this.extension,
            onClosed: this.onClosed,
        });
        const clipContent = this._clipboardView.build();
        this._contentBox.add_child(clipContent);

        this._emojiView = new EmojiView({
            extension: this.extension,
            settings: this.settings,
            onClosed: this.onClosed,
            searchEntry: this._search,
        });
        // Seed the dataset before build() so the category bar is populated;
        // switchTab(TAB_EMOJI) -> refresh() performs the first grid _populate().
        this._emojiView.setData(this._emojiData);
        const emojiContent = this._emojiView.build();
        this._contentBox.add_child(emojiContent);

        this._characterViews = new Map();
        for (const kind of [TAB_KAOMOJI, TAB_SYMBOLS]) {
            const view = new CharacterView({kind, extension: this.extension, onClosed: this.onClosed});
            this._characterViews.set(kind, view);
            this._contentBox.add_child(view.build());
        }

        // Set initial visibility states
        this._clipboardView.actor.visible = (this._activeTab === TAB_CLIPBOARD);
        this._emojiView.actor.visible = (this._activeTab === TAB_EMOJI);

        // Focus the search shortly after the menu opens on searchable tabs.
        this._menuStateId = menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen) {
                if (this._activeTab === TAB_CLIPBOARD || this._activeTab === TAB_FAVORITES)
                    this._clipboardView?.refresh({ onlyIfNeeded: true });
                this._focusSearch();
            } else {
                this._clipboardView?.closeActions();
                this._clipboardView?.markStale();
                this._cancelDrag();
            }
        });
        this._searchMappedId = this._search.connect('notify::mapped', () => this._focusSearch());
    }

    _iconButton(iconName, onClick, label) {
        const btn = new St.Button({
            style_class: 'winv-header-btn',
            can_focus: true,
            child: winvIcon(iconName, 16), accessible_name: label,
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    // ---- public API (collaborators must not reach into _emojiView/_activeTab) --

    // Update the emoji dataset and re-render. Called by the extension when
    // emoji.json finishes loading asynchronously. Also caches it on this
    // instance so a later buildInto() picks it up. Forwards to the emoji view
    // only if it has been built; otherwise setData is applied during build().
    setEmojiData(data) {
        if (this._destroyed) return;
        this._emojiData = data || [];
        this._emojiView?.setData(this._emojiData);
    }

    refreshRecentEmojis() {
        if (!this._destroyed) this._emojiView?.refreshRecent();
    }

    _focusSearch() {
        if (!this._destroyed && this._menu?.isOpen &&
            this._search?.visible && this._search.mapped)
            this._search.grab_key_focus();
    }

    // Public read access to the currently-active tab so extension.js can
    // implement its open() toggle without reading the private _activeTab.
    get activeTab() { return this._activeTab; }

    _tabButton(tabId, label) {
        const column = new St.BoxLayout({...boxOrientation(), style_class: 'winv-nav-content'});
        column.add_child(tabId === TAB_SYMBOLS
            ? new St.Label({text: 'ƒ(x)', style_class: 'winv-symbol-tab', x_align: Clutter.ActorAlign.CENTER})
            : winvIcon(TAB_ICONS[tabId], 20));
        column.add_child(new St.Widget({style_class: 'winv-nav-underline'}));
        const btn = new St.Button({
            style_class: 'winv-nav-tab', can_focus: true,
            checked: this._activeTab === tabId, accessible_name: label, child: column,
        });
        btn.connect('clicked', () => this.switchTab(tabId));
        return btn;
    }

    _cancelSearchDebounce() {
        if (this._searchTimeoutId) {
            GLib.source_remove(this._searchTimeoutId);
            this._searchTimeoutId = null;
        }
    }

    switchTab(tabId) {
        if (this._destroyed || this._activeTab === tabId) return;

        this._activeTab = tabId;
        for (const [id, button] of this._tabButtons) button.checked = id === tabId;
        this._clipboardView?.closeActions();

        this._cancelSearchDebounce();
        if (this._search.get_text() !== '') {
            this._syncingSearch = true;
            try {
                this._search.set_text('');
            } finally {
                this._syncingSearch = false;
            }
        }
        const showSearch = ![TAB_CLIPBOARD, TAB_FAVORITES].includes(tabId);
        this._search.visible = showSearch;
        this._search.hint_text = tabId === TAB_KAOMOJI ? _('Search kaomojis…')
            : tabId === TAB_SYMBOLS ? _('Search symbols…') : _('Search emojis…');

        if (this._clipboardView) {
            this._clipboardView.actor.visible = !showSearch;
            if (!showSearch)
                this._clipboardView.showTab({onlyFavorites: tabId === TAB_FAVORITES, query: ''});
        }
        if (this._emojiView) {
            this._emojiView.actor.visible = (tabId === TAB_EMOJI);
            if (tabId === TAB_EMOJI)
                this._emojiView.refresh({resetQuery: true});
        }
        for (const [kind, view] of this._characterViews) {
            view.actor.visible = tabId === kind;
            if (tabId === kind) view.setQuery('');
        }
        this._focusSearch();
    }

    _onSearchChanged() {
        if (this._destroyed || this._syncingSearch || !this._search) return;
        this._cancelSearchDebounce();
        const text = this._search.get_text();
        const apply = () => {
            if (this._destroyed) return;
            if (this._activeTab === TAB_EMOJI && this._emojiView) {
                this._emojiView.setQuery(text);
            } else {
                this._characterViews?.get(this._activeTab)?.setQuery(text);
            }
        };
        if (!text.trim()) {
            apply();
            return;
        }
        this._searchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
            this._searchTimeoutId = null;
            apply();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Drag: press on the top bar -> track motion on the stage until release.
    _makeDraggable(actor) {
        if (actor._winvDragWired) return;
        actor._winvDragWired = true;

        this._dragPressId = actor.connect('button-press-event', (_a, event) => {
            if (this._destroyed || event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
            if (!this._menu || !this._menu.isOpen) return Clutter.EVENT_PROPAGATE;
            if (!this.popup?.position) return Clutter.EVENT_PROPAGATE;

            const [startX, startY] = event.get_coords();
            this._cancelDrag();
            this._dragActor = actor;
            actor.add_style_pseudo_class('dragging');
            let lastX = startX, lastY = startY;
            // Keep the grabbed point under the pointer, even after the popup
            // was held back by a screen edge.
            const [popupX, popupY] = this.popup.position;
            const grabX = startX - popupX, grabY = startY - popupY;

            // Read pointer position only while dragging. GNOME 50's modal
            // gesture dispatch does not reliably forward motion/release through
            // stage::captured-event after this press starts the interaction.
            this._dragId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                const [x, y, modifiers] = global.get_pointer();
                if (this._destroyed || !this._menu?.isOpen || !(modifiers & Clutter.ModifierType.BUTTON1_MASK)) {
                    this._dragId = null;
                    this._dragActor?.remove_style_pseudo_class('dragging');
                    this._dragActor = null;
                    return GLib.SOURCE_REMOVE;
                }
                if (x !== lastX || y !== lastY) this.popup?.moveTo(x - grabX, y - grabY);
                lastX = x;
                lastY = y;
                return GLib.SOURCE_CONTINUE;
            });
            return Clutter.EVENT_STOP;
        });
    }

    _cancelDrag() {
        if (this._dragId) {
            GLib.source_remove(this._dragId);
            this._dragId = null;
        }
        this._dragActor?.remove_style_pseudo_class('dragging');
        this._dragActor = null;
    }

    destroy() {
        this._destroyed = true;
        this._cancelSearchDebounce();
        if (this._prefsIdleId) GLib.source_remove(this._prefsIdleId);
        this._prefsIdleId = null;
        if (this._menuStateId && this._menu) this._menu.disconnect(this._menuStateId);
        this._menuStateId = 0;
        if (this._searchTextChangedId && this._search)
            this._search.get_clutter_text()?.disconnect(this._searchTextChangedId);
        this._searchTextChangedId = 0;
        if (this._searchMappedId && this._search)
            this._search.disconnect(this._searchMappedId);
        this._searchMappedId = 0;
        if (this._dragPressId && this._dragHandle)
            this._dragHandle.disconnect(this._dragPressId);
        this._dragPressId = 0;
        this._cancelDrag();
        if (this._clipboardView) { this._clipboardView.destroy(); this._clipboardView = null; }
        if (this._emojiView)     { this._emojiView.destroy();     this._emojiView = null; }
        if (this._characterViews) {
            for (const view of this._characterViews.values()) view.destroy();
            this._characterViews.clear();
            this._characterViews = null;
        }
        this._tabButtons?.clear();
        this._tabButtons = null;
        this._menu = null;
        this._search = null;
        this._contentBox = null;
        this._dragHandle = null;
        this._settingsButton = null;
        this.extension = null;
        this.manager = null;
        this.settings = null;
        this.popup = null;
        this.onClosed = null;
        this._emojiData = [];
    }
}
