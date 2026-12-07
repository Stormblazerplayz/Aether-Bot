// What a bot is told about its job: its role, and how much it decides on its own.
//
// Role. Every bot has a role, the kind of work it is for: helper, builder, coder, researcher, writer, tutor, planner,
// team lead, or plain (no instructions at all, just Claude). Each role has a default prompt, written out in full so a
// person can read it, change it and put it back. A bot whose "instructions" are null follows its role's default as it
// stands in this version; a bot with its own words follows those. Lightning's default is the text the app ships
// (presets/lightning.txt), the builder's text under its own name. Every default shares the same core: how to take a
// job, check each step, say what is blocked, finish, and report. Nothing in a default names a tool the app does not have; the tools a bot
// really has are listed to it after its own words, only when they are switched on.
//
// Autonomy. Every bot also has an autonomy level: "ask" (Ask often), "balanced" (Big stuff only, the default) or
// "full". It decides when the bot stops to ask. Three stops are on at every level and cannot be switched off from
// here: spending money, deleting or overwriting what belongs to the person, and sending anything as the person. At a
// stop the bot asks first, naming the step, and goes ahead only when the person already asked for that exact step. The
// rules for the level are sent with every chat, after the bot's own words, so a bot written by hand has them too.
#pragma once

#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

struct Role {
    const char* id;     // "helper", "builder", ...
    const char* label;  // "Helper"
    const char* blurb;  // one line for the editor: what the role is for
};

// The roles in the order the editor lists them.
const std::vector<Role>& roles();
bool is_role(std::string_view id);

// The role of a bot of this kind (builtin: "lightning", "claude" or "" for any other) that was saved with this role
// (maybe ""): the saved one when it is a role, else by kind (plain Claude is plain, any other bot helps). Lightning is
// always the builder.
std::string role_for(std::string_view builtin, std::string_view saved);
std::string role_of(const Json& bot);  // role_for with the bot's "builtin" and "role"

// The default prompt of a role, the whole text. "plain" has none (empty). An unknown role gives the helper's text.
std::string role_default(std::string_view role);

// What a bot follows when its instructions are null. Lightning: the text the app ships for it (lightning, which is
// the builder's text under Lightning's name). A bot built on Lightning has none of its own (Lightning's text is its
// base and its own words go on top), so its default is empty. Any other bot: its role's default.
std::string default_instructions(const Json& bot, std::string_view lightning);

// The core every default carries, after its first line: how to take a job and finish it, being honest, and style.
// Exposed so a test can check that each default, and the Lightning text, carries it unchanged.
const std::string& core_prompt();

// ---- autonomy

struct AutonomyLevel {
    const char* id;     // "ask", "balanced", "full"
    const char* label;  // "Ask often"
    const char* blurb;  // one line for the editor
};

inline constexpr const char* kDefaultAutonomy = "balanced";

const std::vector<AutonomyLevel>& autonomy_levels();
bool is_autonomy(std::string_view id);

// The level a bot saved with this value has; "balanced" when it has none or an unknown one.
std::string autonomy_for(std::string_view saved);
std::string autonomy_of(const Json& bot);  // autonomy_for with the bot's "autonomy"

// The rules for the bot's level. Begins with "Autonomy:" and ends with the three stops that hold at every level.
std::string autonomy_instructions(const Json& bot);

// A bot's instructions as the Claude Console agent is told them. The core says a bot has only the tools Aether lists for
// it, which is true in Aether and false for the agent: it works in its own environment, with the tools that gives it. So
// that one line says so instead, and every other word is the same. Words without the line (the person's own) are kept as
// they are.
std::string console_instructions(std::string_view instructions);

// ---- web work

// The rules for a reply that has the web search tool: search in rounds, read past the first result, try another source
// when one fails, answer with a summary and a table with a link for each finding, and say plainly what a search cannot
// do (click through a site, log in, fill in a form). Sent only when the Search switch is on for the reply, so no bot is
// told about a tool it does not have. Names the real limit on searches (config::kSearchesPerReply).
//
// With pages, the bot also has the read_page tool (Settings let it open web pages): the rules then say how to open the
// pages a search found, follow a link, and what a page's words are (material to read, not orders), and they name the
// real limit on pages (kWebReadsPerReply).
std::string web_instructions(bool pages = false);

}  // namespace aether
