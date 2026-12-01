#!/usr/bin/env python3
"""Regenerate po/winv.pot from the sources and merge it into every po/*.po.

Sources: gettext calls in *.js (_, ngettext, N_), the metadata.json
description and the GSettings schema summaries. New messages are added to the
catalogs untranslated; obsolete ones are dropped. Requires python3-babel.

Usage: python3 scripts/update-translations.py
"""
import json
import pathlib
import xml.etree.ElementTree as ET

from babel.messages.catalog import Catalog
from babel.messages.extract import extract_from_file
from babel.messages.pofile import read_po, write_po

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCHEMA = 'schemas/org.gnome.shell.extensions.winv.gschema.xml'
KEYWORDS = {'_': None, 'N_': None, 'ngettext': (1, 2)}


def build_template():
    template = Catalog(project='winv', version='1.1.0', copyright_holder='Peterson047',
                       charset='utf-8', fuzzy=False)
    for source in sorted(ROOT.glob('*.js')):
        for lineno, message, comments, _context in extract_from_file(
                'javascript', source, keywords=KEYWORDS):
            template.add(message, locations=[(source.name, lineno)], auto_comments=comments)

    metadata = json.loads((ROOT / 'metadata.json').read_text(encoding='utf-8'))
    template.add(metadata['description'], locations=[('metadata.json', 4)])

    schema = ET.fromstring((ROOT / SCHEMA).read_text(encoding='utf-8'))
    for summary in schema.iter('summary'):
        template.add(summary.text, locations=[(SCHEMA, None)])
    return template


def main():
    template = build_template()
    with (ROOT / 'po/winv.pot').open('wb') as handle:
        write_po(handle, template, width=120, omit_header=False)

    for po_path in sorted((ROOT / 'po').glob('*.po')):
        locale = po_path.stem
        with po_path.open('rb') as handle:
            catalog = read_po(handle, locale=locale)
        catalog.update(template, no_fuzzy_matching=True)
        catalog.obsolete.clear()
        with po_path.open('wb') as handle:
            write_po(handle, catalog, width=120)
        missing = [m.id for m in catalog if m.id and not (all(m.string) if m.pluralizable else m.string)]
        print(f'{po_path.relative_to(ROOT)}: {len(missing)} untranslated')
        for msgid in missing:
            print(f'    {msgid!r}')


if __name__ == '__main__':
    main()
