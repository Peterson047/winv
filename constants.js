// Centralized constants & GSettings key names for WinV.
// Keep every pref key string here so prefs.js and extension.js never drift apart.

export const SCHEMA_ID = 'org.gnome.shell.extensions.winv';

export const Prefs = {
    // keybindings
    CLIPBOARD_KEYBINDING:  'clipboard-keybinding',
    EMOJI_KEYBINDING:      'emoji-keybinding',
    ENABLE_KEYBINDINGS:    'enable-keybindings',
    SHORTCUT_CONFLICT_APPROVALS: 'shortcut-conflict-approvals',
    // behaviour
    HISTORY_SIZE:          'history-size',
    CACHE_IMAGES:          'cache-images',
    PASTE_ON_SELECT:       'paste-on-select',
    MOVE_ITEM_FIRST:       'move-item-first',
    CONFIRM_CLEAR:         'confirm-clear',
    STRIP_TEXT:            'strip-text',
    OPEN_AT_CURSOR:        'open-at-cursor',
    // interface
    LANGUAGE:              'language',
};

// Clipboard mimetypes probed in order; first non-empty wins.
// Mirrors the proven order used by Clipboard Indicator on GNOME 50.
export const CLIPBOARD_MIMETYPES = [
    // Like the Mac version, preserve an image when the owner also offers text.
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/jpg',
    'image/svg+xml',
    'text/plain;charset=utf-8',
    'UTF8_STRING',
    'text/plain',
    'STRING',
];

// Map GNOME legacy text mimetypes to the canonical one we store.
export const MIMETYPE_NORMALIZE = {
    'UTF8_STRING': 'text/plain;charset=utf-8',
    'STRING': 'text/plain;charset=utf-8',
};

// Normalize text for diacritic-insensitive multilingual search (en/pt_BR/es).
export const normalizeSearch = text =>
    (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// GNOME's native schema that owns toggle-message-tray ('<Super>v' by default).
// We free up any of our clipboard shortcut that collides with it so our popup
// actually wins the Super+V grab, and restore the original value on disable.
export const SHELL_KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';
export const MESSAGE_TRAY_KEY = 'toggle-message-tray';

// IBus ships its own emoji panel on '<Super>.' (period) by default — the same
// key we want for the emoji picker. Strip it (and restore on disable). The
// schema may be absent on systems without IBus; the resolver handles that.
export const IBUS_EMOJI_SCHEMA = 'org.freedesktop.ibus.panel.emoji';
export const IBUS_EMOJI_KEY = 'hotkey';

// Logical dimensions follow the supplied Mac screenshots (2x backing scale).
export const POPUP_WIDTH = 330;
export const POPUP_MAX_HEIGHT = 450;
export const EMOJI_GRID_COLUMNS = 7;
