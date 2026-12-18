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

# The change list comes from the real app's src/whats_new.h, so the preview and the app say the same facts.
import json as _json
_h = (root / 'src' / 'whats_new.h').read_text(encoding='utf-8')
_build = re.search(r'kBuild = "([^"]+)"', _h).group(1)
_body = _h.split('kChanges =', 1)[1].split(';\n', 1)[0]
_text = ''.join(bytes(m, 'utf-8').decode('unicode_escape') for m in re.findall(r'"((?:[^"\\]|\\.)*)"', _body))
_mock = (prev / 'mock.js').read_text(encoding='utf-8').replace('__WHATS_NEW_BUILD__', _json.dumps(_build)).replace('__WHATS_NEW_TEXT__', _json.dumps(_text))
(prev / '_mock_built.js').write_text(_mock, encoding='utf-8')

for name, src in (('lib.js', web / 'lib.js'), ('orb.js', web / 'orb.js'), ('look.js', web / 'look.js'), ('app.js', web / 'app.js')):
    tag = '<script src="/static/%s"></script>' % name
    if tag not in html:
        sys.exit('missing script tag for ' + name)
    html = html.replace(tag, (script(prev / '_mock_built.js') + '\n' if name == 'lib.js' else '') + script(src))
if '/static/' in html:
    sys.exit('a /static/ reference is left in the page')
# Planned features that are only in the preview (not in the app yet): the update thread's silent checking and wake-ups.
wake_css = (prev / 'wake.css').read_text(encoding='utf-8')
wake_html = (prev / 'wake.html').read_text(encoding='utf-8')
wake_js = (prev / 'wake.js').read_text(encoding='utf-8')
section = ('<section class="modal-sec"><h3>Threads: silent checking and wake-ups</h3>'
           '<p class="muted">Aether checks each thread\'s result quietly and wakes itself every 30 minutes. A planned feature: try it here first.</p>'
           '<button id="pv-open-wake" class="btn ghost" type="button">Open the preview</button></section>\n    ')
marker = '<section class="modal-sec" id="connectors-sec">'
if marker not in html:
    sys.exit('settings marker not found')
html = html.replace(marker, section + marker, 1)
modal = ('<div id="pv-wake-modal" hidden style="position:fixed;inset:0;z-index:100000;background:rgba(2,8,14,.82);overflow:auto">'
         '<div id="pvw" style="max-width:1100px;margin:0 auto;padding:18px 14px 50px;background:none"><button id="pv-close-wake" type="button" class="btn" style="margin-bottom:10px">Close the preview</button>'
         + wake_html + '</div></div>')
glue = ('document.getElementById("pv-open-wake").addEventListener("click",function(){document.getElementById("pv-wake-modal").hidden=false;});'
        'document.getElementById("pv-close-wake").addEventListener("click",function(){document.getElementById("pv-wake-modal").hidden=true;});')
extra = '<style>\n' + wake_css + '\n#pvw{min-height:0}\n</style>\n' + modal + '\n<script>\n' + wake_js + '\n' + glue + '\n</script>\n'
html = html.replace('</body>', extra + '</body>', 1)
out = prev / 'aether-preview.html'
out.write_text(html, encoding='utf-8')
print('wrote', out, len(html), 'bytes')
