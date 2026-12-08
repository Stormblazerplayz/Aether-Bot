// Share a bot: a bot's own words (name, look, role, instructions, starter buttons, two switches, how much it decides on
// its own) as one small file, and the reverse. The file never holds a key, a chat, a memory note, a Console agent or a team, and an import never takes any of
// those in. It only fills in the bot editor; nothing is saved until the person presses Save. No page references: the same
// file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./companions.js'));
  else root.AetherShare = factory(root.AetherCompanions);
})(typeof self !== 'undefined' ? self : this, function (CO) {
  'use strict';

  const FORMAT = 'aether-bot';
  const VERSION = 1;
  const MAX_FILE = 200000; // bytes: far more than any bot needs, so a wrong file is refused early
  const CLAUDE_MODEL = /^claude-[a-z0-9.-]+$/; // only a Claude model id travels; a model on one PC does not

  // The words the bot is told on its own, as the editor shows them: its own, or else the default it follows. A bot built
  // on Lightning has none of its own unless it has written some.
  function wordsOf(bot) {
    if (typeof bot.instructions === 'string') return bot.instructions;
    if (bot.lightning === true) return '';
    return typeof bot.defaultInstructions === 'string' ? bot.defaultInstructions : '';
  }

  // The fields a file may hold, and nothing else. Anything else in a file is dropped. The words are written out in full,
  // so the file means the same thing in any version of Aether; the role and the level are there for the editor to pick up.
  function exportBot(bot) {
    if (!bot || bot.builtin) return null; // the built-in bots are not files: they come with Aether
    const starters = Array.isArray(bot.starters) ? bot.starters.filter((s) => typeof s === 'string') : [];
    const out = {
      format: FORMAT,
      version: VERSION,
      bot: {
        name: String(bot.name || ''),
        color: String(bot.color || ''),
        icon: String(bot.icon || ''),
        instructions: wordsOf(bot),
        starters: starters.slice(0, CO.MAX_STARTERS),
        proactive: bot.proactive === true,
        lightning: bot.lightning === true,
      },
    };
    if (typeof bot.role === 'string' && bot.role !== '') out.bot.role = bot.role;
    if (typeof bot.autonomy === 'string' && bot.autonomy !== '') out.bot.autonomy = bot.autonomy;
    if (typeof bot.model === 'string' && CLAUDE_MODEL.test(bot.model)) out.bot.model = bot.model;
    return out;
  }

  // The file text for a bot: pretty JSON with a line break at the end.
  function fileText(bot) {
    const data = exportBot(bot);
    return data ? JSON.stringify(data, null, 2) + '\n' : '';
  }

  // Reads a file's text. Returns { ok: true, fields } where fields can be put into the bot editor, or { ok: false, problem }.
  // colors and icons are the lists the engine allows. existingNames are the names of the bots already here: a name that
  // is taken comes back with a number after it, as a companion's does. roles and levels are the ids of the roles and of
  // the autonomy levels the engine has: a file that names one that is not on the list is refused, and without a list the
  // role and level in a file are left out.
  function importText(text, colors, icons, existingNames, roles, levels) {
    if (typeof text !== 'string') return fail('The file is empty.');
    if (text.length > MAX_FILE) return fail('This file is too big to be a bot.');
    if (text.trim() === '') return fail('The file is empty.');
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return fail('This file is not a bot file: it is not readable JSON.');
    }
    if (!data || typeof data !== 'object' || data.format !== FORMAT) return fail('This is not an Aether bot file.');
    if (data.version !== VERSION) return fail('This bot file is from another version of Aether.');
    const bot = data.bot;
    if (!bot || typeof bot !== 'object') return fail('The bot file has no bot in it.');
    const name = typeof bot.name === 'string' ? bot.name.trim() : '';
    if (name === '') return fail('The bot file has no name.');
    if (name.length > CO.MAX_NAME) return fail('The bot name is longer than ' + CO.MAX_NAME + ' characters.');
    if (typeof bot.instructions !== 'string') return fail('The bot file has no instructions.');
    if (bot.instructions.length > CO.MAX_INSTRUCTIONS) return fail('The instructions are longer than ' + CO.MAX_INSTRUCTIONS + ' characters.');
    if (!Array.isArray(bot.starters)) return fail('The starter buttons must be a list.');
    if (bot.starters.length > CO.MAX_STARTERS) return fail('A bot has at most ' + CO.MAX_STARTERS + ' starter buttons.');
    for (const starter of bot.starters) {
      if (typeof starter !== 'string' || starter.trim() === '') return fail('A starter button is empty.');
      if (starter.length > CO.MAX_STARTER) return fail('A starter button is longer than ' + CO.MAX_STARTER + ' characters.');
    }
    const color = typeof bot.color === 'string' ? bot.color : '';
    const icon = typeof bot.icon === 'string' ? bot.icon : '';
    if (!colors.includes(color)) return fail('The colour "' + color + '" is not one Aether has.');
    if (!icons.includes(icon)) return fail('The icon "' + icon + '" is not one Aether has.');
    if (bot.proactive !== undefined && typeof bot.proactive !== 'boolean') return fail('The proactive switch must be on or off.');
    if (bot.lightning !== undefined && typeof bot.lightning !== 'boolean') return fail('The Lightning switch must be on or off.');
    const role = typeof bot.role === 'string' ? bot.role : '';
    const level = typeof bot.autonomy === 'string' ? bot.autonomy : '';
    if (bot.role !== undefined && Array.isArray(roles) && !roles.includes(role)) {
      return fail('The role "' + String(bot.role) + '" is not one Aether has.');
    }
    if (bot.autonomy !== undefined && Array.isArray(levels) && !levels.includes(level)) {
      return fail('The autonomy level "' + String(bot.autonomy) + '" is not one Aether has.');
    }
    const fields = {
      name: CO.freeName(name, existingNames || []),
      color,
      icon,
      instructions: bot.instructions,
      starters: bot.starters.map((s) => s.trim()),
      proactive: bot.proactive === true,
      lightning: bot.lightning === true,
    };
    if (role !== '' && Array.isArray(roles)) fields.role = role;
    if (level !== '' && Array.isArray(levels)) fields.autonomy = level;
    if (typeof bot.model === 'string' && CLAUDE_MODEL.test(bot.model)) fields.model = bot.model;
    return { ok: true, fields };
  }

  function fail(problem) {
    return { ok: false, problem };
  }

  return { FORMAT, VERSION, MAX_FILE, exportBot, fileText, importText };
});
