'use strict';
/* Team rules for the page: the limits and the messages of src/team.cpp, so the team editor refuses a team the way
 * the server does, before anything is sent, and the small rules of a team's project (its task records and its files)
 * that the project board uses. The functions are pure: app.js calls them, and tests/test_teams.js runs them in Node.
 * Plain browser JavaScript, loaded before app.js.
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

    // ---- the project of a team chat: the task records a team keeps and the files its bots wrote (src/team.h)

    const TASKS_MAX = 60; // kMaxTasks: a chat keeps its newest 60 task records
    const ROUNDS_MAX = 3; // kTaskRounds: a part is tried at most 3 times (the first try, and two send-backs)
    const STATUSES = ['working', 'done', 'failed', 'stopped'];
    const STATUS_TEXT = { working: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
    const MIDDLE_DOT = '·';

    function textOf(value) {
        return typeof value === 'string' ? value : '';
    }

    // One task record as the page uses it: always the same fields, whatever the saved chat holds. Null for a record that
    // is not an object or has no id, which the server skips too. A status the page does not know reads as "stopped".
    // A task the lead sent back has a round from 2 to ROUNDS_MAX and the id of the task it came from (redoOf); any other
    // round reads as 1, the first try, which has no redoOf.
    function normalizeTask(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const id = textOf(raw.id);
        if (!id) return null;
        const tools = [];
        if (Array.isArray(raw.tools)) {
            for (const tool of raw.tools) {
                if (!tool || typeof tool !== 'object') continue;
                const name = textOf(tool.name);
                const label = textOf(tool.label) || name;
                if (label) tools.push({ name: name, label: label, ok: tool.ok === true, summary: textOf(tool.summary) });
            }
        }
        const files = [];
        if (Array.isArray(raw.files)) {
            for (const file of raw.files) {
                if (typeof file === 'string' && file !== '' && files.indexOf(file) === -1) files.push(file);
            }
        }
        const round = Number.isInteger(raw.round) && raw.round >= 2 && raw.round <= ROUNDS_MAX ? raw.round : 1;
        return {
            id: id,
            to: textOf(raw.to),
            name: textOf(raw.name),
            text: textOf(raw.text),
            status: STATUSES.indexOf(raw.status) !== -1 ? raw.status : 'stopped',
            round: round,
            redoOf: round > 1 ? textOf(raw.redo_of) : '',
            tools: tools,
            files: files,
            note: textOf(raw.note),
            created: textOf(raw.created),
            finished: textOf(raw.finished),
        };
    }

    // The task records of a chat, oldest first, each cleaned by normalizeTask. Records that will not do and repeats of
    // an id are left out; the newest TASKS_MAX stay.
    function taskList(value) {
        const out = [];
        const seen = new Set();
        if (!Array.isArray(value)) return out;
        for (const raw of value) {
            const task = normalizeTask(raw);
            if (!task || seen.has(task.id)) continue;
            seen.add(task.id);
            out.push(task);
        }
        return out.slice(-TASKS_MAX);
    }

    // The list with a task put in, the way the server keeps it: a record with the same id is replaced, else the task goes
    // at the end, and the newest TASKS_MAX stay. A task that will not do leaves the list as it was.
    function withTask(list, raw) {
        const base = taskList(list);
        const task = normalizeTask(raw);
        if (!task) return base;
        const at = base.findIndex((item) => item.id === task.id);
        if (at === -1) base.push(task);
        else base[at] = task;
        return base.slice(-TASKS_MAX);
    }

    function statusText(status) {
        return STATUS_TEXT[status] || STATUS_TEXT.stopped;
    }

    // How many tasks are in each state, and how many there are.
    function taskCounts(list) {
        const counts = { working: 0, done: 0, failed: 0, stopped: 0, total: 0 };
        for (const task of taskList(list)) {
            counts[task.status] += 1;
            counts.total += 1;
        }
        return counts;
    }

    // How many parts the lead sent back with fixes. Each part is counted once per send-back, by the task that was sent
    // back, and only a send-back that is working or done counts: one that failed or was stopped sent nothing back (the
    // lead may send the same task again, and that try is the one that counts), so a part tried three times in a row is
    // still one send-back, and a part sent back in round 2 and again in round 3 is two.
    function sentBackCount(list) {
        const sentBack = new Set();
        for (const task of taskList(list)) {
            if (task.round > 1 && (task.status === 'working' || task.status === 'done')) {
                sentBack.add(task.redoOf || task.id);
            }
        }
        return sentBack.size;
    }

    // The words for a task's round, or '' for a first try: "Round 2 of 3".
    function roundText(task) {
        const round = task && Number.isInteger(task.round) && task.round > 1 && task.round <= ROUNDS_MAX ? task.round : 1;
        return round > 1 ? 'Round ' + round + ' of ' + ROUNDS_MAX : '';
    }

    function plural(count, one, many) {
        return count + ' ' + (count === 1 ? one : many);
    }

    // The line under the board's heading: "3 tasks . 1 working . 1 sent back . 2 files", or "Nothing here yet".
    function projectSummary(list, fileCount) {
        const counts = taskCounts(list);
        const sentBack = sentBackCount(list);
        const parts = [];
        if (counts.total) parts.push(plural(counts.total, 'task', 'tasks'));
        if (counts.working) parts.push(counts.working + ' working');
        if (counts.failed) parts.push(counts.failed + ' failed');
        if (sentBack) parts.push(sentBack + ' sent back');
        const files = Number.isFinite(fileCount) && fileCount > 0 ? Math.floor(fileCount) : 0;
        if (files) parts.push(plural(files, 'file', 'files'));
        return parts.length ? parts.join(' ' + MIDDLE_DOT + ' ') : 'Nothing here yet';
    }

    // A file's size the way the page says it: "1 byte", "24 bytes", "1.5 KB", "12 KB", "1.2 MB". A thousand bytes make a
    // KB, the same count the server uses for the biggest file it shows (200000 bytes).
    function sizeText(bytes) {
        const n = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0;
        if (n === 1) return '1 byte';
        if (n < 1000) return n + ' bytes';
        // One decimal below 10, none from 10 on ("9.9 KB", then "10 KB", never "10.0 KB").
        const round = (value) => (value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value));
        const kb = round(n / 1000);
        if (kb < 1000) return kb + ' KB';
        return round(n / 1000000) + ' MB';
    }

    // A path in a chat's folder as it goes into an address (/api/chats/<id>/file/<this>). Each part is encoded on its own,
    // so a "/" stays a "/" and a space, "#", "?" or "%" cannot change what the address means.
    function encodePath(path) {
        return textOf(path).split('/').map((part) => encodeURIComponent(part)).join('/');
    }

    // The last part of a path: the file's own name, which is also the name a download is saved under.
    function fileName(path) {
        const parts = textOf(path).split('/');
        return parts[parts.length - 1];
    }

    // The folder listing the server sends ([{path, size}]) as a clean list in the same order. An entry that is not a
    // file with a path is left out, and a size that is not a number reads as 0.
    function fileList(value) {
        const out = [];
        if (!Array.isArray(value)) return out;
        for (const item of value) {
            if (!item || typeof item !== 'object' || typeof item.path !== 'string' || item.path === '') continue;
            const size = Number.isFinite(item.size) && item.size > 0 ? Math.floor(item.size) : 0;
            out.push({ path: item.path, size: size });
        }
        return out;
    }

    const api = {
        TASKS_MAX: TASKS_MAX,
        ROUNDS_MAX: ROUNDS_MAX,
        STATUSES: STATUSES,
        normalizeTask: normalizeTask,
        taskList: taskList,
        withTask: withTask,
        statusText: statusText,
        taskCounts: taskCounts,
        sentBackCount: sentBackCount,
        roundText: roundText,
        projectSummary: projectSummary,
        sizeText: sizeText,
        encodePath: encodePath,
        fileName: fileName,
        fileList: fileList,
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
