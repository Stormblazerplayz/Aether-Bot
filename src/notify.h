// Windows notifications: Aether can read the notifications Windows shows (messages, calendar, updates).
//
// The official API (UserNotificationListener) only works for apps with a package identity, and Aether is a plain
// exe, so Aether reads Windows' own notification list instead: wpndatabase.db in %LOCALAPPDATA%\Microsoft\Windows
// Notifications folder. That file is SQLite and Windows keeps it open, so the reader copies it (with its -wal and -shm) into
// Aether's data folder, opens the copy through the system's SQLite (winsqlite3.dll), reads the rows newer than the
// last one seen, and deletes the copy at once. No Windows permission prompt exists on this route: the switch in
// Settings is the permission, and it is off until the person turns it on.
//
// Everything that arrives is kept in memory only (the latest 100), never written to disk, and is forgotten when the
// switch goes off or Aether closes. Apps the person hides are dropped the moment they arrive.
//
// This file is the part that needs no Windows: reading a toast's words, naming the app, the settings, the in-memory
// feed, the text handed to the model, and the database reader (which loads SQLite at run time, so the same code is
// tested here against a real database file).
#pragma once

#include <filesystem>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"

namespace aether::notify {

inline constexpr size_t kKeep = 100;          // notifications held in memory
inline constexpr size_t kMaxTextChars = 400;  // of one notification's words

struct Item {
    long long id = 0;       // Windows' own row number: only ever goes up
    long long time_ms = 0;  // when it arrived, ms since 1970
    std::string app;        // "Discord"
    std::string title;
    std::string text;
};

// What Settings keeps in notify.json. The on/off switch itself is the "notifications" tool switch.
struct Settings {
    std::string mode = "ask";  // "ask": only when the model asks. "live": new ones also reach the next reply
    bool hide_text = false;    // the model sees the app and the title only
    std::vector<std::string> hidden;  // app names never seen (compared without case)
};
Settings settings_from_json(const Json& j);
Json settings_to_json(const Settings& s);
// Applies {"mode","hideText","hidden":[...]}; throws std::invalid_argument with a message the person can read.
Settings settings_update(const Settings& old, const Json& patch);
bool is_hidden(const Settings& s, const std::string& app);

// ---- reading what Windows wrote

// The words of a toast's XML: the first <text> is the title and the rest are the body, joined with a space.
// Entities are decoded, tags and extra spaces are removed and each part is cut to kMaxTextChars.
struct Toast {
    std::string title;
    std::string text;
};
Toast parse_toast(const std::string& xml);

// A readable app name from Windows' id for the app ("com.squirrel.Discord.Discord" -> "Discord",
// "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App" -> "WhatsAppDesktop"). Never empty.
std::string app_name(const std::string& primary_id);

// A payload that is UTF-16 (with or without a byte order mark) as UTF-8; anything else is returned as it is.
std::string payload_to_utf8(const std::string& raw);

// Windows' time stamps are 100 ns ticks since 1601.
long long filetime_to_ms(long long ticks);

// The minutes this PC's clock is east of UTC right now.
int local_utc_offset_min();
long long now_ms();

// ---- the feed

class Feed {
public:
    // Keeps the item unless the app is hidden or its id is not newer than the last one added. Returns whether kept.
    bool add(const Item& item, const Settings& settings);
    // Newest last. since_ms: only those at or after it. app: only that app (without case; empty for all).
    std::vector<Item> recent(long long since_ms, const std::string& app, size_t limit) const;
    std::vector<Item> after_seq(long long& seq, size_t limit) const;  // the ones added since seq; seq moves on
    long long seq() const;
    void drop_app(const std::string& app);
    void clear();
    size_t size() const;
    long long last_id() const;

private:
    mutable std::mutex lock_;
    std::vector<Item> items_;
    std::vector<long long> seqs_;
    long long next_seq_ = 1;
    long long last_id_ = 0;
};

// "Discord - Maya: are you on tonight? (14:05)" per item, newest last. hide_text leaves out the words.
// utc_offset_min makes the clock times local.
std::string format_items(const std::vector<Item>& items, bool hide_text, int utc_offset_min);

// What the notifications tool answers: the items from the last `minutes`, or a sentence saying there are none.
std::string tool_answer(const Feed& feed, const Settings& settings, int minutes, const std::string& app, int limit,
                        long long now_ms, int utc_offset_min, const std::string& reader_error);

// The note that rides with the next reply in "live" mode: what arrived since the last reply. Empty when nothing did.
std::string live_note(const Feed& feed, const Settings& settings, long long& told_seq, int utc_offset_min);

// ---- the reader

struct Row {
    long long id = 0;
    long long arrival_ms = 0;
    std::string app_id;
    std::string payload;  // UTF-8 XML
};

class Reader {
public:
    // db: the live wpndatabase.db. work: a folder Aether owns, for the short-lived copy.
    Reader(std::filesystem::path db, std::filesystem::path work) : db_(std::move(db)), work_(std::move(work)) {}

    // The newest row number in Windows' list (0 for none). Nothing and error set if it cannot be read.
    std::optional<long long> newest_id(std::string& error);
    // Toast rows with an id above after_id, oldest first, at most 200. Nothing and error set if it cannot be read.
    std::optional<std::vector<Row>> read_after(long long after_id, std::string& error);

    // Where Windows keeps the file for this account, or empty when unknown.
    static std::filesystem::path default_db();

private:
    template <class F> bool with_copy(std::string& error, F&& f);
    std::filesystem::path db_, work_;
    // The last file sizes and times seen, so an unchanged list is not copied again.
    std::string stamp_;
    std::optional<long long> cached_newest_;
};

// Turns rows into items (skipping rows with no words at all). Pure.
std::vector<Item> items_from_rows(const std::vector<Row>& rows);

}  // namespace aether::notify
