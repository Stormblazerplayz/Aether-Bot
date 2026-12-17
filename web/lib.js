/* Aether shared helpers. The page loads this file, and the Node tests load it too.
 * renderMarkdown escapes every character of the reply first, and only then adds the few
 * tags it knows about. A reply cannot inject markup, scripts or unsafe links.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AetherLib = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NUL = '\u0000';

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Only web and mail links become links. Anything else stays plain text.
  function safeHref(url) {
    const value = String(url).trim();
    if (/^https?:\/\/[^\s<>"'`]+$/i.test(value) || /^mailto:[^\s<>"'`]+$/i.test(value)) {
      return value;
    }
    return null;
  }

  function linkHtml(href, label) {
    return '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer">' +
      escapeHtml(label) + '</a>';
  }

  // The link part of a match: sentence punctuation, emphasis marks and unpaired closing
  // brackets at the end belong to the text around it.
  function trimLink(match) {
    const count = (s, c) => s.split(c).length - 1;
    let url = match;
    for (;;) {
      const last = url.slice(-1);
      if ('.,;:!?*~'.indexOf(last) !== -1 ||
          (last === ')' && count(url, ')') > count(url, '(')) ||
          (last === ']' && count(url, ']') > count(url, '['))) {
        url = url.slice(0, -1);
      } else {
        return url;
      }
    }
  }

  function inline(raw) {
    const holders = [];
    const hold = (html) => {
      holders.push(html);
      return NUL + (holders.length - 1) + NUL;
    };
    let text = String(raw).split(NUL).join('');

    // Code spans first: nothing inside them is formatted.
    text = text.replace(/`([^`\n]+)`/g, (_, code) => hold('<code>' + escapeHtml(code) + '</code>'));

    // [label](url), where the url may hold one level of brackets, as Wikipedia's do.
    text = text.replace(/\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, label, url) => {
      const href = safeHref(url);
      return href ? hold(linkHtml(href, label)) : hold(escapeHtml(label));
    });

    // Bare web links. Punctuation at the end of a sentence is not part of the link.
    text = text.replace(/https?:\/\/[^\s<>"'`\u0000]+/gi, (match) => {
      const url = trimLink(match);
      const trail = match.slice(url.length);
      if (!safeHref(url)) {
        return match;
      }
      return hold(linkHtml(url, url)) + trail;  // still plain text: escaped and styled below
    });

    text = escapeHtml(text);
    // The marks must touch the words, so "2 * 3 * 4" stays as written.
    text = text.replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__(?!\s)([^_\n]+?)(?<!\s)__/g, '<strong>$1</strong>');
    text = text.replace(/~~(?!\s)([^~\n]+?)(?<!\s)~~/g, '<del>$1</del>');
    text = text.replace(/(^|[^*\w])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![*\w])/g, '$1<em>$2</em>');
    text = text.replace(/(^|[^\w])_(?![\s_])([^_\n]+?)(?<![\s_])_(?!\w)/g, '$1<em>$2</em>');
    return text.replace(/\u0000(\d+)\u0000/g, (_, index) => holders[Number(index)]);
  }

  function codeBlock(lang, code, closed) {
    const label = lang ? escapeHtml(lang) : 'code';
    return '<div class="codeblock' + (closed ? '' : ' open') + '">' +
      '<div class="codehead"><span class="lang">' + label + '</span>' +
      '<button type="button" class="copy-code">Copy</button></div>' +
      '<pre><code>' + escapeHtml(code) + '</code></pre></div>';
  }

  function isTableSeparator(line) {
    return line.indexOf('|') !== -1 && line.indexOf('-') !== -1 &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);
  }

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) {
      s = s.slice(1);
    }
    if (s.endsWith('|') && !s.endsWith('\\|')) {
      s = s.slice(0, -1);
    }
    return s.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
  }

  function tableHtml(header, align, rows) {
    const cell = (tag, text, idx) => {
      const cls = align[idx] ? ' class="al-' + align[idx] + '"' : '';
      return '<' + tag + cls + '>' + inline(text) + '</' + tag + '>';
    };
    const head = '<thead><tr>' + header.map((h, idx) => cell('th', h, idx)).join('') + '</tr></thead>';
    const body = '<tbody>' + rows.map((row) =>
      '<tr>' + header.map((_, idx) => cell('td', row[idx] || '', idx)).join('') + '</tr>'
    ).join('') + '</tbody>';
    return '<div class="tablewrap"><table>' + head + body + '</table></div>';
  }

  const ITEM_RE = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const CLOSE_FENCE_RE = /^ *(`{3,}|~{3,})\s*$/;
  const MAX_QUOTE_DEPTH = 8;

  // An opening code fence, possibly indented under a list item. A backtick fence's label
  // cannot hold a backtick, so "```x```" on one line stays inline.
  function openFence(line) {
    const match = /^( *)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match || (match[2][0] === '`' && match[3].indexOf('`') !== -1)) return null;
    return { indent: match[1].length, marker: match[2], lang: (/^\s*([\w+#.\-]*)/.exec(match[3]) || ['', ''])[1] };
  }

  function startsBlock(lines, i) {
    const line = lines[i];
    return openFence(line) !== null ||
      /^ {0,3}#{1,6}\s+/.test(line) ||
      /^ {0,3}>/.test(line) ||
      ITEM_RE.test(line) ||
      /^ {0,3}([-*_])( *\1){2,} *$/.test(line) ||
      (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparator(lines[i + 1]));
  }

  function buildList(items) {
    let pos = 0;
    function level(indent) {
      const first = items[pos];
      const tag = first.ordered ? 'ol' : 'ul';
      // A numbered list that carries on after a code block keeps its number.
      let html = '<' + tag + (first.ordered && first.number !== 1 ? ' start="' + first.number + '"' : '') + '>';
      while (pos < items.length && items[pos].indent >= indent &&
             !(items[pos].indent === indent && items[pos].ordered !== first.ordered)) {
        const item = items[pos];
        pos++;
        html += '<li>' + inline(item.text).replace(/\n/g, '<br>');
        while (pos < items.length && items[pos].indent > indent) {
          html += level(items[pos].indent);
        }
        html += '</li>';
      }
      return html + '</' + tag + '>';
    }
    let out = '';
    while (pos < items.length) {
      out += level(items[pos].indent);
    }
    return out;
  }

  function parseList(lines, start) {
    const items = [];
    let i = start;
    let last = null;
    while (i < lines.length) {
      const line = lines[i];
      const match = ITEM_RE.exec(line);
      if (match) {
        items.push({ indent: match[1].length, ordered: /\d/.test(match[2]), number: parseInt(match[2], 10), text: match[3] });
        last = items[items.length - 1];
        i++;
        continue;
      }
      if (line.trim() === '') {
        // A blank line keeps a loose list going only if another item follows it.
        let j = i;
        while (j < lines.length && lines[j].trim() === '') {
          j++;
        }
        if (j < lines.length && ITEM_RE.test(lines[j])) {
          i = j;
          continue;
        }
        break;
      }
      if (last && /^\s{2,}\S/.test(line) && !openFence(line)) {
        last.text += '\n' + line.trim();
        i++;
        continue;
      }
      break;
    }
    return { html: buildList(items), next: i };
  }

  function renderMarkdown(source, quoteDepth) {
    const depth = quoteDepth || 0;
    const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      if (line.trim() === '') {
        i++;
        continue;
      }

      const fence = openFence(line);
      if (fence) {
        const body = [];
        const indent = new RegExp('^ {0,' + fence.indent + '}');
        let closed = false;
        i++;
        while (i < lines.length) {
          const current = lines[i];
          const close = CLOSE_FENCE_RE.exec(current);
          if (close && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
            closed = true;
            i++;
            break;
          }
          body.push(current.replace(indent, ''));
          i++;
        }
        out.push(codeBlock(fence.lang, body.join('\n'), closed));
        continue;
      }

      // A closing run of # counts only after a space, so "# C#" keeps its #.
      const heading = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
      if (heading) {
        const level = heading[1].length === 1 ? 2 : heading[1].length === 2 ? 3 : 4;
        out.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
        i++;
        continue;
      }

      if (/^ {0,3}([-*_])( *\1){2,} *$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      if (/^ {0,3}>/.test(line) && depth < MAX_QUOTE_DEPTH) {
        const quoted = [];
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
          quoted.push(lines[i].replace(/^ {0,3}> ?/, ''));
          i++;
        }
        out.push('<blockquote>' + renderMarkdown(quoted.join('\n'), depth + 1) + '</blockquote>');
        continue;
      }

      if (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const header = splitRow(line);
        const align = splitRow(lines[i + 1]).map((cell) => {
          if (/^:-+:$/.test(cell)) return 'center';
          if (/^-+:$/.test(cell)) return 'right';
          if (/^:-+$/.test(cell)) return 'left';
          return '';
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() !== '' && lines[i].indexOf('|') !== -1) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        out.push(tableHtml(header, align, rows));
        continue;
      }

      if (ITEM_RE.test(line)) {
        const list = parseList(lines, i);
        out.push(list.html);
        i = list.next;
        continue;
      }

      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines, i)) {
        para.push(lines[i]);
        i++;
      }
      out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    return out.join('\n');
  }

  // Splits a streamed body into lines of JSON. Each line is one event.
  function createLineParser(onLine) {
    let buffer = '';
    return {
      push(chunk) {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index !== -1) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          if (line.trim()) {
            onLine(JSON.parse(line));
          }
          index = buffer.indexOf('\n');
        }
      },
      end() {
        const rest = buffer.trim();
        buffer = '';
        if (rest) {
          onLine(JSON.parse(rest));
        }
      },
    };
  }

  // A tidy name for a model file or Ollama tag, for the picker and the side list. Keeps the real id for a tooltip.
  // "hf.co/LiquidAI/LFM3-Omni-2B-GGUF:LFM3-Omni-2B-Q4_K_M.gguf" -> { name: "LFM3 Omni 2B", quant: "Q4" }
  function cleanModelName(raw) {
    let text = String(raw || '').trim();
    if (!text) return { name: '', quant: '' };
    if (text.indexOf('/') !== -1) text = text.slice(text.lastIndexOf('/') + 1);   // drop hf.co/org/
    const parts = text.split(':');
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      text = /\.gguf$/i.test(last) ? last : parts.join(' ');                      // repo:file.gguf, or name:size
    }
    text = text.replace(/\.gguf$/i, '');
    let quant = '';
    const q = text.match(/[-_. ](I?Q\d(?:_[A-Z0-9]+)*|F16|F32|BF16)$/i);
    if (q) {
      quant = (q[1].match(/^(I?Q\d|F16|F32|BF16)/i)[1]).toUpperCase();
      text = text.slice(0, q.index);
    }
    // Words that only repeat what the list already says.
    text = text.replace(/[-_. ]GGUF$/i, '').replace(/[-_. ](Instruct|Chat|It)$/i, '');
    const words = text.replace(/([A-Za-z])(\d+\.\d)/g, '$1 $2').split(/[-_\s]+/).filter(Boolean);
    const seen = [];
    for (let w of words) {
      if (/^\d+(\.\d+)?[bkm]$/i.test(w)) w = w.toUpperCase();                      // 7b -> 7B
      else if (/^[a-z]/.test(w)) w = w[0].toUpperCase() + w.slice(1);              // qwen -> Qwen
      if (/^(GGUF|Instruct|Chat)$/i.test(w) && seen.length) continue;
      seen.push(w);
    }
    return { name: seen.join(' ') || String(raw), quant };
  }

  return { escapeHtml, safeHref, renderMarkdown, createLineParser, cleanModelName };
});
