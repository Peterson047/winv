// Confirmation dialog built on the shell's ModalDialog.
// Used for "Clear all" and shortcut conflict approval.
//
// ModalDialog manages its own modal grab + lightbox, so we don't need to.

import St from 'gi://St';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {boxOrientation} from './compat.js';

export const ConfirmDialog = GObject.registerClass({
    GTypeName: 'WinVConfirmDialog',
}, class ConfirmDialog extends ModalDialog.ModalDialog {
    _init(title, desc, okLabel, cancelLabel, callback, onCancel = null) {
        super._init({ styleClass: 'winv-confirm-dialog' });
        this._responded = false;
        this._winvActionTaken = false;

        const messageBox = new St.BoxLayout({
            ...boxOrientation(),
            x_expand: true,
            y_expand: true,
        });
        this.contentLayout.add_child(messageBox);

        this._titleLabel = new St.Label({
            style_class: 'winv-dialog-title',
            x_align: Clutter.ActorAlign.FILL,
            x_expand: true,
            text: title,
        });
        this._titleLabel.clutter_text.line_wrap = true;
        this._titleLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        messageBox.add_child(this._titleLabel);

        this._descScroll = new St.ScrollView({
            style_class: 'winv-dialog-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        const descBox = new St.BoxLayout({
            ...boxOrientation(),
            style_class: 'winv-dialog-desc-box',
            x_expand: true,
        });
        this._descLabel = new St.Label({
            style_class: 'winv-dialog-desc',
            x_align: Clutter.ActorAlign.FILL,
            x_expand: true,
            text: desc,
        });
        this._descLabel.clutter_text.line_wrap = true;
        this._descLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._descLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        descBox.add_child(this._descLabel);
        this._descScroll.set_child(descBox);
        messageBox.add_child(this._descScroll);

        this.setButtons([
            {
                label: cancelLabel,
                action: () => {
                    if (this._responded) return;
                    this._responded = true;
                    this._winvActionTaken = true;
                    this.close();
                    onCancel?.();
                },
                key: Clutter.KEY_Escape,
            },
            {
                label: okLabel,
                action: () => {
                    if (this._responded) return;
                    this._responded = true;
                    this._winvActionTaken = true;
                    this.close();
                    callback();
                },
            },
        ]);
        [this.cancelButton, this.okButton] = this.buttonLayout.get_children();
    }

    setDescription(desc) {
        if (!this._descLabel || this._descLabel.text === desc)
            return;
        this._descLabel.set_text(desc);
        this._descLabel.queue_relayout();
        this._descScroll?.queue_relayout();
        this.contentLayout.queue_relayout();
        this.dialogLayout?.queue_relayout();
    }
});

// Tiny manager so only one confirm dialog is ever on screen.
export class DialogManager {
    #open = null;

    open(title, message, okLabel, cancelLabel, callback) {
        if (this.#open) return;
        const dlg = new ConfirmDialog(title, message, okLabel, cancelLabel, callback);
        this.#open = dlg;
        dlg.connect('closed', () => {
            if (this.#open === dlg) {
                this.#open = null;
                // ModalDialog destroys itself after emitting closed.
            }
        });
        if (!dlg.open()) {
            if (this.#open === dlg)
                this.#open = null;
            dlg.destroy();
        }
    }

    destroy() {
        // Null the reference BEFORE destroying so the async 'closed' handler
        // (emitted after the fade animation) becomes a no-op instead of calling
        // destroy() on an already-disposed dialog ("object has been disposed").
        if (this.#open) {
            const dlg = this.#open;
            this.#open = null;
            dlg.destroy();
        }
    }
}
