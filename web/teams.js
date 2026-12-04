'use strict';
/* Team rules for the page: the limits and the messages of src/team.cpp, so the team editor refuses a team the way
 * the server does, before anything is sent. The functions are pure: app.js calls them, and tests/test_teams.js runs
 * them in Node. Plain browser JavaScript, loaded before app.js.
 */
(function (root) {
    'use strict';

    // The limits. The server has the same numbers (kMinTeamBots, kMaxTeamBots and kMaxTeamNameChars in src/config.h).
    const NAME_MAX = 40;
    const BOTS_MIN = 2;
    const BOTS_MAX = 5;

    // The spaces the server trims from a name (is_space_cp in src/util.cpp). JavaScript's trim() keeps some of them
    // out and takes others in, so the page keeps the server's own list. The code points are numbers, so the list
    // reads the same in every editor.
    function isSpace(code) {
        return (code >= 0x09 && code <= 0x0d) || (code >= 0x1c && code <= 0x20) || code === 0x85 ||
            code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 ||
            code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
    }

    // The text without the spaces at either end, trimmed the same way the server trims it.
    function trimText(text) {
        const chars = Array.from(text === undefined || text === null ? '' : String(text));
        let start = 0;
        let end = chars.length;
        while (start < end && isSpace(chars[start].codePointAt(0))) start += 1;
        while (end > start && isSpace(chars[end - 1].codePointAt(0))) end -= 1;
        return chars.slice(start, end).join('');
    }

    // A control character in the trimmed name. The server refuses it rather than cleaning it up, so the page does too.
    function hasControl(text) {
        for (const ch of text) {
            const code = ch.codePointAt(0);
            if (code < 0x20 || code === 0x7f) return true;
        }
        return false;
    }

    // The name a team knows a bot by: trimmed, with ASCII capitals in lower case, as the server keys it (hand_off
    // matches names the same way). Other letters keep their case, so an accented capital is another letter.
    function teamNameKey(name) {
        return trimText(name).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
    }

    function problem(message) {
        return { ok: false, message: message };
    }

    // True when the bot answers through the Claude Console. Such a bot cannot join a team: its session is its own.
    function consoleBot(bot) {
        return !!(bot && bot.consoleAgent && bot.consoleAgent.on === true);
    }

    // The first problem with a team, worded as the server words it, or {ok: true, message: ''} when all is well.
    // The checks run in the server's order, so the same mistake gets the same words. The form has the name, the bot
    // ids with the lead first, and bots_meta: the bots the page knows, each with its consoleAgent.
    function validateTeamForm(form) {
        const source = form || {};
        const name = trimText(source.name);
        if (!name) return problem('Give the team a name.');
        if (hasControl(name)) return problem('The team name cannot contain control characters. Remove them.');
        if (Array.from(name).length > NAME_MAX) {
            return problem('The team name can be at most ' + NAME_MAX + ' characters. Shorten it.');
        }
        const bots = Array.isArray(source.bots) ? source.bots : [];
        if (bots.length < BOTS_MIN || bots.length > BOTS_MAX) {
            return problem('A team needs ' + BOTS_MIN + ' to ' + BOTS_MAX + ' bots: the lead and 1 to ' +
                (BOTS_MAX - 1) + ' teammates.');
        }
        const roster = Array.isArray(source.bots_meta) ? source.bots_meta : [];
        const seen = new Set();
        const names = new Set();
        for (const id of bots) {
            const bot = typeof id === 'string' ? roster.find((entry) => entry && entry.id === id) : undefined;
            if (!bot) return problem('That bot no longer exists. Pick the bots again.');
            if (seen.has(id)) return problem('Each bot can be in the team only once. Pick each bot once.');
            seen.add(id);
            if (consoleBot(bot)) {
                const who = String(bot.name || '');
                const rest = ' answers through a Console agent, which cannot join a team. Turn that off first.';
                return problem(who + rest);
            }
            // The lead and the teammates are told apart by name, so a name may be used once in a team.
            const key = teamNameKey(bot.name);
            if (names.has(key)) {
                const same = String(bot.name || '');
                return problem('Two bots in the team have the same name: ' + same + '. Rename one of them first.');
            }
            names.add(key);
        }
        return { ok: true, message: '' };
    }

    // "Lead: Ada", the line that names a team's lead. botsById gives the bot for an id, or undefined when it is gone.
    function teamLabel(team, botsById) {
        const ids = team && Array.isArray(team.bots) ? team.bots : [];
        const lead = ids.length && typeof botsById === 'function' ? botsById(ids[0]) : undefined;
        return 'Lead: ' + (lead && lead.name ? lead.name : 'unknown bot');
    }

    const api = {
        NAME_MAX: NAME_MAX,
        BOTS_MIN: BOTS_MIN,
        BOTS_MAX: BOTS_MAX,
        trimText: trimText,
        teamNameKey: teamNameKey,
        validateTeamForm: validateTeamForm,
        consoleBot: consoleBot,
        teamLabel: teamLabel,
    };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AetherTeams = api;
})(typeof self !== 'undefined' ? self : this);
