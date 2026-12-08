// Tests for web/agent.js: the rules for the Console agent that answers every bot (Settings, Console).
// Run with: node --test tests/test_agent.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const A = require('../web/agent.js');

// The limits and the rule come from the engine's own source, so the page cannot drift from it.
const config = fs.readFileSync(path.join(ROOT, 'src', 'config.h'), 'utf8');
const chooser = fs.readFileSync(path.join(ROOT, 'src', 'console.cpp'), 'utf8');
const number = (name) => Number(new RegExp('inline constexpr size_t ' + name + ' = (\\d+);').exec(config)[1]);

test('the limits here are the limits of the engine', () => {
  assert.equal(A.MAX_ID, number('kConsoleIdChars'));
  assert.equal(A.MAX_NAME, number('kAgentNameChars'));
  assert.equal(A.MAX_ID, 120);
  assert.equal(A.MAX_NAME, 60);
});

test('the rule for a chat is the one choose_console uses in the engine', () => {
  assert.ok(chooser.includes('if (bot_on) {'), 'the bot switch wins first');
  assert.ok(chooser.includes('!in_team && !local_model'), 'a team chat and a model here are left out');
  assert.ok(chooser.includes('!all.agent_id.empty() && !all.environment_id.empty()'), 'both ids are needed');
});

test('normalize keeps good values and sets wrong ones right', () => {
  assert.deepEqual(A.normalize(null), { allBots: false, agentId: '', environmentId: '', agentName: '' });
  assert.deepEqual(A.normalize(undefined), { allBots: false, agentId: '', environmentId: '', agentName: '' });
  assert.deepEqual(
    A.normalize({ allBots: true, agentId: '  agent_1 ', environmentId: 'env_1', agentName: 'Lightning' }),
    { allBots: true, agentId: 'agent_1', environmentId: 'env_1', agentName: 'Lightning' });
  assert.equal(A.normalize({ allBots: true, agentId: 'agent_1', environmentId: '' }).allBots, false, 'no environment, no on');
  assert.equal(A.normalize({ allBots: true, agentId: '', environmentId: 'env_1' }).allBots, false, 'no agent, no on');
  assert.equal(A.normalize({ allBots: 'yes', agentId: 5 }).allBots, false, 'a text "yes" is not on');
  assert.equal(A.normalize({ allBots: 'yes', agentId: 5 }).agentId, '', 'a number is not an id');
});

test('normalize cuts long ids and names to the engine limits', () => {
  const long = 'a'.repeat(200);
  const out = A.normalize({ allBots: true, agentId: long, environmentId: long, agentName: 'n'.repeat(100) });
  assert.equal(out.agentId.length, 120);
  assert.equal(out.environmentId.length, 120);
  assert.equal(out.agentName.length, 60);
});

test('pickAgent suggests Lightning in any capitals, else the only agent, else nothing', () => {
  assert.equal(A.pickAgent([{ id: 'agent_a', name: 'Other' }, { id: 'agent_b', name: ' lightning ' }]), 'agent_b');
  assert.equal(A.pickAgent([{ id: 'agent_a', name: 'LIGHTNING' }, { id: 'agent_b', name: 'Lightning 2' }]), 'agent_a');
  assert.equal(A.pickAgent([{ id: 'agent_a', name: 'X' }]), 'agent_a');
  assert.equal(A.pickAgent([{ id: 'a', name: 'X' }, { id: 'b', name: 'Y' }]), '');
  assert.equal(A.pickAgent([]), '');
  assert.equal(A.pickAgent(null), '');
  assert.equal(A.pickAgent([null, { id: '' }, { id: 'agent_z', name: 'Lightning' }]), 'agent_z');
});

test('pickEnvironment keeps the chosen one while it is there, else the only one, else nothing', () => {
  const two = [{ id: 'env_1' }, { id: 'env_2' }];
  assert.equal(A.pickEnvironment(two, 'env_2'), 'env_2');
  assert.equal(A.pickEnvironment(two, 'env_9'), '');
  assert.equal(A.pickEnvironment([{ id: 'env_1' }], 'env_9'), 'env_1');
  assert.equal(A.pickEnvironment([{ id: 'env_1' }], ''), 'env_1');
  assert.equal(A.pickEnvironment([], 'env_1'), '');
  assert.equal(A.pickEnvironment(undefined, ''), '');
});

test('routeFor: the bot switch first, then the switch for all bots, never team chats or models here', () => {
  const on = { allBots: true, agentId: 'agent_1', environmentId: 'env_1', agentName: 'Lightning' };
  const off = { allBots: false, agentId: 'agent_1', environmentId: 'env_1', agentName: 'Lightning' };
  const ownOn = { consoleAgent: { on: true } };
  const ownOff = { consoleAgent: { on: false } };
  assert.equal(A.routeFor(off, null, {}), '');
  assert.equal(A.routeFor(on, null, {}), 'default');
  assert.equal(A.routeFor(on, ownOff, {}), 'default', 'a bot switch that is off does not block the default');
  assert.equal(A.routeFor(on, null, { team: true }), '', 'a team chat is left out');
  assert.equal(A.routeFor(on, null, { local: true }), '', 'a model on this PC is left out');
  assert.equal(A.routeFor(off, ownOn, { local: true }), 'bot', 'the bot switch wins everywhere');
  assert.equal(A.routeFor(on, ownOn, { team: true }), 'bot', 'the bot switch wins over the default');
  assert.equal(A.routeFor({ allBots: true, agentId: 'agent_1', environmentId: '' }, null, {}), '', 'no environment, no route');
});

test('label is the saved name, else the id, else Lightning', () => {
  assert.equal(A.label({ agentName: 'Lightning', agentId: 'agent_1' }), 'Lightning');
  assert.equal(A.label({ agentId: 'agent_1' }), 'agent_1');
  assert.equal(A.label({}), 'Lightning');
  assert.equal(A.label(null), 'Lightning');
});

test('summary says what is on and what is off', () => {
  assert.equal(A.summary({ allBots: false }), A.TEXT.off);
  assert.equal(A.summary(null), A.TEXT.off);
  assert.equal(A.summary({ allBots: true, agentId: 'agent_1', environmentId: 'env_1', agentName: 'Lightning' }),
    'On. Every bot answers through Lightning, except a team chat and a model on this PC.');
});

test('body builds the saved choice, with the name of the agent chosen', () => {
  const agents = [{ id: 'agent_1', name: 'Lightning' }, { id: 'agent_2', name: 'Spare' }];
  assert.deepEqual(A.body(true, 'agent_1', 'env_1', agents, {}),
    { allBots: true, agentId: 'agent_1', environmentId: 'env_1', agentName: 'Lightning' });
  assert.equal(A.body(true, 'agent_1', 'env_1', [], { agentId: 'agent_1', agentName: 'Kept' }).agentName, 'Kept',
    'the saved name stays while the saved agent is chosen');
  assert.equal(A.body(true, 'agent_2', 'env_1', [{ id: 'agent_1', name: 'Lightning' }],
    { agentId: 'agent_1', agentName: 'Lightning' }).agentName, '', 'a new agent with no name found gets no name');
  assert.deepEqual(A.body(false, '', '', [], {}),
    { allBots: false, agentId: '', environmentId: '', agentName: '' });
  assert.equal(A.body(true, 'agent_1', 'env_1', [{ id: 'agent_1', name: 'n'.repeat(90) }], {}).agentName.length, 60);
});

test('the module has no page in it', () => {
  const code = fs.readFileSync(path.join(ROOT, 'web', 'agent.js'), 'utf8')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/document|window\.|localStorage|fetch\(/.test(code));
});
