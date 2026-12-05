// Clipboard and Favorites share the same reference-style cards and actions.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import GdkPixbuf from 'gi://GdkPixbuf';
import Cogl from 'gi://Cogl';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {gettext as _, ngettext} from './i18n.js';
import {DialogManager} from './confirmDialog.js';
import {winvIcon} from './icons.js';
import {boxOrientation, closePopupMenu} from './compat.js';

function relativeTime(timestamp) {
    const elapsed = Math.max(0, Date.now() - timestamp);
    if (elapsed < 60_000) return _('just now');
    if (elapsed < 3_600_000) {
        const n = Math.floor(elapsed / 60_000);
        return ngettext('%d min', '%d mins', n).replace('%d', String(n));
    }
    if (elapsed < 86_400_000) {
        const n = Math.floor(elapsed / 3_600_000);
        return ngettext('%d hr', '%d hrs', n).replace('%d', String(n));
    }
    const n = Math.floor(elapsed / 86_400_000);
    return ngettext('%d day', '%d days', n).replace('%d', String(n));
}

const HistoryRow = GObject.registerClass({
    GTypeName: 'WinVHistoryRow',
    Signals: {
        'selected': {param_types: [GObject.TYPE_JSOBJECT]},
        'toggle-pin': {param_types: [GObject.TYPE_JSOBJECT]},
        'deleted': {param_types: [GObject.TYPE_JSOBJECT]},
    },
}, class HistoryRow extends St.BoxLayout {
    _init(entry, menuManager, highlighted, thumbnailCache = null) {
        super._init({
            style_class: `winv-card ${entry.isImage() ? 'winv-image-card' : 'winv-text-card'}`,
            ...boxOrientation(false), x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.START,
        });
        this.entry = entry;
        this._menuManager = menuManager;
        this._thumbnailCache = thumbnailCache;
        this._destroyed = false;
        this._highlighted = !!highlighted;
        this._favoriteState = entry.isFavorite();
        this._thumbScale = null;
        this._pendingThumbScale = null;
        this._thumbCancellable = null;
        if (this._highlighted) this.add_style_pseudo_class('selected');

        const body = new St.BoxLayout({...boxOrientation(), style_class: 'winv-card-body', x_expand: true});
        if (entry.isImage()) {
            this._thumbnail = new St.Widget({
                width: 90, height: 124, style_class: 'winv-card-image',
                x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START,
            });
            body.add_child(this._thumbnail);
            this._loadThumbnail();
        } else {
            const preview = new St.Label({
                text: entry.getPreviewText(),
                style_class: 'winv-card-text', x_expand: true,
                x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.START,
            });
            preview.clutter_text.set_line_wrap(true);
            preview.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            preview.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            body.add_child(preview);
        }
        body.add_child(new St.Widget({y_expand: true}));
        this._timeLabel = new St.Label({
            text: relativeTime(entry.getTimestamp()), style_class: 'winv-card-time',
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.END,
        });
        body.add_child(this._timeLabel);
        this._selectBtn = new St.Button({
            style_class: 'winv-card-select', child: body, can_focus: true,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
            accessible_name: entry.isImage() ? _('Paste image') : _('Paste text'),
        });
        this._selectBtn.connect('clicked', () => this.emit('selected', entry));
        this._selectBtn.connect('key-focus-in', () => this.add_style_pseudo_class('focus'));
        this._selectBtn.connect('key-focus-out', () => this.remove_style_pseudo_class('focus'));
        this.add_child(this._selectBtn);

        // Siblings of the selection button, so an action cannot also paste.
        this._moreBtn = new St.Button({
            style_class: 'winv-card-more', child: winvIcon('more', 14),
            can_focus: true, accessible_name: _('Item options'),
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
        });
        this._moreBtn.connect('clicked', () => this._openActions());
        const actions = new St.BoxLayout({...boxOrientation(), style_class: 'winv-card-actions', y_expand: true});
        actions.add_child(this._moreBtn);
        actions.add_child(new St.Widget({y_expand: true}));
        this._pinBtn = new St.Button({
            style_class: 'winv-card-pin', child: winvIcon(this._favoriteState ? 'pin-filled' : 'pin', 16),
            can_focus: true, checked: this._favoriteState,
            accessible_name: this._favoriteState ? _('Unpin item') : _('Pin item'),
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
        });
        this._pinBtn.connect('clicked', () => this.emit('toggle-pin', entry));
        actions.add_child(this._pinBtn);
        this.add_child(actions);
        this.connect('destroy', () => {
            this._destroyed = true;
            this._thumbCancellable?.cancel();
            this._thumbCancellable = null;
            this._pendingThumbScale = null;
            this._actionsMenu?.destroy();
            this._actionsMenu = null;
            this._pinMenuItem = null;
            this._delMenuItem = null;
            this._thumbnailCache = null;
            this._menuManager = null;
        });
    }

    update(highlighted) {
        if (this._destroyed) return;
        const nextHighlighted = !!highlighted;
        if (nextHighlighted !== this._highlighted) {
            this._highlighted = nextHighlighted;
            if (nextHighlighted) this.add_style_pseudo_class('selected');
            else this.remove_style_pseudo_class('selected');
        }
        const nextTime = relativeTime(this.entry.getTimestamp());
        if (this._timeLabel && this._timeLabel.text !== nextTime)
            this._timeLabel.text = nextTime;

        const fav = this.entry.isFavorite();
        if (fav !== this._favoriteState) {
            this._favoriteState = fav;
            this._pinBtn.checked = fav;
            this._pinBtn.accessible_name = fav ? _('Unpin item') : _('Pin item');
            this._pinBtn.set_child(winvIcon(fav ? 'pin-filled' : 'pin', 16));
            if (this._pinMenuItem)
                this._pinMenuItem.label.text = fav ? _('Unpin item') : _('Pin item');
        }
        if (this.entry.isImage()) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const activeScale = this._pendingThumbScale ?? this._thumbScale;
            if (activeScale !== scale) this._loadThumbnail();
        }
    }

    _loadThumbnail() {
        if (this._destroyed || !this._thumbnail) return;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const activeScale = this._pendingThumbScale ?? this._thumbScale;
        if (activeScale === scale) return;
        this._thumbCancellable?.cancel();
        this._thumbCancellable = null;
        this._pendingThumbScale = null;
        const cacheKey = `${this.entry.hash()}@${scale}`;
        const cached = this._thumbnailCache?.get(cacheKey);
        if (cached) {
            this._thumbScale = scale;
            this._thumbnail.set_content(cached.content);
            this._thumbnail.set_size(cached.width, cached.height);
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._thumbCancellable = cancellable;
        this._pendingThumbScale = scale;
        const stream = Gio.MemoryInputStream.new_from_bytes(this.entry.asBytes());
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 124 * scale, 124 * scale,
            true, cancellable, (_source, result) => {
                try {
                    let pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(result);
                    if (this._destroyed || cancellable.is_cancelled() || !this._thumbnail) return;
                    if (!pixbuf.get_has_alpha()) pixbuf = pixbuf.add_alpha(false, 0, 0, 0);
                    const width = pixbuf.get_width(), height = pixbuf.get_height();
                    const image = St.ImageContent.new_with_preferred_size(width, height);
                    if (image.set_data.length >= 6) {
                        image.set_bytes(global.stage.context.get_backend().get_cogl_context(),
                            pixbuf.read_pixel_bytes(), Cogl.PixelFormat.RGBA_8888,
                            width, height, pixbuf.get_rowstride());
                    } else {
                        image.set_data(pixbuf.get_pixels(), Cogl.PixelFormat.RGBA_8888,
                            width, height, pixbuf.get_rowstride());
                    }
                    this._thumbnailCache?.set(cacheKey, { content: image, width, height });
                    this._thumbScale = scale;
                    this._thumbnail.set_content(image);
                    this._thumbnail.set_size(width, height);
                } catch (error) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn('WinV thumbnail:', error);
                } finally {
                    if (this._thumbCancellable === cancellable) {
                        this._thumbCancellable = null;
                        this._pendingThumbScale = null;
                    }
                    try { stream.close(null); } catch (_) {}
                }
            });
    }

    _openActions() {
        if (this._destroyed || !this._menuManager) return;
        if (!this._actionsMenu) {
            const menu = this._actionsMenu = new PopupMenu.PopupMenu(this._moreBtn, 0, St.Side.TOP);
            menu.setSourceAlignment(0);
            menu.actor.add_style_class_name('winv-actions-popover');
            menu.box.add_style_class_name('winv-actions-menu');
            Main.uiGroup.add_child(menu.actor);
            menu.actor.hide();
            this._menuManager.addMenu(menu);
            this._pinMenuItem = new PopupMenu.PopupMenuItem(
                this.entry.isFavorite() ? _('Unpin item') : _('Pin item'));
            this._pinMenuItem.connect('activate', () => {
                closePopupMenu(menu);
                this.emit('toggle-pin', this.entry);
            });
            menu.addMenuItem(this._pinMenuItem);
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._delMenuItem = new PopupMenu.PopupMenuItem(_('Delete from history'));
            this._delMenuItem.connect('activate', () => {
                closePopupMenu(menu);
                this.emit('deleted', this.entry);
            });
            menu.addMenuItem(this._delMenuItem);
        }
        this._actionsMenu.toggle();
    }

    closeActions() { closePopupMenu(this._actionsMenu); }
});

export class ClipboardView {
    constructor({manager, settings, extension, onClosed}) {
        Object.assign(this, {manager, settings, extension, onClosed});
        this._onlyFavorites = false;
        this._query = '';
        this._rows = new Map();
        this._thumbnailCache = new Map();
        this._dialogs = new DialogManager();
        this._actionsManager = null;
        this._destroyed = false;
        this._needsRefresh = false;
        this._disconnectManager = manager.connect(() => {
            if (this._destroyed) return;
            if (!this.actor?.mapped) {
                this._needsRefresh = true;
                return;
            }
            if (this._refreshId) return;
            this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._refreshId = null;
                if (this._destroyed) return GLib.SOURCE_REMOVE;
                if (this.actor?.mapped) this._rebuildRows();
                else this._needsRefresh = true;
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    build() {
        const box = new St.BoxLayout({...boxOrientation(), y_expand: true, x_expand: true});
        this._actionsManager = new PopupMenu.PopupMenuManager(box);
        const toolbar = new St.BoxLayout({style_class: 'winv-clipboard-toolbar'});
        this._heading = new St.Label({
            text: _('Clipboard'), style_class: 'winv-section-title',
            x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        toolbar.add_child(this._heading);
        const clear = new St.Button({
            label: _('Clear all'), style_class: 'winv-clear-all', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        clear.connect('clicked', () => this._confirmClear());
        toolbar.add_child(clear);
        box.add_child(toolbar);
        this._scrollView = new St.ScrollView({
            style_class: 'winv-history-scroll', overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true, y_expand: true,
        });
        this._list = new St.BoxLayout({...boxOrientation(), style_class: 'winv-history-section', x_expand: true});
        this._scrollView.set_child(this._list);
        box.add_child(this._scrollView);
        this._empty = new St.BoxLayout({
            ...boxOrientation(), style_class: 'winv-empty', y_expand: true,
            y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER,
        });
        this._emptyIcon = new St.Bin({child: winvIcon('clipboard', 32), style_class: 'winv-empty-icon'});
        this._empty.add_child(this._emptyIcon);
        this._emptyTitle = new St.Label({style_class: 'winv-empty-title', x_align: Clutter.ActorAlign.CENTER});
        this._empty.add_child(this._emptyTitle);
        this._emptyHint = new St.Label({style_class: 'winv-empty-hint', x_align: Clutter.ActorAlign.CENTER});
        this._empty.add_child(this._emptyHint);
        box.add_child(this._empty);
        this.actor = box;
        this._rebuildRows();
        return box;
    }

    showTab({onlyFavorites = false, query = ''} = {}) {
        if (this._destroyed) return;
        this._onlyFavorites = onlyFavorites;
        this._query = query || '';
        if (this._heading)
            this._heading.text = onlyFavorites ? _('Pinned') : _('Clipboard');
        if (this._needsRefresh) this._rebuildRows();
        else this._applyFilter();
    }

    setOnlyFavorites(value) {
        this.showTab({onlyFavorites: value, query: this._query});
    }

    setFilter(query) { this._query = query || ''; this._applyFilter(); }
    markStale() { if (!this._destroyed) this._needsRefresh = true; }
    refresh({onlyIfNeeded = false} = {}) {
        if (onlyIfNeeded && !this._needsRefresh) return;
        this._rebuildRows();
    }

    _rebuildRows() {
        if (this._destroyed || !this._list) return;
        this._needsRefresh = false;
        this.closeActions();
        const entries = this.manager.entries;
        const activeEntries = new Set(entries);
        const activeImageHashes = new Set();
        for (const entry of entries) {
            if (entry.isImage()) activeImageHashes.add(entry.hash());
        }
        for (const key of [...this._thumbnailCache.keys()]) {
            const hash = key.slice(0, key.indexOf('@'));
            if (!activeImageHashes.has(hash))
                this._thumbnailCache.delete(key);
        }
        for (const [entry, row] of [...this._rows.entries()]) {
            if (!activeEntries.has(entry)) {
                this._rows.delete(entry);
                this._list.remove_child(row);
                row.destroy();
            }
        }
        const firstEntry = entries[0] ?? null;
        entries.forEach((entry, index) => {
            let row = this._rows.get(entry);
            if (row) {
                row.update(entry === firstEntry);
                if (this._list.get_child_at_index(index) !== row)
                    this._list.set_child_at_index(row, index);
            } else {
                row = new HistoryRow(entry, this._actionsManager, entry === firstEntry, this._thumbnailCache);
                row.connect('selected', (_row, item) => this._onSelected(item));
                row.connect('toggle-pin', (_row, item) => this.manager.toggleFavorite(item));
                row.connect('deleted', (_row, item) => this.manager.deleteEntry(item));
                this._list.insert_child_at_index(row, index);
                this._rows.set(entry, row);
            }
        });
        this._applyFilter();
    }

    _applyFilter() {
        if (this._destroyed || !this._scrollView) return;
        const query = (this._query || '').trim().toLowerCase();
        let visible = 0;
        for (const [entry, row] of this._rows) {
            row.visible = (!this._onlyFavorites || entry.isFavorite()) &&
                (!query || entry.getLowerStringValue().includes(query));
            if (row.visible) visible++;
        }
        this._scrollView.visible = visible > 0;
        this._empty.visible = visible === 0;
        this._emptyTitle.text = this._onlyFavorites ? _('No pinned items') : _('Nothing copied yet');
        this._emptyHint.text = this._onlyFavorites
            ? _('Use the pin button to save items here.') : _('Copy something and it will appear here.');
    }

    _onSelected(entry) {
        if (this._destroyed) return;
        try {
            this.closeActions();
            this.manager.selectItem(entry);
            if (!this._destroyed) this.extension._closeAndPaste(this.onClosed);
        } catch (error) { console.error('WinV select:', error); }
    }

    _confirmClear() {
        if (this._destroyed) return;
        const clear = () => this.manager.clearAll()
            .then(() => { if (!this._destroyed) this._rebuildRows(); })
            .catch(error => console.error('WinV clear:', error));
        if (this.settings.get_boolean('confirm-clear')) {
            this.onClosed();
            this._dialogs.open(_('Clear history?'), _('All unpinned items will be removed.'),
                _('Clear'), _('Cancel'), clear);
        } else { clear(); }
    }

    closeActions() { for (const row of this._rows.values()) row.closeActions(); }

    destroy() {
        this._destroyed = true;
        this.closeActions();
        if (this._refreshId) GLib.source_remove(this._refreshId);
        this._refreshId = null;
        this._disconnectManager?.();
        this._disconnectManager = null;
        this._dialogs.destroy();
        this.actor?.destroy();
        this._rows.clear();
        this._thumbnailCache.clear();
        this._actionsManager = null;
        this._list = null;
        this._scrollView = null;
        this._empty = null;
        this._emptyIcon = null;
        this._emptyTitle = null;
        this._emptyHint = null;
        this._heading = null;
        this.actor = null;
        this.manager = null;
        this.settings = null;
        this.extension = null;
        this.onClosed = null;
    }
}
