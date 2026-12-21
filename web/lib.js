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

  const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac'];
  const VIDEO_EXT = ['mp4', 'm4v', 'webm', 'ogv', 'mov'];

  function inline(raw) {
    const holders = [];
    const hold = (html) => {
      holders.push(html);
      return NUL + (holders.length - 1) + NUL;
    };
    let text = String(raw).split(NUL).join('');

    // Code spans first: nothing inside them is formatted.
    text = text.replace(/`([^`\n]+)`/g, (_, code) => hold('<code>' + escapeHtml(code) + '</code>'));

    // A file Aether sent itself: ![name](/api/uploads/<id>) is a picture, ![name](/api/media/<id>.<ext>) a sound, a video
    // or a file to download. Pictures and files from anywhere else are never loaded; they stay text.
    text = text.replace(/!\[([^\]\n]*)\]\(\/api\/(uploads|media)\/([0-9a-f]{32})(?:\.([A-Za-z0-9]{1,8}))?\)/g, (_, alt, folder, id, ext) => {
      const name = escapeHtml(alt);
      if (folder === 'uploads' && !ext) return hold('<img class="reply-img" data-upload="' + id + '" alt="' + name + '">');
      if (folder !== 'media' || !ext) return hold(name);
      const e = ext.toLowerCase();
      const file = id + '.' + e;
      if (AUDIO_EXT.indexOf(e) !== -1) return hold('<audio class="reply-audio" data-media="' + file + '" controls preload="metadata"></audio>');
      if (VIDEO_EXT.indexOf(e) !== -1) return hold('<video class="reply-video" data-media="' + file + '" controls preload="metadata"></video>');
      return hold('<a class="file-card" href="#" data-media="' + file + '" data-name="' + name + '"><span class="file-ext">' + escapeHtml(e) + '</span><span class="file-name">' + name + '</span><span class="file-go">Download</span></a>');
    });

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
    // Highlights: {yellow}text{/} (also green, red, blue, purple, orange) or ==text== for yellow. The text keeps its own
    // colour and gets a tint behind it plus a coloured underline, so it reads in every theme.
    text = text.replace(/\{(yellow|green|red|blue|purple|orange)\}(?!\s)([^{}\n]+?)\{\/\}/g, '<mark class="hl hl-$1">$2</mark>');
    text = text.replace(/==(?![\s=])([^=\n]+?)(?<![\s=])==/g, '<mark class="hl hl-yellow">$1</mark>');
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

  // ---- sounds: small original tones made from sine waves, no audio files. Each is short and quiet (peak 0.22 at most).
  const SFX_RATE = 44100;
  // [start seconds, frequency Hz (or [from, to]), length seconds, level, brightness 0..1 (how much 2nd/3rd harmonic),
  //  optional fade speed (default 5.2; smaller keeps the note louder until its end)]
  const SFX = {
    send: { notes: [[0, 587, 0.09, 1, 0.15], [0.055, 880, 0.14, 0.9, 0.2]] },
    receive: { notes: [[0, 784, 0.12, 0.9, 0.25], [0.07, 659, 0.2, 0.8, 0.2]] },
    done: { notes: [[0, 523, 0.18, 0.8, 0.3], [0.09, 659, 0.18, 0.8, 0.3], [0.18, 784, 0.34, 0.9, 0.35]] },
    ask: { notes: [[0, 659, 0.3, 0.9, 0.5], [0.17, 880, 0.42, 0.9, 0.5]] },
    // The error tone (airy, soft), played twice in a row, the second while the first still rings.
    error: { peak: 0.1, notes: [[0, [330, 277.2], 0.34, 0.9, 0.02, 3.2], [0.1, [247, 207.5], 0.38, 0.7, 0.02, 3.2], [0.18, [330, 277.2], 0.34, 0.9, 0.02, 3.2], [0.28, [247, 207.5], 0.38, 0.7, 0.02, 3.2]] },
    callStart: { notes: [[0, 523, 0.12, 0.8, 0.25], [0.1, 659, 0.12, 0.8, 0.25], [0.2, 880, 0.3, 0.9, 0.3]] },
    callEnd: { notes: [[0, 784, 0.12, 0.8, 0.25], [0.1, 587, 0.12, 0.8, 0.25], [0.2, 392, 0.3, 0.8, 0.25]] },
    toggle: { notes: [[0, 740, 0.07, 0.7, 0.1]] },
    // The mouse moving over a button: one very short, soft, round tick, much quieter than the others (peak 0.07).
    hover: { peak: 0.07, notes: [[0, [1250, 1050], 0.05, 1, 0.05, 6]] },
    // Key presses: three different single sounds, used in turn while a reply is written. Each is one short press.
    typing1: { peak: 0.14, notes: [[0, [190, 105], 0.07, 1, 0.08, 5.5]] },   // soft muted thock
    typing2: { peak: 0.1, notes: [[0, [2100, 1700], 0.03, 1, 0, 7]] },       // light tap
    typing3: { peak: 0.12, notes: [[0, [520, 430], 0.05, 1, 0.05, 6.5]] },   // gentle low tick
    // Water sounds under Aether's voice in a call: small bubbles (a quick rising blip) and a soft ripple (a slow low sweep).
    bubble1: { peak: 0.07, notes: [[0, [420, 1100], 0.09, 1, 0, 4]] },
    bubble2: { peak: 0.06, notes: [[0, [560, 1500], 0.07, 1, 0, 5]] },
    bubble3: { peak: 0.06, notes: [[0, [330, 820], 0.12, 1, 0, 3.5], [0.05, [900, 1700], 0.05, 0.4, 0, 6]] },
    ripple: { peak: 0.05, notes: [[0, [300, 190], 0.28, 1, 0, 2.6], [0.04, [452, 285], 0.24, 0.5, 0, 3]] },
    // The Settings gear: four quick little ratchet teeth that slow down as the gear turns, then one soft low clunk as it seats.
    gear: { peak: 0.1, notes: [[0, [1800, 1300], 0.02, 0.8, 0.1, 7], [0.05, [1650, 1180], 0.02, 0.8, 0.1, 7], [0.098, [1500, 1080], 0.02, 0.85, 0.1, 7], [0.15, [1360, 960], 0.022, 0.9, 0.1, 7], [0.205, [250, 130], 0.1, 1, 0.12, 4.5]] },
    // Dragging the right sidebar's split bar: a faint stretchy blip while you drag, and a soft boing as it springs back on release.
    stretch: { peak: 0.04, notes: [[0, [300, 360], 0.05, 1, 0, 5]] },
    wobble: { peak: 0.09, notes: [[0, [300, 520], 0.09, 1, 0, 3], [0.09, [520, 260], 0.12, 0.7, 0, 3], [0.21, [260, 410], 0.1, 0.5, 0, 3.5], [0.31, [410, 300], 0.13, 0.3, 0, 4]] },
    // Scrolling: one tiny tick every so many pixels, even quieter than hover (peak 0.05). The person picks one of three.
    scroll1: { peak: 0.05, notes: [[0, [980, 840], 0.04, 1, 0.04, 6.5]] },    // Tick: a small round tick
    scroll2: { peak: 0.05, clicks: [[0, 1, 0]] },                              // Soft click: a dry paper-like click
    scroll3: { peak: 0.05, notes: [[0, [400, 310], 0.05, 1, 0.05, 7]] },      // Tock: a low, woody tock
  };

  // ---- autocorrect for the message box: fixes common typos when a word ends (space or punctuation). Pure functions,
  // so they are easy to test. Never touches code, links, file paths, numbers or the names of the owner's apps.
  const FIXES = {
    teh: 'the', hte: 'the', adn: 'and', taht: 'that', waht: 'what', tihs: 'this', jsut: 'just', yuo: 'you', wnat: 'want',
    dont: "don't", cant: "can't", wont: "won't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", wasnt: "wasn't",
    couldnt: "couldn't", shouldnt: "shouldn't", wouldnt: "wouldn't", havent: "haven't", hasnt: "hasn't", arent: "aren't",
    werent: "weren't", thats: "that's", whats: "what's", youre: "you're", theyre: "they're", im: "I'm", ive: "I've",
    thier: 'their', recieve: 'receive', definately: 'definitely', seperate: 'separate', occured: 'occurred', untill: 'until',
    wich: 'which', becuase: 'because', beacuse: 'because', alot: 'a lot', wierd: 'weird', freind: 'friend', truely: 'truly',
    tommorow: 'tomorrow', tomorow: 'tomorrow', goverment: 'government', accomodate: 'accommodate', begining: 'beginning',
    calender: 'calendar', embarass: 'embarrass', existance: 'existence', foward: 'forward', happend: 'happened',
    knowlege: 'knowledge', neccessary: 'necessary', noticable: 'noticeable', publically: 'publicly', refered: 'referred',
    sucessful: 'successful', suprise: 'surprise', writting: 'writing', i: 'I', "i'm": "I'm", "i'll": "I'll", "i've": "I've", "i'd": "I'd",
  };
  const PROTECTED = ['aether', 'aurora', 'starx', 'nimbus', 'coreshell', 'squall', 'farside', 'lightning', 'forge', 'claude', 'haiku', 'sonnet'];
  // text: everything typed so far; caret: where the cursor is, just after the character that ended the word.
  // Returns null (no fix) or { text, caret, from, to, ender }.
  function autocorrect(text, caret) {
    if (caret < 2 || caret > text.length) return null;
    const ender = text[caret - 1];
    if (!/[ \t.,!?;:)\]]/.test(ender)) return null;
    let start = caret - 1;
    while (start > 0 && /[A-Za-z']/.test(text[start - 1])) start--;
    const word = text.slice(start, caret - 1);
    if (!word) return null;
    const lowerWord = word.toLowerCase();
    if (PROTECTED.includes(lowerWord)) return null;
    // Only a plain word: the chunk around it (up to spaces) must be letters, so links, paths, emails, ids and numbers are left alone.
    let chunkStart = start;
    while (chunkStart > 0 && !/\s/.test(text[chunkStart - 1])) chunkStart--;
    const chunk = text.slice(chunkStart, start) + word;
    if (/[\/\\@_#0-9=<>{}`$~|-]|\.[a-z]|:\/\//i.test(chunk.replace(/^[("'\[]+/, ''))) return null;
    // Not inside code: an odd number of ``` fences before the word, or an open single backtick on this line.
    const before = text.slice(0, start);
    if ((before.match(/```/g) || []).length % 2 === 1) return null;
    const lineStart = before.lastIndexOf('\n') + 1;
    if ((before.slice(lineStart).match(/`/g) || []).length % 2 === 1) return null;
    const fix = FIXES[lowerWord];
    if (!fix) return null;
    // A lone "i" only when it stands alone (not the "I" of an acronym or after an apostrophe).
    if (lowerWord === 'i' && word !== 'i') return null;
    if (lowerWord === 'i' && start > 0 && /['A-Za-z0-9]/.test(text[start - 1])) return null;
    // Keep a capital start: "Teh" -> "The", "Dont" -> "Don't".
    let out = fix;
    if (word[0] !== word[0].toLowerCase() && out[0] === out[0].toLowerCase()) out = out[0].toUpperCase() + out.slice(1);
    if (out === word) return null;
    const next = text.slice(0, start) + out + text.slice(caret - 1);
    return { text: next, caret: start + out.length + 1, from: word, to: out, ender, start };
  }
  // Takes a fix back: the original word returns where the fixed word is. Used by Backspace or Ctrl+Z right after a fix.
  function undoCorrection(text, caret, fix) {
    if (!fix || caret !== fix.start + fix.to.length + 1) return null;
    if (text.slice(fix.start, fix.start + fix.to.length) !== fix.to) return null;
    return { text: text.slice(0, fix.start) + fix.from + text.slice(fix.start + fix.to.length), caret: fix.start + fix.from.length + 1 };
  }

  const SFX_NAMES = Object.keys(SFX);

  // Auto model: which Claude model suits one message. Returns { tier: 'haiku'|'sonnet'|'opus'|'fable', why }.
  function autoPickTier(text, opts) {
    const t = String(text || '').trim();
    const o = opts || {};
    const len = t.length;
    const lower = t.toLowerCase();
    const hardWords = /\b(debug|refactor|architecture|algorithm|prove|analy[sz]e|research|compare|optimi[sz]e|migrate|design a|write a (?:full|complete)|step[- ]by[- ]step|code review|security|implement)\b/;
    const bigWords = /\b(whole app|entire (?:app|project|codebase)|from scratch|full game|every file|all of it)\b/;
    const codeLike = /```|function\s*\(|=>|#include|\bclass\s+\w+/.test(t);
    if (len > 4000 || bigWords.test(lower) || (o.attachments > 2 && len > 400)) return { tier: 'fable', why: 'a very big job' };
    if (len > 1200 || (codeLike && len > 300) || (hardWords.test(lower) && len > 80)) return { tier: 'opus', why: 'hard or long work' };
    if (len <= 90 && !codeLike && !hardWords.test(lower) && !o.attachments && !/\b(write|make|build|create|explain|plan)\b/.test(lower)) return { tier: 'haiku', why: 'quick chat' };
    return { tier: 'sonnet', why: 'a normal message' };
  }

  // The same model family and kind (plan or API) as `current`, in the wanted tier. Empty when `current` is not a Claude model.
  function autoModelFor(current, tier) {
    const ids = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' };
    const m = String(current || '');
    const plan = m.indexOf('claude-plan:') === 0;
    const base = plan ? m.slice(12) : m;
    if (base.indexOf('claude-') !== 0 || !ids[tier]) return '';
    return (plan ? 'claude-plan:' : '') + ids[tier];
  }
  const SFX_PEAK = 0.22;

  // The samples of one sound (floats -1..1). Every note has a soft 6 ms rise and an exponential fade, so nothing clicks.
  function sfxSamples(name, rate) {
    return renderSfx(SFX[name], rate);
  }

  function renderSfx(def, rate) {
    if (!def) return new Float32Array(0);
    const sr = rate || SFX_RATE;
    let end = 0;
    for (const n of def.notes || []) end = Math.max(end, n[0] + n[2]);
    for (const c of def.clicks || []) end = Math.max(end, c[0] + 0.04);
    const out = new Float32Array(Math.ceil((end + 0.05) * sr));
    let seed = 12345;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2147483648 - 1; };
    for (const [start, level, pitch] of def.clicks || []) {
      const first = Math.floor(start * sr);
      const count = Math.floor(0.03 * sr);
      let low = 0;
      for (let i = 0; i < count && first + i < out.length; i++) {
        const t = i / sr;
        const rise = Math.min(1, t / 0.001);
        low += (rnd() - low) * 0.2;                                   // soft noise: one plain click, nothing layered
        const tail = Math.min(1, (count - i) / (0.004 * sr));
        out[first + i] += low * Math.exp(-t / 0.0045) * rise * tail * level;
      }
    }
    for (const [start, freq, len, level, bright, decay] of def.notes || []) {
      const from = Array.isArray(freq) ? freq[0] : freq;
      const to = Array.isArray(freq) ? freq[1] : freq;
      const first = Math.floor(start * sr);
      const count = Math.floor(len * sr);
      let phase = 0;
      for (let i = 0; i < count && first + i < out.length; i++) {
        const t = i / sr;
        const f = from + (to - from) * (i / count);
        phase += (2 * Math.PI * f) / sr;
        const rise = Math.min(1, t / 0.006);
        const fade = Math.exp(-(decay || 5.2) * (i / count)) * Math.min(1, (count - i) / (0.01 * sr));
        const tone = Math.sin(phase) + bright * 0.5 * Math.sin(2 * phase) + bright * 0.25 * Math.sin(3 * phase);
        out[first + i] += tone * rise * fade * level * 0.5;
      }
    }
    let peak = 0;
    for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
    const gain = peak > 0 ? (def.peak || SFX_PEAK) / peak : 0;
    for (let i = 0; i < out.length; i++) out[i] *= gain;
    return out;
  }

  // A WAV file (16-bit mono PCM) holding the samples, as bytes.
  function wavBytes(samples, rate) {
    const sr = rate || SFX_RATE;
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const text = (at, str) => { for (let i = 0; i < str.length; i++) bytes[at + i] = str.charCodeAt(i); };
    text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
    }
    return bytes;
  }

  // The words to read aloud for a reply: markdown marks and code are dropped, and it is cut into short sentences so the
  // voice starts quickly and can be stopped between them.
  function speechChunks(markdown, maxChars) {
    const limit = maxChars || 1500;
    let text = String(markdown || '')
      .replace(/```[\s\S]*?```/g, ' (a code block) ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' a link ')
      .replace(/^\s{0,3}#{1,6}\s*/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/[*_~>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length > limit) text = text.slice(0, limit).replace(/\s+\S*$/, '') + '.';
    const parts = text.match(/[^.!?\n]+[.!?]*\s*/g) || [];
    const chunks = [];
    let cur = '';
    for (const part of parts) {
      if ((cur + part).length > 180 && cur) {
        chunks.push(cur.trim());
        cur = '';
      }
      cur += part;
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks;
  }

  // What a voice session wrote: directives are stripped from the spoken words. [[main]] asks the app to pass the person's
  // own words on to the main session (the app sends their transcript as it was, never anything the model wrote), and
  // [[emoji:name]] picks a hand-drawn emoji for the call screen.
  const VOICE_EMOJIS = ['smile', 'think', 'laugh', 'wow', 'sad', 'thumbsup', 'sleepy'];
  const PC_ACTIONS = ['open', 'close', 'minimize', 'maximize', 'restore', 'resize', 'list', 'look'];
  // One [[pc:...]] directive, such as "resize notepad left" or "open calculator": {action, name, arg}, or null.
  function parsePcDirective(inner) {
    const words = String(inner || '').trim().split(/\s+/).filter(Boolean);
    const action = (words.shift() || '').toLowerCase();
    if (!PC_ACTIONS.includes(action)) return null;
    let arg = '';
    if (action === 'resize' && words.length && /^(left|right|top|bottom|center|centre|\d{2,5}x\d{2,5})$/i.test(words[words.length - 1])) arg = words.pop().toLowerCase();
    const name = words.join(' ').slice(0, 40);
    if ((action !== 'list' && action !== 'look') && !name) return null;
    return { action, name, arg };
  }

  // What the voice session said: its words to speak, plus its directives. [[main]] hands the request to the main chat,
  // [[emoji:NAME]] shows a sketch, [[pc:ACTION APP]] is a quick window action, [[end_call]] hangs up.
  function parseVoiceReply(text) {
    let main = false;
    let emoji = null;
    let endCall = false;
    let muteMic = false;
    const pc = [];
    const speak = String(text || '').replace(/\[\[\s*(main|end_?call|mute_?mic|emoji\s*:\s*[a-z]+|pc\s*:[^\]\[]{1,60})\s*\]\]/gi, (all, what) => {
      const w = what.toLowerCase().replace(/\s+/g, '');
      if (w === 'main') main = true;
      else if (w === 'end_call' || w === 'endcall') endCall = true;
      else if (w === 'mute_mic' || w === 'mutemic') muteMic = true;
      else if (w.startsWith('pc:')) {
        const found = parsePcDirective(what.replace(/^pc\s*:/i, ''));
        if (found && pc.length < 3) pc.push(found);
      } else if (!emoji) {
        const name = w.slice(6);
        if (VOICE_EMOJIS.includes(name)) emoji = name;
      }
      return ' ';
    }).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
    return { main, emoji, speak, pc, endCall, muteMic };
  }

  // [[react:NAME]] and [[no_reply]] are directives to the app, never text: drop them (and a half-written one at the end).
  function stripReplyDirectives(text) {
    let out = String(text || '').replace(/\[\[\s*(?:react\s*:\s*[a-z]+|model\s*:\s*[a-z]+|no_?reply)\s*\]\]/gi, '');
    out = out.replace(/\[\[[^\]]{0,40}$/, '').replace(/\[$/, '');
    return out.replace(/^\s+/, '');
  }

  // Talking over Aether: the call watches the microphone level while Aether speaks. Aether's own voice leaks into the
  // microphone, so the level it makes is learned from the recent past (the 90th percentile of the older readings), and
  // the person only counts as talking when the latest readings are clearly above that, several in a row. This is a level
  // gate, not true echo cancellation: nothing recorded while Aether speaks is ever written down, so its own voice can
  // never reach the transcript.
  function createBargeGate(options) {
    const o = Object.assign({ warmup: 4, needed: 3, ratio: 2.2, floor: 0.012, history: 14 }, options || {});
    const hist = [];
    return {
      push(level) {
        hist.push(Number(level) || 0);
        if (hist.length > o.history) hist.shift();
        if (hist.length < o.warmup + o.needed) return false;
        const older = hist.slice(0, hist.length - o.needed).sort((a, b) => a - b);
        const base = older[Math.min(older.length - 1, Math.floor(older.length * 0.9))];
        const limit = Math.max(base * o.ratio, base + o.floor);
        return hist.slice(-o.needed).every((v) => v > limit);
      },
      reset() { hist.length = 0; },
    };
  }

  return { parsePcDirective, stripReplyDirectives, createBargeGate, parseVoiceReply, autoPickTier, autoModelFor, voiceEmojis: VOICE_EMOJIS, escapeHtml, safeHref, renderMarkdown, createLineParser, cleanModelName, sfxSamples, renderSfx, autocorrect, undoCorrection, wavBytes, sfxNames: SFX_NAMES, speechChunks };
});
