// A small, bundled symbolic set keeps the Mac reference's shapes consistent
// across distributions. St recolors these SVGs using the button's CSS color.
import Gio from 'gi://Gio';
import St from 'gi://St';
const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const cache = new Map();
const ICON_NAME_RE = /^[a-z0-9-]+$/;

export function winvIcon(name, size = 20) {
    if (typeof name !== 'string' || !ICON_NAME_RE.test(name))
        throw new Error(`WinV: invalid icon name: ${String(name)}`);
    if (!cache.has(name))
        cache.set(name, new Gio.FileIcon({file: directory.get_child(`${name}-symbolic.svg`)}));
    return new St.Icon({gicon: cache.get(name), icon_size: size});
}

export function clearIconCache() {
    cache.clear();
}
