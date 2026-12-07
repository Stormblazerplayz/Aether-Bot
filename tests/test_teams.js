// Tests for web/teams.js: the team form checks with the server's exact messages and their edges (a name of 40 and 41
// characters, 1, 2, 5 and 6 bots, a bot twice, a bot that is gone, a bot with its Console agent on, two bots with one
// name), plus the trim the page shares with the server and the lead line. The page runs the same checks before it
// sends a team.
// Run from the project folder:  node --test tests/test_teams.js
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const T = require(path.join(__dirname, '..', 'web', 'teams.js'));

// Code points are written as numbers, so this file stays plain ASCII.
const cp = (code) => String.fromCodePoint(code);
const NAME_OK = 'x'.repeat(40);
const NAME_LONG = 'x'.repeat(41);
const NAME_MESSAGE = 'The team name can be at most 40 characters. Shorten it.';
const COUNT = 'A team needs 2 to 5 bots: the lead and 1 to 4 teammates.';
const NO_BOT = 'That bot no longer exists. Pick the bots again.';
const ONCE = 'Each bot can be in the team only once. Pick each bot once.';
const CONTROL = 'The team name cannot contain control characters. Remove them.';
const consoleMessage = (name) =>
    name + ' answers through a Console agent, which cannot join a team. Turn that off first.';

// The bots the page knows: six plain bots, and Cal, whose Console agent is on.
const bot = (id, name, on) => ({ id: id, name: name, consoleAgent: { on: !!on } });
const ROSTER = [
    bot('b1', 'Ada'), bot('b2', 'Ben'), bot('b3', 'Cy'), bot('b4', 'Dee'), bot('b5', 'Eve'), bot('b6', 'Fay'),
    bot('c1', 'Cal', true),
];
const form = (name, bots) => ({ name: name, bots: bots, bots_meta: ROSTER });
const OK = { ok: true, message: '' };

test('the limits are the server limits', () => {
    assert.equal(T.NAME_MAX, 40);
    assert.equal(T.BOTS_MIN, 2);
    assert.equal(T.BOTS_MAX, 5);
});

test('a name of 40 characters is accepted and 41 is refused', () => {
    assert.deepEqual(T.validateTeamForm(form(NAME_OK, ['b1', 'b2'])), OK);
    assert.deepEqual(T.validateTeamForm(form(NAME_LONG, ['b1', 'b2'])), { ok: false, message: NAME_MESSAGE });
});

test('the name is counted in characters, so an emoji counts once', () => {
    const emoji = cp(0x1f600); // two UTF-16 units in JavaScript, one character for the server
    assert.deepEqual(T.validateTeamForm(form(emoji.repeat(40), ['b1', 'b2'])), OK);
    assert.equal(T.validateTeamForm(form(emoji.repeat(41), ['b1', 'b2'])).message, NAME_MESSAGE);
});

test('spaces at the ends are trimmed before the name is counted', () => {
    assert.deepEqual(T.validateTeamForm(form('  ' + NAME_OK + '  ', ['b1', 'b2'])), OK);
    assert.equal(T.trimText('  Crew  '), 'Crew');
});

test('a name that is empty after trimming is refused', () => {
    const blanks = ['', '   ', cp(0x3000) + cp(0xa0) + '\t', undefined, null];
    for (const name of blanks) {
        assert.deepEqual(T.validateTeamForm(form(name, ['b1', 'b2'])), { ok: false, message: 'Give the team a name.' });
    }
});

test('a control character inside the name is refused, and a line break at the end is only trimmed', () => {
    assert.equal(T.validateTeamForm(form('Crew\tone', ['b1', 'b2'])).message, CONTROL);
    assert.equal(T.validateTeamForm(form('Crew' + String.fromCharCode(1), ['b1', 'b2'])).message, CONTROL);
    assert.equal(T.validateTeamForm(form('Crew' + String.fromCharCode(0x7f), ['b1', 'b2'])).message, CONTROL);
    assert.deepEqual(T.validateTeamForm(form('Crew\n', ['b1', 'b2'])), OK);
});

test('the ends are trimmed with the spaces the server trims, and a byte order mark is kept', () => {
    assert.equal(T.trimText(cp(0x85) + ' Crew ' + cp(0x2028)), 'Crew');
    assert.equal(T.trimText(cp(0x3000) + cp(0x1680) + cp(0xa0) + 'Crew'), 'Crew');
    assert.equal(T.trimText(String.fromCharCode(0x1c) + 'Crew'), 'Crew');
    assert.equal(T.trimText(cp(0xfeff) + 'Crew'), cp(0xfeff) + 'Crew');
    assert.equal(T.trimText(undefined), '');
});

test('one bot is refused, and two and five are accepted', () => {
    assert.equal(T.validateTeamForm(form('Crew', ['b1'])).message, COUNT);
    assert.deepEqual(T.validateTeamForm(form('Crew', ['b1', 'b2'])), OK);
    assert.deepEqual(T.validateTeamForm(form('Crew', ['b1', 'b2', 'b3', 'b4', 'b5'])), OK);
});

test('six bots are refused, and so is a list with no bots or no list', () => {
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'])).message, COUNT);
    assert.equal(T.validateTeamForm(form('Crew', [])).message, COUNT);
    assert.equal(T.validateTeamForm({ name: 'Crew', bots_meta: ROSTER }).message, COUNT);
});

test('a bot may appear in a team only once', () => {
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'b1'])).message, ONCE);
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'b2', 'b3', 'b2'])).message, ONCE);
});

test('a bot that is not in the roster is refused, and so is an id that is not text', () => {
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'zz'])).message, NO_BOT);
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 7])).message, NO_BOT);
    assert.equal(T.validateTeamForm(form('Crew', [null, 'b2'])).message, NO_BOT);
});

test('a bot with its Console agent on is refused, as the lead or as a teammate', () => {
    assert.equal(T.validateTeamForm(form('Crew', ['c1', 'b2'])).message, consoleMessage('Cal'));
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'c1'])).message, consoleMessage('Cal'));
    assert.deepEqual(T.validateTeamForm(form('Crew', ['b1', 'b2'])), OK);
});

test('the Console check reads the switch, and only a switch that is on counts', () => {
    assert.equal(T.consoleBot({ consoleAgent: { on: true } }), true);
    assert.equal(T.consoleBot({ consoleAgent: { on: false } }), false);
    assert.equal(T.consoleBot({ name: 'Ada' }), false);
    assert.equal(T.consoleBot(null), false);
});

test('the checks run in the server order, so the first mistake is the one named', () => {
    assert.equal(T.validateTeamForm(form('', ['zz'])).message, 'Give the team a name.');
    assert.equal(T.validateTeamForm(form('Crew', ['zz', 'b1', 'b2', 'b3', 'b4', 'b5'])).message, COUNT);
    assert.equal(T.validateTeamForm(form('Crew', ['b1', 'b1', 'c1'])).message, ONCE);
    assert.equal(T.validateTeamForm(form('Crew', ['c1', 'zz'])).message, consoleMessage('Cal'));
});

test('the lead line names the first bot of the team, or says the bot is unknown', () => {
    const lookup = (id) => ROSTER.find((entry) => entry.id === id);
    assert.equal(T.teamLabel({ bots: ['b3', 'b1'] }, lookup), 'Lead: Cy');
    assert.equal(T.teamLabel({ bots: ['gone', 'b1'] }, lookup), 'Lead: unknown bot');
    assert.equal(T.teamLabel({ bots: [] }, lookup), 'Lead: unknown bot');
    assert.equal(T.teamLabel(null, lookup), 'Lead: unknown bot');
});

// The message for two bots with one name, worded as src/team.cpp words it.
const sameName = (name) => 'Two bots in the team have the same name: ' + name + '. Rename one of them first.';

test('two bots with one name, in any ASCII letter case, cannot be in one team', () => {
    const twins = ROSTER.concat([bot('t1', 'ada'), bot('t2', 'ADA')]);
    const at = (bots) => T.validateTeamForm({ name: 'Crew', bots: bots, bots_meta: twins });
    // The name in the words is the later bot's, as the server words it.
    assert.deepEqual(at(['b1', 't1']), { ok: false, message: sameName('ada') });
    assert.deepEqual(at(['t1', 'b1']), { ok: false, message: sameName('Ada') });
    assert.deepEqual(at(['b1', 'b2', 't2']), { ok: false, message: sameName('ADA') });
    assert.deepEqual(at(['t1', 't2']), { ok: false, message: sameName('ADA') });
    assert.deepEqual(at(['b1', 'b2']), OK);
});

test('only ASCII capitals match in a name, so an accented capital is another letter', () => {
    const accents = ROSTER.concat([bot('e1', cp(0xc9) + 'mile'), bot('e2', cp(0xe9) + 'mile')]);
    assert.deepEqual(T.validateTeamForm({ name: 'Crew', bots: ['e1', 'e2'], bots_meta: accents }), OK);
    assert.equal(T.teamNameKey('ADA '), 'ada');
    assert.equal(T.teamNameKey(cp(0xc9) + 'MILE'), cp(0xc9) + 'mile');
    assert.equal(T.teamNameKey('  Ada  '), 'ada');
});


// ---- the project: task records, the board's words, file sizes and addresses

const taskOf = (id, status, extra) => Object.assign({ id: id, status: status, name: 'Ada', text: 'Do ' + id }, extra || {});

test('a task record always comes out with the same fields, and one without an id is dropped', () => {
    for (const bad of [null, undefined, 'x', 7, [], {}, { id: 5 }, { id: '' }]) assert.equal(T.normalizeTask(bad), null);
    const raw = {
        id: 't1', to: 'b1', name: 'Ada', text: 'Make the page', status: 'done',
        tools: [
            { name: 'write_file', label: 'write_file index.html', ok: true, summary: 'Wrote index.html (24 bytes).' },
            null, 'x', { name: '', label: '' }, { name: 'read_file' }, { name: 'list_files', label: 'list_files', ok: 'yes' },
        ],
        files: ['index.html', 'index.html', '', 7, 'style.css'],
        note: 'Made it.', created: '2026-12-05T07:00:00Z', finished: 5,
    };
    const before = JSON.stringify(raw);
    assert.deepEqual(T.normalizeTask(raw), {
        id: 't1', to: 'b1', name: 'Ada', text: 'Make the page', status: 'done', round: 1, redoOf: '',
        tools: [
            { name: 'write_file', label: 'write_file index.html', ok: true, summary: 'Wrote index.html (24 bytes).' },
            { name: 'read_file', label: 'read_file', ok: false, summary: '' },
            { name: 'list_files', label: 'list_files', ok: false, summary: '' },
        ],
        files: ['index.html', 'style.css'],
        note: 'Made it.', created: '2026-12-05T07:00:00Z', finished: '',
    });
    assert.equal(JSON.stringify(raw), before, 'the record that was given is not changed');
});

test('a send-back keeps its round and the task it came from, and any other round reads as the first try', () => {
    assert.equal(T.ROUNDS_MAX, 3);
    for (const round of [2, 3]) {
        const task = T.normalizeTask({ id: 'b', round: round, redo_of: 'a' });
        assert.deepEqual([task.round, task.redoOf], [round, 'a']);
    }
    // A record without a round is a first try, and it has no task it came from, even if the field is there.
    assert.deepEqual([T.normalizeTask({ id: 'a' }).round, T.normalizeTask({ id: 'a' }).redoOf], [1, '']);
    assert.deepEqual([T.normalizeTask({ id: 'a', redo_of: 'z' }).round, T.normalizeTask({ id: 'a', redo_of: 'z' }).redoOf], [1, '']);
    for (const odd of [0, 1, 4, 99, -2, 2.5, '2', null, true, NaN, Infinity, {}, []]) {
        const task = T.normalizeTask({ id: 'a', round: odd, redo_of: 'z' });
        assert.deepEqual([task.round, task.redoOf], [1, ''], String(odd));
    }
    assert.equal(T.normalizeTask({ id: 'b', round: 2, redo_of: 7 }).redoOf, '', 'a task id is text');
    assert.equal(T.normalizeTask({ id: 'b', round: 2 }).redoOf, '');
});

test('the words for a round say which try it is, and a first try says nothing', () => {
    assert.equal(T.roundText({ round: 2 }), 'Round 2 of 3');
    assert.equal(T.roundText({ round: 3 }), 'Round 3 of 3');
    for (const odd of [{ round: 1 }, { round: 4 }, { round: 0 }, { round: '2' }, {}, null, undefined, 'x']) {
        assert.equal(T.roundText(odd), '', JSON.stringify(odd));
    }
    assert.equal(T.roundText(T.normalizeTask({ id: 'a', round: 3, redo_of: 'x' })), 'Round 3 of 3');
});

test('a status the page does not know reads as stopped, and the four it knows are kept', () => {
    for (const status of ['working', 'done', 'failed', 'stopped']) {
        assert.equal(T.normalizeTask({ id: 'a', status: status }).status, status);
    }
    for (const status of ['weird', '', 'DONE', 4, null, undefined]) {
        assert.equal(T.normalizeTask({ id: 'a', status: status }).status, 'stopped');
    }
    assert.deepEqual(T.STATUSES, ['working', 'done', 'failed', 'stopped']);
    assert.equal(T.statusText('working'), 'Working');
    assert.equal(T.statusText('done'), 'Done');
    assert.equal(T.statusText('failed'), 'Failed');
    assert.equal(T.statusText('stopped'), 'Stopped');
    assert.equal(T.statusText('weird'), 'Stopped');
});

test('a task list keeps its order, drops records that will not do, and keeps the first of a repeated id', () => {
    assert.deepEqual(T.taskList(undefined), []);
    assert.deepEqual(T.taskList('x'), []);
    assert.deepEqual(T.taskList({ id: 'a' }), []);
    const list = T.taskList([taskOf('a', 'done'), null, { text: 'no id' }, taskOf('b', 'working'), taskOf('a', 'failed'), 3]);
    assert.deepEqual(list.map((t) => t.id + ':' + t.status), ['a:done', 'b:working']);
});

test('a task list keeps the newest 60 records', () => {
    assert.equal(T.TASKS_MAX, 60);
    const many = [];
    for (let i = 0; i < 70; i += 1) many.push(taskOf('t' + i, 'done'));
    const list = T.taskList(many);
    assert.equal(list.length, 60);
    assert.equal(list[0].id, 't10');
    assert.equal(list[59].id, 't69');
});

test('putting a task in replaces the record with the same id, else adds it at the end', () => {
    const base = [taskOf('a', 'working'), taskOf('b', 'done')];
    const changed = T.withTask(base, taskOf('a', 'done', { files: ['x.txt'] }));
    assert.deepEqual(changed.map((t) => t.id + ':' + t.status), ['a:done', 'b:done']);
    assert.deepEqual(changed[0].files, ['x.txt']);
    const added = T.withTask(base, taskOf('c', 'working'));
    assert.deepEqual(added.map((t) => t.id + ':' + t.status), ['a:working', 'b:done', 'c:working']);
    assert.deepEqual(base.map((t) => t.status), ['working', 'done'], 'the list that was given is not changed');
    assert.deepEqual(T.withTask(base, { text: 'no id' }).map((t) => t.id), ['a', 'b']);
    assert.deepEqual(T.withTask(undefined, taskOf('z', 'working')).map((t) => t.id), ['z']);
});

test('putting a task into a full list drops the oldest one', () => {
    const full = [];
    for (let i = 0; i < 60; i += 1) full.push(taskOf('t' + i, 'done'));
    const next = T.withTask(full, taskOf('new', 'working'));
    assert.equal(next.length, 60);
    assert.equal(next[0].id, 't1');
    assert.equal(next[59].id, 'new');
    const same = T.withTask(full, taskOf('t5', 'failed'));
    assert.equal(same.length, 60);
    assert.equal(same[0].id, 't0');
    assert.equal(same[5].status, 'failed');
});

test('the counts say how many tasks are in each state', () => {
    const list = [taskOf('a', 'done'), taskOf('b', 'working'), taskOf('c', 'done'), taskOf('d', 'failed'), taskOf('e', 'weird')];
    assert.deepEqual(T.taskCounts(list), { working: 1, done: 2, failed: 1, stopped: 1, total: 5 });
    assert.deepEqual(T.taskCounts([]), { working: 0, done: 0, failed: 0, stopped: 0, total: 0 });
    assert.deepEqual(T.taskCounts(null), { working: 0, done: 0, failed: 0, stopped: 0, total: 0 });
});

test('the line under the board heading counts tasks, those working or failed, and files', () => {
    const dot = ' ' + cp(0xb7) + ' ';
    assert.equal(T.projectSummary([], 0), 'Nothing here yet');
    assert.equal(T.projectSummary(undefined, undefined), 'Nothing here yet');
    assert.equal(T.projectSummary([taskOf('a', 'working')], 0), '1 task' + dot + '1 working');
    assert.equal(T.projectSummary([taskOf('a', 'done')], 1), '1 task' + dot + '1 file');
    assert.equal(T.projectSummary([], 2), '2 files');
    assert.equal(
        T.projectSummary([taskOf('a', 'done'), taskOf('b', 'failed'), taskOf('c', 'working'), taskOf('d', 'stopped')], 3),
        '4 tasks' + dot + '1 working' + dot + '1 failed' + dot + '3 files');
    // A send-back is counted too, after "failed" and before the files.
    assert.equal(T.sentBackCount([taskOf('a', 'done'), taskOf('b', 'done', { round: 2, redo_of: 'a' }),
        taskOf('c', 'working', { round: 3, redo_of: 'b' }), taskOf('d', 'done', { round: 9 })]), 2);
    assert.equal(T.sentBackCount(undefined), 0);
    assert.equal(
        T.projectSummary([taskOf('a', 'done'), taskOf('b', 'working', { round: 2, redo_of: 'a' })], 1),
        '2 tasks' + dot + '1 working' + dot + '1 sent back' + dot + '1 file');
    // A send-back that failed sent nothing back, and the lead's second try of the same task is the one that counts.
    assert.equal(
        T.projectSummary([taskOf('a', 'done'), taskOf('b', 'failed', { round: 2, redo_of: 'a' }),
            taskOf('c', 'done', { round: 2, redo_of: 'a' })], 0),
        '3 tasks' + dot + '1 failed' + dot + '1 sent back');
    // A part sent back twice (rounds 2 and 3) is two send-backs.
    assert.equal(
        T.projectSummary([taskOf('a', 'done'), taskOf('b', 'done', { round: 2, redo_of: 'a' }),
            taskOf('c', 'done', { round: 3, redo_of: 'b' })], 0),
        '3 tasks' + dot + '2 sent back');
    // Two different parts, each sent back once, are two send-backs.
    assert.equal(T.sentBackCount([taskOf('a', 'done'), taskOf('b', 'done'),
        taskOf('c', 'done', { round: 2, redo_of: 'a' }), taskOf('d', 'working', { round: 2, redo_of: 'b' })]), 2);
    // A send-back that only failed, or was stopped, is a task on the board and not a send-back.
    assert.equal(T.projectSummary([taskOf('a', 'done'), taskOf('b', 'failed', { round: 2, redo_of: 'a' })], 0),
        '2 tasks' + dot + '1 failed');
    assert.equal(T.projectSummary([taskOf('a', 'done'), taskOf('b', 'stopped', { round: 2, redo_of: 'a' })], 0),
        '2 tasks');
    // Many tries of one task count once; a record that lost the id it came from still counts, once.
    assert.equal(T.sentBackCount([taskOf('a', 'done'), taskOf('b', 'done', { round: 2, redo_of: 'a' }),
        taskOf('c', 'done', { round: 2, redo_of: 'a' }), taskOf('d', 'done', { round: 2, redo_of: 'a' })]), 1);
    assert.equal(T.sentBackCount([taskOf('x', 'done', { round: 2 }), taskOf('y', 'done', { round: 2 })]), 2);
    // A stopped task is counted as a task and says nothing more; a count that is not a whole number is cut down.
    assert.equal(T.projectSummary([taskOf('a', 'stopped')], 0), '1 task');
    assert.equal(T.projectSummary([], 2.9), '2 files');
    for (const odd of [NaN, -3, Infinity, 'x', null]) assert.equal(T.projectSummary([], odd), 'Nothing here yet');
});

test('a file size is said in bytes, then KB, then MB, with one decimal only below ten', () => {
    const cases = [
        [0, '0 bytes'], [1, '1 byte'], [2, '2 bytes'], [24, '24 bytes'], [999, '999 bytes'],
        [1000, '1 KB'], [1500, '1.5 KB'], [1999, '2 KB'], [9949, '9.9 KB'], [9950, '10 KB'], [10499, '10 KB'], [10500, '11 KB'],
        [200000, '200 KB'], [999499, '999 KB'], [999999, '1 MB'], [1000000, '1 MB'], [1234567, '1.2 MB'], [25000000, '25 MB'],
        [-5, '0 bytes'], [NaN, '0 bytes'], [Infinity, '0 bytes'], ['12', '0 bytes'], [24.9, '24 bytes'],
    ];
    for (const [bytes, words] of cases) assert.equal(T.sizeText(bytes), words, String(bytes));
});

test('a file path goes into an address with each part encoded and the slashes kept', () => {
    assert.equal(T.encodePath('index.html'), 'index.html');
    assert.equal(T.encodePath('notes/a.txt'), 'notes/a.txt');
    assert.equal(T.encodePath('a b/' + cp(0xfc) + '.txt'), 'a%20b/%C3%BC.txt');
    assert.equal(T.encodePath('x#y?z%.txt'), 'x%23y%3Fz%25.txt');
    assert.equal(T.encodePath('a/b/c/d.txt'), 'a/b/c/d.txt');
    assert.equal(T.encodePath(undefined), '');
    assert.equal(T.encodePath(null), '');
});

test('a file name is the last part of its path', () => {
    assert.equal(T.fileName('a/b/c.txt'), 'c.txt');
    assert.equal(T.fileName('c.txt'), 'c.txt');
    assert.equal(T.fileName('a/'), '');
    assert.equal(T.fileName(''), '');
    assert.equal(T.fileName(null), '');
});

test('a folder listing keeps files with a path, in order, and reads a bad size as 0', () => {
    assert.deepEqual(T.fileList(undefined), []);
    assert.deepEqual(T.fileList({ path: 'a' }), []);
    const list = T.fileList([
        { path: 'a.html', size: 24 }, null, 'b', { size: 3 }, { path: '', size: 3 }, { path: 'z/c.css', size: '9' },
        { path: 'd.js', size: -4 }, { path: 'e.md', size: 20.7 }, { path: 7, size: 1 },
    ]);
    assert.deepEqual(list, [
        { path: 'a.html', size: 24 }, { path: 'z/c.css', size: 0 }, { path: 'd.js', size: 0 }, { path: 'e.md', size: 20 },
    ]);
});
