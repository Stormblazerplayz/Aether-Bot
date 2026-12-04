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
