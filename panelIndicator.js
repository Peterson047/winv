// Top-bar indicator AND popup host for WinV.
//
// This is the single component that owns the menu. It extends PanelMenu.Button
// (which gives us `this.menu`, a PopupMenu.PopupMenu) and builds the clipboard
// + emoji UI inside it. PopupMenu manages the modal grab, keyboard focus, Esc,
// and click-outside-to-close automatically — that's why we use it instead of a
// hand-rolled St.Widget popup (which kept breaking the grab state).
//
// Opening at the cursor (Windows-style) uses a 1x1 invisible _cursorActor
// moved to the clamped target position and set as the menu's sourceActor right
// before opening, while locking BoxPointer's arrow side to St.Side.TOP so
// BoxPointer never double-flips the popup upward when near the bottom edge.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { POPUP_WIDTH, POPUP_MAX_HEIGHT } from './constants.js';
import { WinvContent } from './winvView.js';
import { closePopupMenu } from './compat.js';

export const WinVIndicator = GObject.registerClass({
    GTypeName: 'WinVIndicator',
}, class WinVIndicator extends PanelMenu.Button {
    _init(onActivate) {
        // 0.5 = center-aligned; nameText for a11y. dontCreateMenu=false (default).
        super._init(0.5, 'WinV');
        // Both the GNOME 50 click gesture and older PanelMenu event handlers
        // call toggle(). Route that one entry point through our lazy launcher;
        // a second button-press handler races the native gesture.
        this.menu.toggle = () => onActivate();

        this.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
            style_class: 'system-status-icon',
        }));

        // Invisible 1x1 actor we reposition to the pointer so the PopupMenu
        // (which opens relative to its sourceActor) appears at the cursor.
        this._cursorActor = new Clutter.Actor({ opacity: 0, width: 1, height: 1 });
        Main.uiGroup.add_child(this._cursorActor);

        // Prevent BoxPointer from flipping St.Side.TOP -> St.Side.BOTTOM when
        // anchored to _cursorActor: we already clamp _cursorActor inside the
        // monitor work area, and an extra flip throws the popup hundreds of
        // pixels above a cursor near the bottom edge of the screen.
        const boxPointer = this.menu._boxPointer;
        if (boxPointer && typeof boxPointer._calculateArrowSide === 'function') {
            this._origCalculateArrowSide = boxPointer._calculateArrowSide;
            boxPointer._calculateArrowSide = arrowSide => {
                if (this.menu?.sourceActor === this._cursorActor)
                    return St.Side.TOP;
                return this._origCalculateArrowSide.call(boxPointer, arrowSide);
            };
        }

        // BoxPointer clamps itself to the monitor holding its source actor on
        // every allocation, which would stop a drag at the monitor edge. Our
        // position is already clamped, so apply it verbatim.
        if (boxPointer && typeof boxPointer._reposition === 'function') {
            this._origReposition = boxPointer._reposition;
            boxPointer._reposition = allocationBox => {
                this._origReposition.call(boxPointer, allocationBox);
                if (this.menu?.sourceActor === this._cursorActor && this._popupPosition)
                    allocationBox.set_origin(...this._popupPosition);
            };
        }

        // On close, restore the sourceActor to the button itself so the menu
        // doesn't try to position relative to a stale cursor location next time.
        this._menuOpenStateId = this.menu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen) {
                this.menu.sourceActor = this;
                const focus = global.stage.get_key_focus();
                if (focus && this.menu?.actor?.contains(focus)) global.stage.set_key_focus(null);
            }
        });

        this._content = null;  // built lazily on first open
        this.menu.box.add_style_class_name('winv-popup');
        this.menu.actor.add_style_class_name('winv-boxpointer');
        this.menu.setSourceAlignment(0);
        this.menu._arrowAlignment = 0;
    }

    // Build (or rebuild) the menu contents: header + tab bar + shared search +
    // content area. Called once on first open.
    _ensureContent(context) {
        if (this._content) return;
        const content = new WinvContent(context);
        try {
            content.buildInto(this.menu);
            this._content = content;
        } catch (e) {
            content.destroy();
            this.menu.box.destroy_all_children();
            throw e;
        }
    }

    _placeCursorAnchor(px, py, area, scale, openAtCursor, fallbackW, fallbackH) {
        const [, , natW, natH] = this.menu.actor.get_preferred_size();
        const popupW = natW > 0 ? natW : fallbackW;
        const popupH = natH > 0 ? natH : fallbackH;
        const margin = 8 * scale;

        let targetX, targetY;
        if (openAtCursor) {
            const maxX = Math.max(area.x + margin, area.x + area.width - popupW - margin);
            const maxY = Math.max(area.y + margin, area.y + area.height - popupH - margin);
            targetX = Math.max(area.x + margin, Math.min(px, maxX));
            targetY = Math.max(area.y + margin, Math.min(py, maxY));
        } else {
            targetX = area.x + (area.width - popupW) / 2;
            targetY = area.y + (area.height - popupH) / 2;
        }

        this._setPopupPosition(targetX, targetY);
    }

    _setPopupPosition(x, y) {
        this._popupPosition = [Math.round(x), Math.round(y)];
        // With St.Side.TOP and zero gap/rise, the popup starts right below the 1px-tall anchor.
        this._cursorActor.set_position(this._popupPosition[0], this._popupPosition[1] - 1);
    }

    // Open the menu at the pointer with the given tab selected.
    openAtCursor(tab, context) {
        this._ensureContent(context);
        this._content.switchTab(tab);

        // Fixed size (like Windows 11): both tabs show the same-size window.
        // Constraints go on this.menu.box (the inner St.BoxLayout that holds
        // the menu items), NOT on the BoxPointer — it sizes itself around .bin
        // so actor-level constraints don't propagate.
        const [px, py] = global.get_pointer();
        const monitor = Main.layoutManager.monitors.find(m =>
            px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height)
            ?? Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        this._workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const fixedHeight = Math.min(POPUP_MAX_HEIGHT, this._workArea.height / scale - 16);
        const fixedWidth = Math.min(POPUP_WIDTH, this._workArea.width / scale - 16);
        this.menu.box.set_style(
            `min-width: ${fixedWidth}px; max-width: ${fixedWidth}px;` +
            `min-height: ${fixedHeight}px; max-height: ${fixedHeight}px;`);

        const openAtCursor = context.settings.get_boolean('open-at-cursor');
        const fallbackW = fixedWidth * scale;
        const fallbackH = fixedHeight * scale;

        if (this.menu._boxPointer?.updateArrowSide)
            this.menu._boxPointer.updateArrowSide(St.Side.TOP);

        this._placeCursorAnchor(px, py, this._workArea, scale, openAtCursor, fallbackW, fallbackH);
        this.menu.sourceActor = this._cursorActor;
        this.menu.open();

        // Re-clamp with the exact post-open BoxPointer preferred size (handles
        // first open when theme borders/margins were not yet realized).
        this._placeCursorAnchor(px, py, this._workArea, scale, openAtCursor, fallbackW, fallbackH);
        this.menu._boxPointer?.setPosition(this._cursorActor, 0);
    }

    close() {
        if (this.menu.isOpen) closePopupMenu(this.menu);
    }

    get isOpen() { return this.menu.isOpen; }

    // Tear down the built contents so the next open rebuilds them (used when
    // the interface language changes). The menu itself stays registered.
    resetContent() {
        if (!this._content) return;
        this.close();
        const content = this._content;
        this._content = null;
        content.destroy();
        this.menu.box.destroy_all_children();
    }

    // ---- public API (extension.js must not reach into _content) ----------------

    // Forward emoji data to the content once it has been built. Safe to call
    // before the menu is opened: _content is null until _ensureContent() runs,
    // in which case this is a no-op (the data is re-pushed on next build).
    setEmojiData(data) {
        this._content?.setEmojiData(data);
    }

    refreshRecentEmojis() { this._content?.refreshRecentEmojis(); }

    // Top-left corner of the popup in stage coordinates.
    get position() { return this._popupPosition; }

    // Drag the popup to a stage position. Bounds span every monitor, so it can
    // cross between them or rest half on each, as on Windows. With one monitor
    // this is simply its work area.
    moveTo(x, y) {
        if (!this.isOpen) return;
        const layout = Main.layoutManager;
        const areas = layout.monitors.map(m => layout.getWorkAreaForMonitor(m.index));
        if (!areas.length) return;
        const margin = 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const minX = Math.min(...areas.map(a => a.x)) + margin;
        const minY = Math.min(...areas.map(a => a.y)) + margin;
        const maxX = Math.max(...areas.map(a => a.x + a.width)) - this.menu.actor.width - margin;
        const maxY = Math.max(...areas.map(a => a.y + a.height)) - this.menu.actor.height - margin;
        this._setPopupPosition(
            Math.max(minX, Math.min(x, maxX)),
            Math.max(minY, Math.min(y, maxY))
        );
        this.menu._boxPointer.setPosition(this._cursorActor, 0);
    }

    // Public read access to the active tab, forwarded to the content. Returns
    // undefined before the content is built (extension.js only uses this when
    // the menu is open, so _content is guaranteed to exist there).
    get activeTab() { return this._content?.activeTab; }

    // Switch the active tab of an already-open menu, forwarded to the content.
    // No-op if the content hasn't been built yet.
    switchTab(tabId) { this._content?.switchTab(tabId); }

    destroy() {
        if (this._origCalculateArrowSide && this.menu?._boxPointer) {
            this.menu._boxPointer._calculateArrowSide = this._origCalculateArrowSide;
            this._origCalculateArrowSide = null;
        }
        if (this._origReposition && this.menu?._boxPointer) {
            this.menu._boxPointer._reposition = this._origReposition;
            this._origReposition = null;
        }
        if (this._menuOpenStateId && this.menu) {
            this.menu.disconnect(this._menuOpenStateId);
            this._menuOpenStateId = null;
        }
        if (this._content) { this._content.destroy(); this._content = null; }
        if (this._cursorActor) {
            Main.uiGroup.remove_child(this._cursorActor);
            this._cursorActor.destroy();
            this._cursorActor = null;
        }
        super.destroy();
    }
});
