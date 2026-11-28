// Integration and security tests using real GJS/Gio and an isolated XDG_CACHE_HOME.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ClipboardEntry, Registry, trimHistory} from '../registry.js';

function check(condition, message) {
    if (!condition) throw new Error(message);
}

async function checkRejects(promiseOrFn, message) {
    let rejected = false;
    try {
        const p = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
        await p;
    } catch (_e) {
        rejected = true;
    }
    check(rejected, message);
}

function checkThrows(fn, message) {
    let threw = false;
    try {
        fn();
    } catch (_e) {
        threw = true;
    }
    check(threw, message);
}

function runSync(argv) {
    const [ok, stdout, stderr, status] = GLib.spawn_sync(
        null,
        argv,
        null,
        GLib.SpawnFlags.SEARCH_PATH,
        null,
    );
    const errText = stderr ? new TextDecoder().decode(stderr) : '';
    const outText = stdout ? new TextDecoder().decode(stdout) : '';
    check(ok && GLib.spawn_check_wait_status(status), `Command failed (${argv.join(' ')}): ${errText || outText}`);
}

if (ARGV.includes('--parent-symlink')) {
    const settings = {get_boolean: () => true, get_int: () => 50};
    const parentSymReg = new Registry({settings, uuid: 'winv-parent-symlink-test'});
    let rejected = false;
    try {
        await parentSymReg.ensureDir();
    } catch (_e) {
        rejected = true;
    }
    if (!rejected) throw new Error('ensureDir succeeded under symlinked XDG_CACHE_HOME');
    imports.system.exit(0);
}

const MAX_PAYLOAD_SIZE = 10 * 1024 * 1024;
const settings = {get_boolean: () => true, get_int: () => 50};
const registry = new Registry({settings, uuid: 'winv-registry-test'});

// 1. Round-trip, Unicode, pins, tags, images, concurrent saves, cleanup, recent emojis, basic path checks, corrupt backup
const text = new ClipboardEntry('text/plain;charset=utf-8', 'Olá 👋\nlinha 2', true);
const image = new ClipboardEntry('image/png', new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
text.setTag('snippet');
await registry.write([text, image]);
let loaded = await registry.read();
check(loaded.length === 2, 'Text and image must survive save/load');
check(loaded[0].getStringValue() === text.getStringValue(), 'Unicode text changed');
check(loaded[0].isFavorite() && loaded[0].getTag() === 'snippet', 'Pin/tag lost');
check(loaded[0].getTimestamp() === text.getTimestamp(), 'Timestamp lost');
check(loaded[1].hash() === image.hash(), 'Image bytes changed');
check(loaded[1].asBytes().get_size() > 0, 'Image restored empty');

const newest = new ClipboardEntry('text/plain', 'newest');
const live = [text, image];
const first = registry.write(live);
live.splice(0, live.length, newest);
const second = registry.write(live);
await Promise.all([first, second]);
loaded = await registry.read();
check(loaded.length === 1 && loaded[0].equals(newest), 'Concurrent save lost latest history');
check(!Gio.File.new_for_path(registry.imageFilePath(image)).query_exists(null), 'Orphan image not cleaned');
await registry.write([image]);
loaded = await registry.read();
check(loaded.length === 1 && loaded[0].equals(image), 'Re-added image lost after cleanup');

await registry.writeRecentEmojis([{char: '👋', keywords: ['hello'], category: 'Smileys & Body'}]);
check((await registry.readRecentEmojis())[0].char === '👋', 'Recent emoji did not persist');
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: '/etc/passwd'}, registry.CACHE_DIR) === null,
    'Image path escaped cache');
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: `${registry.CACHE_DIR}-other/${image.hash()}`}, registry.CACHE_DIR) === null,
    'Sibling path accepted');
check(await ClipboardEntry.fromJSON({mimetype: 'text/plain', contents: 123}, registry.CACHE_DIR) === null,
    'Malformed entry accepted');

for (const corrupt of ['{broken', '{}']) {
    await registry.write([image]);
    GLib.file_set_contents(registry.REGISTRY_PATH, corrupt);
    check((await registry.read()).length === 0, 'Corrupt history not isolated');
    const dir = Gio.File.new_for_path(registry.CACHE_DIR).enumerate_children('standard::name,unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    let backupMode = null;
    let info;
    while ((info = dir.next_file(null))) {
        if (info.get_name().startsWith('registry.txt.corrupt-')) {
            backupMode = info.get_attribute_uint32('unix::mode') & 0o777;
        }
    }
    dir.close(null);
    check(backupMode !== null, 'Corrupt history was not backed up');
    check(backupMode === 0o600, `Corrupt backup mode expected 0600, got ${backupMode.toString(8)}`);
    await registry.write([text]);
    check(Gio.File.new_for_path(registry.imageFilePath(image)).query_exists(null),
        'Cleanup deleted an image needed by the corrupt history backup');
    check((await registry.read()).length === 1, 'Could not recover after corrupt history');
}

// 2. UUID & path traversal / hash mismatch rejection
for (const badUuid of ['', '.', '..', '../escape', 'sub/dir', 'a/../b']) {
    checkThrows(() => new Registry({settings, uuid: badUuid}), `Accepted invalid UUID: ${JSON.stringify(badUuid)}`);
}
const validHex64 = 'a'.repeat(64);
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: `${registry.CACHE_DIR}/../other/${validHex64}`}, registry.CACHE_DIR) === null,
    'Image traversal path accepted');
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: `${registry.CACHE_DIR}/not-a-64-hex-hash`}, registry.CACHE_DIR) === null,
    'Non-SHA256 image filename accepted');

// Image blob whose SHA-256 bytes do not match its filename hash
const mismatchPath = `${registry.CACHE_DIR}/${validHex64}`;
GLib.file_set_contents(mismatchPath, 'tampered-bytes');
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: mismatchPath}, registry.CACHE_DIR) === null,
    'Image blob with mismatched SHA-256 hash accepted');
GLib.unlink(mismatchPath);

// 3. Cache directory 0700 creation & permission repair
const permUuid = 'winv-perm-test';
const permReg = new Registry({settings, uuid: permUuid});
await permReg.ensureDir();
let permInfo = Gio.File.new_for_path(permReg.CACHE_DIR).query_info('unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
check((permInfo.get_attribute_uint32('unix::mode') & 0o777) === 0o700, 'New CACHE_DIR did not have 0700 mode');

const repairUuid = 'winv-repair-test';
const repairDir = `${GLib.get_user_cache_dir()}/${repairUuid}`;
GLib.mkdir_with_parents(repairDir, 0o755);
runSync(['chmod', '0755', repairDir]);
const repairReg = new Registry({settings, uuid: repairUuid});
await repairReg.ensureDir();
permInfo = Gio.File.new_for_path(repairReg.CACHE_DIR).query_info('unix::mode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
check((permInfo.get_attribute_uint32('unix::mode') & 0o777) === 0o700, 'Permissive CACHE_DIR was not repaired to 0700');

// 4. Symlink rejection (CACHE_DIR, parent XDG_CACHE_HOME, registry.txt, image blob, recent_emojis.json)
const symUuid = 'winv-symlink-cache-test';
const symRealDir = `${GLib.get_user_cache_dir()}/winv-symlink-real-dir`;
const symCacheDir = `${GLib.get_user_cache_dir()}/${symUuid}`;
GLib.mkdir_with_parents(symRealDir, 0o700);
runSync(['ln', '-s', symRealDir, symCacheDir]);
const symReg = new Registry({settings, uuid: symUuid});
check((await symReg.read()).length === 0, 'Symlinked CACHE_DIR did not return empty');
await checkRejects(() => symReg.write([newest]), 'Write succeeded on symlinked CACHE_DIR');
await checkRejects(() => symReg.ensureDir(), 'ensureDir succeeded on symlinked CACHE_DIR');

// Symlinked registry.txt pointing to canary file
const canaryUuid = 'winv-symlink-regfile-test';
const canaryReg = new Registry({settings, uuid: canaryUuid});
await canaryReg.ensureDir();
const canaryPath = `${GLib.get_user_cache_dir()}/canary-secret.txt`;
GLib.file_set_contents(canaryPath, 'DO_NOT_TOUCH');
runSync(['ln', '-s', canaryPath, canaryReg.REGISTRY_PATH]);
check((await canaryReg.read()).length === 0, 'Symlinked registry.txt returned entries');
await checkRejects(() => canaryReg.write([newest]), 'Write overwrote symlinked registry.txt');
check(new TextDecoder().decode(GLib.file_get_contents(canaryPath)[1]) === 'DO_NOT_TOUCH', 'Canary modified through symlink');

// Symlinked image blob & symlinked recent_emojis.json
const realBlob = `${GLib.get_user_cache_dir()}/real-blob.png`;
const blobBytes = new Uint8Array([137, 80, 78, 71, 9, 8, 7]);
GLib.file_set_contents(realBlob, blobBytes);
const blobEntry = new ClipboardEntry('image/png', blobBytes);
const symBlobPath = canaryReg.imageFilePath(blobEntry);
runSync(['ln', '-s', realBlob, symBlobPath]);
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: symBlobPath}, canaryReg.CACHE_DIR) === null,
    'Symlinked image blob accepted');
const realRecent = `${GLib.get_user_cache_dir()}/real-recent.json`;
GLib.file_set_contents(realRecent, JSON.stringify([{char: '😀', keywords: ['grin'], category: 'Smileys & Body'}]));
runSync(['ln', '-s', realRecent, `${canaryReg.CACHE_DIR}/recent_emojis.json`]);
check((await canaryReg.readRecentEmojis()).length === 0, 'Symlinked recent_emojis.json accepted');

// Symlinked XDG_CACHE_HOME parent dir (fresh process because GLib caches g_get_user_cache_dir once)
const prevXdgCache = GLib.getenv('XDG_CACHE_HOME');
const symParentReal = `${prevXdgCache}/parent-real`;
const symParentLink = `${prevXdgCache}/parent-link`;
GLib.mkdir_with_parents(symParentReal, 0o700);
runSync(['ln', '-s', symParentReal, symParentLink]);
const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_PIPE});
launcher.setenv('XDG_CACHE_HOME', symParentLink, true);
const selfPath = Gio.File.new_for_uri(import.meta.url).get_path();
const proc = launcher.spawnv(['gjs', '-m', selfPath, '--parent-symlink']);
const [, , stderrBytes] = proc.communicate_utf8(null, null);
check(proc.get_successful(), `ensureDir succeeded under symlinked XDG_CACHE_HOME: ${stderrBytes ?? ''}`);

// 5. FIFO (non-regular file) non-blocking rejection
const fifoUuid = 'winv-fifo-test';
const fifoReg = new Registry({settings, uuid: fifoUuid});
await fifoReg.ensureDir();
const fifoImagePath = `${fifoReg.CACHE_DIR}/${'b'.repeat(64)}`;
runSync(['mkfifo', fifoImagePath]);
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: fifoImagePath}, fifoReg.CACHE_DIR) === null,
    'FIFO image blob accepted');
runSync(['mkfifo', fifoReg.REGISTRY_PATH]);
check((await fifoReg.read()).length === 0, 'FIFO registry.txt accepted');
await checkRejects(() => fifoReg.write([newest]), 'Write succeeded after FIFO registry.txt rejection');
const fifoRecentPath = `${fifoReg.CACHE_DIR}/recent_emojis.json`;
runSync(['mkfifo', fifoRecentPath]);
check((await fifoReg.readRecentEmojis()).length === 0, 'FIFO recent_emojis.json accepted');

// 6. >10 MiB (MAX_PAYLOAD_SIZE) rejection (image blob, ASCII text, multi-byte UTF-8 text, oversized registry.txt)
const bigUuid = 'winv-oversize-test';
const bigReg = new Registry({settings, uuid: bigUuid});
await bigReg.ensureDir();
const bigBlobPath = `${bigReg.CACHE_DIR}/${'c'.repeat(64)}`;
GLib.file_set_contents(bigBlobPath, new Uint8Array(MAX_PAYLOAD_SIZE + 1));
check(await ClipboardEntry.fromJSON({mimetype: 'image/png', contents: bigBlobPath}, bigReg.CACHE_DIR) === null,
    '>10 MiB image blob accepted');
GLib.unlink(bigBlobPath);

check(await ClipboardEntry.fromJSON({mimetype: 'text/plain', contents: 'a'.repeat(MAX_PAYLOAD_SIZE + 1)}, bigReg.CACHE_DIR) === null,
    '>10 MiB ASCII text accepted');
// 3,500,000 * '👋' => 7,000,000 UTF-16 code units (<= 10 MiB), 14,000,000 UTF-8 bytes (> 10 MiB)
check(await ClipboardEntry.fromJSON({mimetype: 'text/plain', contents: '👋'.repeat(3_500_000)}, bigReg.CACHE_DIR) === null,
    '>10 MiB UTF-8 byte-length text accepted');

GLib.file_set_contents(bigReg.REGISTRY_PATH, new Uint8Array(MAX_PAYLOAD_SIZE + 1));
check((await bigReg.read()).length === 0, 'Oversized registry.txt returned entries');
const bigEnum = Gio.File.new_for_path(bigReg.CACHE_DIR).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
let foundOversizeBackup = false;
let bigInfo;
while ((bigInfo = bigEnum.next_file(null))) {
    if (bigInfo.get_name().startsWith('registry.txt.corrupt-')) foundOversizeBackup = true;
}
bigEnum.close(null);
check(!foundOversizeBackup, 'Oversized registry.txt should not create corrupt backup');
await checkRejects(() => bigReg.write([newest]), 'Write succeeded after oversized registry.txt marked non-writable');

// 7. Tag type validation
for (const badTag of [123, ['a'], '', null, undefined, {x: 1}]) {
    const parsed = await ClipboardEntry.fromJSON({mimetype: 'text/plain', contents: 'hello', tag: badTag}, registry.CACHE_DIR);
    check(parsed !== null && !parsed.getTag(), `Invalid tag persisted: ${JSON.stringify(badTag)}`);
}
const goodTagEntry = await ClipboardEntry.fromJSON({mimetype: 'text/plain', contents: 'hello', tag: 'work'}, registry.CACHE_DIR);
check(goodTagEntry.getTag() === 'work', 'Valid string tag lost');
goodTagEntry.setTag(123);
check(goodTagEntry.getTag() === null, 'setTag(123) did not coerce to null');
goodTagEntry.setTag('');
check(goodTagEntry.getTag() === null, 'setTag("") did not coerce to null');
goodTagEntry.setTag('pinned');
check(goodTagEntry.getTag() === 'pinned', 'setTag("pinned") failed');

// 8. getPreviewText() bounds, multi-MB O(1), surrogate safety, and cache invalidation
const preview500 = new ClipboardEntry('text/plain', 'x'.repeat(500));
check(preview500.getPreviewText().length === 240, 'Default preview length must be 240');
const previewMultiMb = new ClipboardEntry('text/plain', 'z'.repeat(2 * 1024 * 1024));
check(previewMultiMb.getPreviewText(240).length === 240, 'Multi-MB preview length incorrect');
const previewSurrogate = new ClipboardEntry('text/plain', '👋'.repeat(300));
const p10 = previewSurrogate.getPreviewText(10);
check(p10 === '👋'.repeat(10) && Array.from(p10).length === 10, 'Surrogate-pair preview split or wrong count');
const p5 = previewSurrogate.getPreviewText(5);
check(p5 === '👋'.repeat(5) && Array.from(p5).length === 5, 'getPreviewText(5) did not invalidate cached maxChars');

// 9. History cap <= 1000 (MAX_HISTORY_SIZE) & trimHistory favorite preservation
const capUuid = 'winv-cap-test';
const capSettings = {get_boolean: () => true, get_int: () => 5000};
const capReg = new Registry({settings: capSettings, uuid: capUuid});
const manyEntries = [];
for (let i = 0; i < 1050; i++) {
    manyEntries.push(new ClipboardEntry('text/plain', `item-${i}`, false));
}
manyEntries.push(new ClipboardEntry('text/plain', 'fav-old-1', true));
manyEntries.push(new ClipboardEntry('text/plain', 'fav-old-2', true));
await capReg.write(manyEntries);
const capped = await capReg.read();
check(capped.length === 1002, `Expected 1000 non-favorites + 2 favorites = 1002, got ${capped.length}`);
check(capped.some(e => e.getStringValue() === 'fav-old-1') && capped.some(e => e.getStringValue() === 'fav-old-2'),
    'Favorites dropped during >1000 history clamp');
check(capped[0].getStringValue() === 'item-0' && !capped.some(e => e.getStringValue() === 'item-1049'),
    'Oldest non-favorites were not dropped first');

const negSettings = {get_boolean: () => true, get_int: () => -5};
const negReg = new Registry({settings: negSettings, uuid: capUuid});
const negCapped = await negReg.read();
check(negCapped.length === 2 && negCapped.every(e => e.isFavorite()),
    `Negative history-size should clamp non-favorites to 0 while keeping favorites, got ${negCapped.length}`);

// Direct trimHistory sanity check
const directEntries = [
    new ClipboardEntry('text/plain', 'a', false),
    new ClipboardEntry('text/plain', 'b', true),
    new ClipboardEntry('text/plain', 'c', false),
];
const dropped = trimHistory(directEntries, 1);
check(dropped.length === 1 && dropped[0].getStringValue() === 'c' && directEntries.length === 2,
    'trimHistory failed to preserve favorites and drop oldest non-favorite');

// 10. Gio.Cancellable cancellation
const cancelled = new Gio.Cancellable();
cancelled.cancel();
check((await capReg.read(cancelled)).length === 0, 'Pre-cancelled read() did not return []');
await capReg.writeRecentEmojis([{char: '😀', keywords: ['smile'], category: 'Smileys & Body'}]);
check((await capReg.readRecentEmojis(cancelled)).length === 0, 'Pre-cancelled readRecentEmojis() did not return []');

console.log('PASS: registry round trip, security bounds, symlinks, FIFOs, >10 MiB caps, tags, O(1) preview, <=1000 clamp, cancellable');
