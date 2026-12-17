/* Dynamic panels for Aether's replies.
 *
 * Aether can show a few fixed kinds of box inside a reply: buttons to tap, a small form, a progress bar, a card and
 * a rows panel. The model asks for one by writing a fenced block whose info string is `aether-ui`, with one JSON
 * object inside. This file reads that block, checks every field against a fixed list, and builds the page nodes
 * with textContent only. Model text is never run and never put in as HTML. A block that does not check out is
 * dropped whole, never shown half-made.
 *
 * Plain browser JavaScript, like lib.js. Also loaded by Node (module.exports) for the tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AetherUi = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KINDS = ['choices', 'form', 'progress', 'card', 'panel'];
  const FIELD_TYPES = ['text', 'number', 'choice'];
  const TONES = ['info', 'good', 'warn'];
  const MAX_BLOCKS = 4;          // blocks shown in one reply; the rest are dropped
  const MAX_BODY = 4000;         // characters of JSON in one block
  const MAX_OPTIONS = 6;
  const MAX_FIELDS = 6;
  const MAX_CHOICE = 6;
  const MAX_ROWS = 12;
  const LIMITS = {
    title: 80, label: 40, text: 400, send: 300, detail: 120, placeholder: 60, submit: 24, key: 40, value: 120, option: 40,
  };
  const OPEN = /^\s{0,3}```aether-ui\s*$/;
  const CLOSE = /^\s{0,3}```\s*$/;
  const NUMBER = /^-?\d+(\.\d+)?$/;

  // Thrown inside a check; the block is then dropped. Anything else would be a bug in this file.
  class Reject extends Error {}
  function fail(why) { throw new Reject(why); }

  function plain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  // Keeps line breaks, drops control characters, and cuts to the limit with an ellipsis.
  function text(value, max, name, required) {
    if (value === undefined || value === null) {
      if (required) fail(name + ' is missing');
      return '';
    }
    if (typeof value !== 'string') fail(name + ' must be text');
    const clean = value
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .trim();
    if (required && !clean) fail(name + ' is empty');
    const chars = Array.from(clean);
    if (chars.length > max) return chars.slice(0, max - 1).join('') + '…';
    return clean;
  }

  function list(value, max, name, min) {
    if (!Array.isArray(value)) fail(name + ' must be a list');
    const items = value.slice(0, max);
    if (items.length < min) fail(name + ' needs at least ' + min + ' item' + (min === 1 ? '' : 's'));
    return items;
  }

  function normChoices(b) {
    const options = list(b.options, MAX_OPTIONS, 'options', 1).map((o) => {
      if (!plain(o)) fail('an option must be an object');
      const label = text(o.label, LIMITS.option, 'option label', true);
      return { label, send: text(o.send, LIMITS.send, 'option send', false) || label };
    });
    return { kind: 'choices', title: text(b.title, LIMITS.title, 'title', false), options };
  }

  function normForm(b) {
    const fields = list(b.fields, MAX_FIELDS, 'fields', 1).map((f) => {
      if (!plain(f)) fail('a field must be an object');
      const type = f.type === undefined ? 'text' : f.type;
      if (!FIELD_TYPES.includes(type)) fail('unknown field type');
      const field = {
        label: text(f.label, LIMITS.label, 'field label', true),
        type,
        required: f.required === true,
        placeholder: text(f.placeholder, LIMITS.placeholder, 'placeholder', false),
        options: [],
      };
      if (type === 'choice') {
        field.options = list(f.options, MAX_CHOICE, 'field options', 2)
          .map((o) => text(o, LIMITS.option, 'field option', true));
      }
      return field;
    });
    return {
      kind: 'form',
      title: text(b.title, LIMITS.title, 'title', false),
      submit: text(b.submit, LIMITS.submit, 'submit', false) || 'Send',
      fields,
    };
  }

  function normProgress(b) {
    if (typeof b.value !== 'number' || !Number.isFinite(b.value)) fail('progress value must be a number');
    return {
      kind: 'progress',
      label: text(b.label, LIMITS.title, 'label', true),
      value: Math.min(100, Math.max(0, Math.round(b.value))),
      detail: text(b.detail, LIMITS.detail, 'detail', false),
    };
  }

  function normCard(b) {
    const tone = TONES.includes(b.tone) ? b.tone : 'info';
    return {
      kind: 'card',
      tone,
      title: text(b.title, LIMITS.title, 'title', true),
      text: text(b.text, LIMITS.text, 'text', false),
    };
  }

  function normPanel(b) {
    const rows = list(b.rows, MAX_ROWS, 'rows', 1).map((r) => {
      if (!plain(r)) fail('a row must be an object');
      return {
        key: text(r.key, LIMITS.key, 'row key', true),
        value: text(r.value, LIMITS.value, 'row value', true),
      };
    });
    return { kind: 'panel', title: text(b.title, LIMITS.title, 'title', true), rows };
  }

  const NORMALIZE = { choices: normChoices, form: normForm, progress: normProgress, card: normCard, panel: normPanel };

  // One block's JSON in, one checked block out, or null.
  function checkBlock(body) {
    if (typeof body !== 'string' || body.length > MAX_BODY) return null;
    let data;
    try {
      data = JSON.parse(body);
    } catch (err) {
      return null;
    }
    if (!plain(data) || !KINDS.includes(data.kind)) return null;
    try {
      return NORMALIZE[data.kind](data);
    } catch (err) {
      if (err instanceof Reject) return null;
      throw err;
    }
  }

  // Reads a whole reply. Returns the text without the blocks, the checked blocks in order, how many were dropped,
  // and whether the reply ended inside a block that never closed (still being written, or cut off).
  function parse(source) {
    const lines = String(source || '').split('\n');
    const kept = [];
    const blocks = [];
    let rejected = 0;
    let pending = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (!OPEN.test(lines[i])) {
        kept.push(lines[i]);
        continue;
      }
      let end = i + 1;
      while (end < lines.length && !CLOSE.test(lines[end])) end += 1;
      if (end >= lines.length) {
        pending = true;
        break;
      }
      const block = checkBlock(lines.slice(i + 1, end).join('\n'));
      if (!block || blocks.length >= MAX_BLOCKS) rejected += 1;
      else blocks.push(block);
      kept.push('');  // the text before and after a block stays in separate paragraphs
      i = end;
    }
    return {
      text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
      blocks,
      rejected,
      pending,
    };
  }

  // ---- building the page nodes. Every string goes in with textContent.

  function node(doc, tag, cls, value) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (value !== undefined && value !== null) el.textContent = value;
    return el;
  }

  function titleNode(doc, title) {
    return title ? node(doc, 'div', 'ui-title', title) : null;
  }

  function box(doc, kind, title) {
    const wrap = node(doc, 'div', 'ui-box ui-' + kind);
    const head = titleNode(doc, title);
    if (head) wrap.appendChild(head);
    return wrap;
  }

  // handlers.send(text) returns true when the message was sent. A group that sent is locked, so one tap is one answer.
  function renderChoices(doc, block, handlers) {
    const wrap = box(doc, 'choices', block.title);
    const row = node(doc, 'div', 'ui-buttons');
    const buttons = block.options.map((option) => {
      const button = node(doc, 'button', 'ui-choice', option.label);
      button.type = 'button';
      button.title = option.send;
      button.addEventListener('click', () => {
        if (!handlers.send(option.send)) return;
        lock(wrap, buttons);
      });
      row.appendChild(button);
      return button;
    });
    wrap.appendChild(row);
    if (handlers.done) lock(wrap, buttons);
    return wrap;
  }

  // A block that was answered stays answered: its controls are off, so one tap is one answer.
  function lock(wrap, controls) {
    wrap.classList.add('answered');
    controls.forEach((c) => { c.disabled = true; });
  }

  function renderForm(doc, block, handlers) {
    const wrap = node(doc, 'form', 'ui-box ui-form');
    const head = titleNode(doc, block.title);
    if (head) wrap.appendChild(head);
    const controls = block.fields.map((field) => {
      const label = node(doc, 'label', 'ui-field');
      label.appendChild(node(doc, 'span', 'ui-field-label', field.label + (field.required ? ' *' : '')));
      let control;
      if (field.type === 'choice') {
        control = node(doc, 'select');
        const none = node(doc, 'option', '', '');
        none.value = '';
        control.appendChild(none);
        for (const option of field.options) {
          const item = node(doc, 'option', '', option);
          item.value = option;
          control.appendChild(item);
        }
      } else {
        control = node(doc, 'input');
        control.type = 'text';  // numbers are checked on submit, so "12a" gets a message instead of a silent blank
        control.inputMode = field.type === 'number' ? 'decimal' : 'text';
        control.maxLength = 300;
        control.placeholder = field.placeholder;
      }
      control.setAttribute('aria-label', field.label);
      label.appendChild(control);
      wrap.appendChild(label);
      return { field, control };
    });
    const note = node(doc, 'div', 'ui-note');
    note.setAttribute('role', 'alert');
    wrap.appendChild(note);
    const submit = node(doc, 'button', 'ui-submit', block.submit);
    submit.type = 'submit';
    wrap.appendChild(submit);
    wrap.addEventListener('submit', (event) => {
      event.preventDefault();
      if (wrap.classList.contains('answered')) return;
      const lines = [];
      const problems = [];
      for (const { field, control } of controls) {
        const value = control.value.trim();
        if (!value) {
          if (field.required) problems.push(field.label + ' is needed');
          continue;
        }
        if (field.type === 'number' && !NUMBER.test(value)) {
          problems.push(field.label + ' must be a number');
          continue;
        }
        lines.push(field.label + ': ' + value);
      }
      if (problems.length) {
        note.textContent = problems.join('. ') + '.';
        return;
      }
      if (!lines.length) {
        note.textContent = 'Fill in at least one field.';
        return;
      }
      const message = (block.title ? block.title + '\n' : '') + lines.join('\n');
      note.textContent = '';
      if (!handlers.send(message)) return;
      lock(wrap, Array.from(wrap.elements));
    });
    if (handlers.done) lock(wrap, Array.from(wrap.elements));
    return wrap;
  }

  function renderProgress(doc, block) {
    const wrap = node(doc, 'div', 'ui-box ui-progress');
    const row = node(doc, 'div', 'ui-row');
    row.appendChild(node(doc, 'span', 'ui-label', block.label));
    row.appendChild(node(doc, 'span', 'ui-pct', block.value + '%'));
    wrap.appendChild(row);
    const track = node(doc, 'div', 'ui-track');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', block.label);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(block.value));
    const fill = node(doc, 'div', 'ui-fill');
    fill.style.width = block.value + '%';
    track.appendChild(fill);
    wrap.appendChild(track);
    if (block.detail) wrap.appendChild(node(doc, 'div', 'ui-detail', block.detail));
    return wrap;
  }

  function renderCard(doc, block) {
    const wrap = node(doc, 'div', 'ui-box ui-card tone-' + block.tone);
    wrap.appendChild(node(doc, 'div', 'ui-title', block.title));
    if (block.text) wrap.appendChild(node(doc, 'div', 'ui-text', block.text));
    return wrap;
  }

  function renderPanel(doc, block) {
    const wrap = box(doc, 'panel', block.title);
    const rows = node(doc, 'dl', 'ui-rows');
    for (const row of block.rows) {
      rows.appendChild(node(doc, 'dt', '', row.key));
      rows.appendChild(node(doc, 'dd', '', row.value));
    }
    wrap.appendChild(rows);
    return wrap;
  }

  // doc: the document to build in. handlers.send(text) -> boolean.
  function renderBlock(doc, block, handlers) {
    const send = handlers && typeof handlers.send === 'function' ? handlers : { send: () => false };
    switch (block.kind) {
      case 'choices': return renderChoices(doc, block, send);
      case 'form': return renderForm(doc, block, send);
      case 'progress': return renderProgress(doc, block);
      case 'card': return renderCard(doc, block);
      case 'panel': return renderPanel(doc, block);
      default: return null;
    }
  }

  return {
    parse,
    checkBlock,
    renderBlock,
    KINDS,
    FIELD_TYPES,
    TONES,
    LIMITS,
    MAX_BLOCKS,
    MAX_BODY,
    MAX_OPTIONS,
    MAX_FIELDS,
    MAX_ROWS,
  };
});
