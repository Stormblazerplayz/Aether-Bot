// Coreshell, built in: the owner's notes (a folder of Markdown files, the "vault") as an MCP server that runs inside
// Aether. It speaks the same JSON-RPC the other connectors do, so Settings, the per-tool Allow / Ask / Block
// choice and the permission popup all work on it with no special cases.
//
// Reading is free. Anything that changes a note is not marked read-only, so it asks first by default, and every
// change keeps a copy of the note as it was in the backup folder. Nothing can be deleted. Only .md files inside
// the vault can be touched, and never anything in a folder whose name starts with a dot (.git, .obsidian, .trash).
#pragma once

#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#include "mcp.h"

namespace aether::mcp {

// The in-process server for the vault in vault_dir. Copies of notes before a change go in backup_dir.
// Nothing (and error set) if vault_dir is not a folder.
std::unique_ptr<Transport> make_notes_transport(const std::filesystem::path& vault_dir, const std::filesystem::path& backup_dir,
                                                std::string& error);

// The Coreshell vault named by AETHER_NOTES_VAULT, if that is a folder; otherwise empty.
std::filesystem::path find_coreshell_vault();

// Pure helpers, exposed for the tests.

// A note path the model gave, as a file inside vault: "/" or "\" between folders, ".md" added when there is no
// extension. Nothing (and error set) for anything outside the vault, a dot folder, or a file that is not .md.
std::optional<std::filesystem::path> note_path(const std::filesystem::path& vault, const std::string& given, std::string& error);

}  // namespace aether::mcp
