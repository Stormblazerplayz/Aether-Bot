// The Console agent that answers every bot (Settings, Console). This file holds the rules the page follows: which agent
// to suggest when the person presses Find, how a saved choice is read back, which chats the choice answers (the same
// rule as choose_console in src/console.cpp), and the sentences the page says. The engine has the last word: it checks
// the ids again and decides for every message. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherAgent = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The limits of the saved names and ids (src/config.h: kConsoleIdChars, kAgentNameChars).
  const MAX_ID = 120;
  const MAX_NAME = 60;
  const SUGGESTED_NAME = 'Lightning';

  const TEXT = {
    off: 'Off. Each bot answers the way it always did: through Claude with its own model, unless the bot has its own Console agent.',
    needAgent: 'Press Find, then pick an agent and an environment.',
    found: 'Pick an agent and an environment, then press Save.',
    noneFound: 'The Console has no agent or no environment yet. Make one there, then press Find again.',
    looking: 'Looking for your agents...',
    saved: 'Saved.',
    savedOff: 'Saved. Every bot answers the usual way again.',
  };

  const text = (value) => (typeof value === 'string' ? value : '');

  // A saved choice as the page keeps it, with wrong types set right. "On" needs both ids, as it does in the engine.
  function normalize(raw) {
    const value = raw && typeof raw === 'object' ? raw : {};
    const agentId = text(value.agentId).trim().slice(0, MAX_ID);
    const environmentId = text(value.environmentId).trim().slice(0, MAX_ID);
    return {
      allBots: value.allBots === true && agentId !== '' && environmentId !== '',
      agentId: agentId,
      environmentId: environmentId,
      agentName: text(value.agentName).trim().slice(0, MAX_NAME),
    };
  }

  // The agent to suggest: the one named Lightning (any capitals), else the only one, else nothing (the person chooses).
  function pickAgent(agents) {
    const list = (Array.isArray(agents) ? agents : []).filter((a) => a && typeof a.id === 'string' && a.id);
    const named = list.find((a) => text(a.name).trim().toLowerCase() === SUGGESTED_NAME.toLowerCase());
    if (named) return named.id;
    return list.length === 1 ? list[0].id : '';
  }

  // The environment to suggest: the one already chosen if it is still there, else the only one, else nothing.
  function pickEnvironment(environments, chosen) {
    const list = (Array.isArray(environments) ? environments : []).filter((e) => e && typeof e.id === 'string' && e.id);
    if (chosen && list.some((e) => e.id === chosen)) return chosen;
    return list.length === 1 ? list[0].id : '';
  }

  // Which Console agent answers a chat: 'bot' (the bot's own), 'default' (the one for all bots) or '' (neither). Mirrors
  // choose_console: the bot's own switch wins; the default does not answer a team chat or a model on this PC.
  function routeFor(value, bot, where) {
    if (bot && bot.consoleAgent && bot.consoleAgent.on === true) return 'bot';
    const all = normalize(value);
    const here = where || {};
    if (all.allBots && !here.team && !here.local) return 'default';
    return '';
  }

  // The agent's name for a label: its saved name, else its id.
  function label(value) {
    const all = normalize(value);
    return all.agentName || all.agentId || SUGGESTED_NAME;
  }

  // The words under the switch, for the saved choice.
  function summary(value) {
    const all = normalize(value);
    if (!all.allBots) return TEXT.off;
    return 'On. Every bot answers through ' + label(all) + ', except a team chat and a model on this PC.';
  }

  // The body to save: the switch, and the ids with the name that goes with the agent chosen (the name found by Find, or
  // the saved one while the saved agent is still the one chosen).
  function body(on, agentId, environmentId, agents, saved) {
    const was = normalize(saved);
    let name = '';
    if (agentId && agentId === was.agentId) name = was.agentName;
    else if (agentId) {
      const found = (Array.isArray(agents) ? agents : []).find((a) => a && a.id === agentId);
      name = found && found.name ? text(found.name).trim().slice(0, MAX_NAME) : '';
    }
    return { allBots: on === true, agentId: text(agentId), environmentId: text(environmentId), agentName: name };
  }

  return { MAX_ID, MAX_NAME, SUGGESTED_NAME, TEXT, normalize, pickAgent, pickEnvironment, routeFor, label, summary, body };
});
