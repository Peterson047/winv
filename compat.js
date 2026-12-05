// GNOME Shell APIs that differ across the supported releases.
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';

// orientation arrived in GNOME 48; vertical was removed in GNOME 51.
export function boxOrientation(vertical = true) {
    if ('orientation' in St.BoxLayout.prototype) {
        return {orientation: vertical
            ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL};
    }
    return {vertical};
}

// PopupMenu.close() changed its argument from an enum to an object in 51.
export function closePopupMenu(menu) {
    menu?.close(Number.parseInt(Config.PACKAGE_VERSION, 10) >= 51
        ? {animate: false} : PopupAnimation.NONE);
}
