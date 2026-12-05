"""Real GTK/Wayland target for the isolated Shell integration test."""
import json
from pathlib import Path
import sys
import struct
import zlib
import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Gdk', '4.0')
from gi.repository import Gdk, GLib, Gtk

root = Path(sys.argv[1])
app = Gtk.Application(application_id='dev.winv.IntegrationTarget')
last_command = None


def activate(application):
    window = Gtk.ApplicationWindow(application=application, title='WinV integration target')
    view = Gtk.TextView()
    buffer = view.get_buffer()
    window.set_child(view)
    window.set_default_size(600, 350)
    window.present()
    view.grab_focus()
    clipboard = window.get_display().get_clipboard()

    def report():
        start, end = buffer.get_bounds()
        temporary = root / 'target.json.tmp'
        temporary.write_text(json.dumps({'text': buffer.get_text(start, end, True), 'ack': last_command}))
        temporary.replace(root / 'target.json')

    buffer.connect('changed', lambda *_: report())

    def poll():
        global last_command
        request = root / 'command.json'
        if not request.exists():
            return True
        command = json.loads(request.read_text())
        if command['id'] == last_command:
            return True
        action = command['action']
        if action == 'copy':
            clipboard.set_content(Gdk.ContentProvider.new_for_value(command['text']))
        elif action == 'image':
            def chunk(kind, contents):
                return struct.pack('!I', len(contents)) + kind + contents + struct.pack('!I', zlib.crc32(kind + contents))
            png = b'\x89PNG\r\n\x1a\n'
            png += chunk(b'IHDR', struct.pack('!2I5B', 16, 16, 8, 2, 0, 0, 0))
            png += chunk(b'IDAT', zlib.compress((b'\0' + b'\xff\x80\0' * 16) * 16))
            png += chunk(b'IEND', b'')
            reference = root / 'reference.png'
            clipboard.set_content(Gdk.ContentProvider.new_for_bytes('image/png', GLib.Bytes.new(reference.read_bytes() if reference.exists() else png)))
        elif action == 'reset':
            buffer.set_text('')
            view.grab_focus()
        elif action == 'quit':
            application.quit()
            return False
        last_command = command['id']
        report()
        return True

    GLib.timeout_add(30, poll)
    report()


app.connect('activate', activate)
app.run([sys.argv[0]])
