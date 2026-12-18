#!/usr/bin/env python3
"""Builds preview/aether-preview.html: the whole Aether page (web/) plus a pretend server (preview/mock.js) in ONE file.

    python3 tools/build_preview.py            # writes preview/aether-preview.html
"""
import pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent.parent
web, prev = root / 'web', root / 'preview'
html = (web / 'index.html').read_text(encoding='utf-8')
html = html.replace('__TOKEN__', 'preview')
html = html.replace('<title>Aether</title>', '<title>Aether (preview)</title>\n<meta name="claude:search" content="A working preview of the Aether chat app: chat, voice call bar, tasks panel, sounds and settings, all running against a pretend server so new features can be tried before they go into the real Windows app. Dark teal assistant chat UI.">')
css = (web / 'styles.css').read_text(encoding='utf-8')
html = html.replace('<link rel="stylesheet" href="/static/styles.css">', '<style>\n' + css + '\n</style>')

def script(path):
    text = path.read_text(encoding='utf-8')
    if '</script' in text.lower():
        sys.exit('refusing: </script> inside ' + path.name)
    return '<script>\n' + text + '\n</script>'

for name, src in (('lib.js', web / 'lib.js'), ('orb.js', web / 'orb.js'), ('app.js', web / 'app.js')):
    tag = '<script src="/static/%s"></script>' % name
    if tag not in html:
        sys.exit('missing script tag for ' + name)
    html = html.replace(tag, (script(prev / 'mock.js') + '\n' if name == 'lib.js' else '') + script(src))
if '/static/' in html:
    sys.exit('a /static/ reference is left in the page')
out = prev / 'aether-preview.html'
out.write_text(html, encoding='utf-8')
print('wrote', out, len(html), 'bytes')
