# Aether

A chat app for Windows. Talk to Claude with your own Anthropic API key, or to AI models that run
on your own PC. One small `.exe`, written in C++, with a roster of bots you can shape.

![A chat with the Lightning bot](docs/chat.jpg)

## What it does

- **Bots.** A big vertical rail on the left holds your bots. Lightning (a builder) and plain Claude
  come first; add your own with a name, a colour, one of 15 faces, a model and instructions. Every
  bot has its own look and its own chats. See [Bots and icons](#bots-and-icons).
- **Instructions for every bot.** Each bot has its own full, editable instructions: a role (Helper,
  Builder, Coder, Researcher, Writer, Tutor, Planner, Team lead or Plain) with a strong default written
  for the job, **Reset to default**, and a live count of its size. A three-way setting says how much the
  bot decides on its own, and money, deleting and sending as you are off limits at every level. See
  [What a bot is told](#what-a-bot-is-told) and
  [How much a bot decides on its own](#how-much-a-bot-decides-on-its-own).
- **Proactive bots.** Every bot does the whole job, picks a sensible reading of an unclear request
  and tells you which one, and offers buttons under its reply for what to do next. It is a switch in
  the bot's editor. See [Proactive bots](#proactive-bots).
- **Companions and starter buttons.** Twelve ready-made bots (Study Buddy, Story Maker, Code Coach and nine
  more) fill in the New bot window for you, and any bot can have up to four starter buttons on its clean
  chat page. See [Companions and starter buttons](#companions-and-starter-buttons).
- **Skills.** Saved step lists, like *Quiz me* or *Check my spelling*. Turn them on for a bot in its editor, or
  for one chat under the message box. See [Skills](#skills).
- **Routines.** A bot runs a saved prompt every day at a time, or every 15 minutes to a day, while Aether
  is open. Each run is written into the routine's own chat. See [Routines](#routines).
- **The notch.** The pill at the top of the chat shows what is going on: thinking, writing, your
  to-do list, a download, an update, a missing key, an error. Press it for details and its buttons.
- **To-do lists.** A chat can have a list that the bot keeps for you. See [To-do lists](#to-do-lists).
- **Work time.** Under the send bar, pick how long a bot may work on your message: off, from one minute
  to eight hours, or continuous. An ETA shows how far the job has got. See [Work time](#work-time).
- **Think and Search.** Two switches under the send bar. Think shows a summary of what the bot thought
  above its answer. Search lets the bot look things up on the web and shows the searches and the pages it
  used. See [Think and Search](#think-and-search).
- **Reading web pages.** A bot can open the pages a search finds, follow a link on a page, read a long page
  in parts, send a plain search or filter form on the site it is reading (pressing the button of it that it
  needs), and try another source when one fails, then answer with a table that links to each source. It opens only addresses it was really shown, never
  this PC or its network, and it reads text only (no logins, no scripts, nothing sent with POST). See
  [Reading web pages](#reading-web-pages).
- **Read aloud.** A button under every reply reads it out loud with a voice from Windows. Settings has the
  voice, the speed, and a switch that reads new replies by themselves. See [Read aloud](#read-aloud).
- **Bot tools.** Bots can keep notes, set reminders, work out sums, roll dice, read and write files in
  their chat's folder, run your tests, and look back through their own old chats. See [Bot tools](#bot-tools).
- **Notices and sounds.** Notices from bots and reminders show in the app and, if you want, as balloons
  from the taskbar. Sci-fi sounds mark the app's actions, with mute and volume. See
  [Notices and sounds](#notices-and-sounds).
- **The Console agent.** A bot can answer through an agent you made on the Claude Console. It is off
  until you switch it on. See [The Console agent](#the-console-agent).
- **Teams.** A lead bot hands tasks to 1 to 4 teammates and writes the final answer. See [Teams](#teams).
- **An orb in each bot chat** shows what the bot is doing: idle, thinking, writing, working, done or a
  problem. It steps aside when the top bar is narrow (the chat list open on a small window), so the chat's
  title keeps its room.
- **Local AI.** Chat with models on your own PC through Ollama. No key, nothing leaves the PC, and
  the list is sized for a 16 GB machine. See [Local AI](#local-ai).
- **Chats.** Replies stream in, with Stop and Regenerate. A reply that failed has **Try again**, and an error
  about the key or about Local AI has a button that opens the right Settings tab. Search, rename and delete.
  Words you have typed but not sent are kept for each chat and for each bot's clean page, even after a restart.
  **Edit** changes your last message and asks for a new answer to it, and **Copy this chat** puts a whole chat on
  the clipboard as plain text. See [The command palette and edit](#the-command-palette-and-edit).
- **Command palette.** Press **Ctrl+K** anywhere to search your chats, bots, teams, Settings pages and actions by
  typing a few letters, and press Enter to go there. A list shows every shortcut key. See
  [The command palette and edit](#the-command-palette-and-edit).
- **Formatting.** Markdown, tables, and code blocks with a Copy button.
- **Images.** Attach, paste or drop up to 4 per message for Claude (PNG, JPEG, GIF, WEBP; 5 MB each,
  8000 pixels a side at most).
- **Models.** Claude Haiku 5.5 (default), Sonnet 5.5, Opus 5.5 and Fable 5.2, plus any local model.
- **Updates.** Aether updates itself from this repository's Releases. See [Updates](#updates).

| First run | Making a bot |
|:--:|:--:|
| ![The first screen](docs/home.jpg) | ![The new bot window](docs/new-bot.jpg) |

*The pictures were taken against the test stand-ins, so the replies in them are samples.*

## Bots and icons

Press **+** under the bots in the rail to make a bot. Choose a name, a colour and a face, then the
model and the instructions. The face and the colour follow the bot everywhere: the rail, the header,
the chat list, the empty page and every reply.

![The new bot window: the row of companions on top, then the name, the colours and the 15 faces](docs/new-bot.jpg)

| | | | | |
|:--:|:--:|:--:|:--:|:--:|
| Bolt | Spark | Robot | Book | Pencil |
| Code | Rocket | Idea | Science | Maths |
| Music | Art | Games | World | Animals |

- Every face is a friendly, rounded robot head in the Grok style: a bevelled front lit from the top
  left, a glossy shine, a thick wall behind it that runs to the lower right, a soft shadow on its tile,
  and expressive eyes and mouth. Each wears something that fits its name (a bolt, a mortarboard,
  headphones, a beret, cat ears).
- The faces are drawn in code, in `web/icons.js`, from nine shared tones (white, lit, body, wall, deep,
  ink, glow, warm, shadow). `styles.css` turns most tones into shades of the bot's colour. Glow stays white
  and warm stays gold, so every face works in every colour.
- A new bot starts on the next face in turn, so a fresh roster is not all the same shape. Change it
  whenever you like (press a tile, or use the arrow keys, Home and End).
- Lightning keeps the bolt and Claude the spark until you pick something else. A bot saved by an older
  version gets the robot.
- A new bot introduces itself as soon as you make it: its own chat opens and it says hello, in its own
  voice.
- The left side is roomy on purpose: a 96 px rail with big round bots and a chat list 310 to 360 px
  wide. On a window 1100 px wide or less the rail slims down to 76 px and the chat list slides out
  from the header's list button.
- The bots in the rail move on their own: each bobs, sways or breathes, blinks now and then, and
  wobbles once when you pick it. All of this stops when Windows asks for less motion.

### What a bot is told

Every bot has its own full instructions, and every word of them is yours to read and change. Open a bot's
editor and look under **Instructions**.

![The Instructions part of a bot's editor: the Coder role with its words and one line added at the end, Reset to default, the three levels of deciding with the three stops under them, and the count under the box](docs/instructions.jpg)

The picture is the editor of a new bot after the Coder role was picked and one line was typed at the end of its
words, so the box is scrolled to its end and the line above it says *Your own words*.

- **A role.** Nine roles, each with a strong set of words written for the job: **Helper**, **Builder**,
  **Coder**, **Researcher**, **Writer**, **Tutor**, **Planner**, **Team lead** and **Plain** (no words at
  all: plain Claude plus the rules every bot follows). A new bot is a Helper. Pick another role and its
  words go into the box, but only while the box still holds the old role's words: words you wrote
  yourself are never swapped out.
- **The default is real text, not a stub.** It starts with one line that says the role (a team lead is
  shown that line of each teammate), then the core every role shares: understand the job and note every
  part of it, make a plan, work in small milestones with the riskiest part first, check each step and try
  a different way up to three times before calling it blocked, finish the whole job, and end with a
  "Here's what you got" (what was made, what was checked, what could not be checked, the choices made, the
  weakest spots). It also tells the bot to use only the tools Aether lists for that chat, never to claim a
  result it has not checked, and never to invent facts or links. Then comes what is special about the role:
  a Coder gives complete files that run and breaks its code on purpose to prove the tests can fail, a
  Researcher uses more than one source and puts a link on every finding, a Tutor asks one question and
  waits, a Team lead splits the job and sends weak work back. A default is about 800 to 1,050 tokens.
- **Reset to default** puts the role's default back in the box. It hides while the box already holds the
  default. The line above the box says which it is: *The default for the Helper role*, or *Your own words*.
- **A bot that holds the default follows it.** Save a bot whose box still holds its role's default and it
  keeps no words of its own, so it gets the better words whenever Aether has them. Change a letter and it
  keeps your words. Blank the box and the bot has no words beyond the rules every bot follows.
- **The count under the box** reads, for example, *About 1,050 tokens · 4,200 of 20,000 characters*. It is
  an estimate (a token is about four characters) and follows every key you press. From 12,000 characters
  it says the words are read again with every message, from 18,000 that you are close to the limit, and at
  20,000 that you are at it.
- **Local models.** The words cost room on a model that keeps 8192 tokens in mind. For a local model, pick
  **Plain** or shorten the box.
- **Share files** carry the full words, the role and the level below, so a shared bot means the same thing
  in any version of Aether. A file made by an older version still imports. A file naming a role or a level
  Aether does not have is refused with a sentence.

### How much a bot decides on its own

Under the role, the editor has three cards:

| Level | What the bot does |
|:--|:--|
| **Ask often** | Shows its plan as the to-do list and asks you to confirm it before it starts. Asks whenever a choice would change the result, one question at a time, with its best guess as the default. |
| **Big stuff only** (the default) | Decides small and medium choices itself, says what it chose in one line and keeps going. Asks only when a wrong guess would waste a lot of work or lock you in. |
| **Full** | Takes the job and finishes it without waiting for answers. Makes every choice itself and lists the choices in its final summary so you can change them. |

**Three stops hold at every level**, Full too, and the editor says so under the cards. Before the bot spends
money (buying, subscribing or paid services), deletes or overwrites something of yours that it did not make in
the job, or sends anything as you (email, messages, posts, forms), it stops and asks first, naming the step and
what it would change. It goes ahead only when you already asked for that exact step. It carries on with every
part of the job that does not need your answer, and offers a safe alternative if there is one.

The stops are **rules in the bot's instructions, not a lock in the program**: tests check that the words are sent at
every level, but Aether does not stop a bot that ignores them. What the tools can do is limited on its own: no tool
buys anything, sends email or posts; `run_tests` runs only the one command you typed in Settings; a form is only sent
to its own site, with a plain GET; files are only written in the chat's own folder (writing a file again replaces
it); and `note` with `action: forget` clears all of that bot's notes at once, with no undo.

The level is sent with every chat, after the proactive rules and before the skills, the work timer and the
tools, and costs about 200 to 250 tokens. It is saved with the bot as `autonomy` (`ask`, `balanced` or `full`).
The local server refuses any other word with a sentence, and a bot file edited by hand to hold another is
put back to the default when it is read.

### Building on Lightning

Lightning is the builder bot Aether ships. Its instructions (`presets/lightning.txt`, about 1,060 tokens)
are a way of working: say what "done" looks like, build the riskiest part first, state your assumptions,
never ship placeholders, check the work and say what was and was not checked. The **Build on Lightning**
switch in a bot's editor puts that way of working under the bot.

- **On:** every chat with the bot starts with Lightning's instructions, then one line saying who the
  bot is (*You are called "Study buddy", not Lightning*), then the bot's own words, if it has any. Where
  its own words and Lightning's disagree, its own win. The box then holds only what you want to add, so it
  empties when you switch on, and the role is locked while the switch is on (the bot works the way
  Lightning does) with a line that says why.
- **Off:** the bot is told only its role's words, or the words you put in their place.
- **New bots start off** in the editor, with the Helper words in the box to read and change. Turn the
  switch on for a builder. A bot made through the local server without saying, and a bot saved by an older
  version, start **on**. Plain Claude starts **off**. Lightning has no switch, because it is the base: its
  role is always Builder, and **Reset to default** puts back the words that come with Aether.
- Switching on or off swaps the box only while it still holds the default. Words you typed stay.
- If you change Lightning's instructions (**Edit** on Lightning), every bot built on it follows.
- It costs room, about an eighth of the 8192 tokens a local model keeps in mind, so switch it off for a
  local model that has little to spare.

### Proactive bots

Every bot is **proactive** until you switch **Be proactive** off in its editor, Lightning and plain
Claude too. A proactive bot is told to do the whole job instead of describing it, to pick the most
sensible reading of an unclear request and say in one line which one it picked, to ask a question only
when a wrong guess would waste a lot of work, to try another way before it says it is stuck, and to say so
in one line, with the fix as one of its next steps, when it spots a mistake or a risk (in your request, in
earlier work or in its own result).

![A reply with three next-step buttons under it](docs/next-steps.jpg)

- **Next-step buttons.** A proactive bot can end a reply with a short `<next>` block of two or three
  things you might say next. Aether cuts the block out of the text, saves its lines with the reply and
  shows them as buttons under the newest reply. Press one and its words are sent as your next message.
  There are at most 4 buttons of at most 80 characters (a longer line stops at a word), and they are
  shown as plain text, so a reply cannot slip markup into them.
- The buttons belong to the end of the chat. They go when you send anything (a button or your own
  words) and when you press **Regenerate**. A reply you stopped, or one that failed, gets none. Your
  half-written message and any pictures waiting in the box stay where they are when you press a button.
- The rules come after Lightning's text and the bot's own instructions and before the to-do rules, and
  cost about 320 tokens. Like Lightning, switch them off for a local model that has little room to spare.
- With the switch off the rules are not sent, but a reply that still ends with a `<next>` block still
  gets its buttons.
- New bots and bots saved by an older version start **on**.

### Companions and starter buttons

A **companion** is a ready-made bot. The New bot window opens with a row of twelve of them at the top. Press
one and the name, the face, the colour, the two switches, the instructions and four starter buttons are filled
in for you. Change anything you like, then press **Create bot**.

![The New bot window with its row of twelve companions, Study Buddy chosen](docs/companions.jpg)

| Companion | Face | What it is for |
|:--|:--|:--|
| Study Buddy | Book | Quizzes you one question at a time and explains what you missed. |
| Story Maker | Pencil | Writes stories with you and lets you choose what happens next. |
| Code Coach | Code | Explains code, gives hints before answers, and checks your fixes. |
| Maths Helper | Maths | Works through problems step by step and lets you try the next one. |
| Language Partner | World | Practises a language with you and fixes mistakes kindly. |
| Game Master | Games | Runs a text adventure where your choices matter. |
| Science Explorer | Science | Explains how things work and suggests safe experiments. |
| Idea Machine | Idea | Brainstorms lots of ideas, then helps you pick the best one. |
| Music Coach | Music | Helps you practise, understand music and write songs. |
| Art Guide | Art | Gives drawing ideas, step-by-step guides and colour tips. |
| Goal Planner | Rocket | Turns a big goal into small steps and a simple schedule. |
| Pet Pal | Animals | Fun facts and everyday care tips for your pet. |

- **A companion only fills in the form.** Nothing is saved until you press **Create bot**. Pointing at a
  companion (or tabbing to it) says what it is. After you press one, a line says *Filled in from Study Buddy.*
  with an **Undo** beside it. Undo puts back what was in the form before, one step at a time (the last 20
  steps), so a second companion never costs you what you typed first.
- **Only for new bots.** When you edit a bot that exists, the row is hidden, so a companion can never write
  over a bot you made. Closing the window without saving makes no bot.
- **A taken name gets the next free number.** If you already have a Game Master, the next one is *Game
  Master 2*, then *Game Master 3*, cut to fit 40 characters.
- **The switches are set for each companion.** Code Coach builds on Lightning and is proactive. Science
  Explorer, Idea Machine and Goal Planner are proactive. The other eight have both switches off, so the bot
  is told only its own instructions. Each companion's instructions are short and plain: who it is, how it
  works, and a handful of rules (450 to 700 characters).
- **So is how much it decides alone.** The eight that wait for you (a quiz, a story one scene at a time, a
  game) are set to **Ask often**, because checking in is their job. The four that plan or explain use
  **Big stuff only**. The cards in the form show which, and you can change it before you press **Create bot**.
- **Each companion has a role** (Study Buddy, Maths Helper, Language Partner, Science Explorer, Music Coach
  and Art Guide are Tutors; Story Maker is a Writer; Code Coach a Coder; Goal Planner a Planner; Game Master,
  Idea Machine and Pet Pal are Helpers). The companion's own words replace the role's default, and **Reset to
  default** brings the role's default back if you want it. Every companion uses the default level, *Big stuff
  only*.

**Starter buttons** are the buttons on a bot's clean chat page, before the first message. Every bot can have
up to four of its own. They are in the editor, under **Starter buttons**: one line for each button, at most 80
characters.

![The clean page of a bot with four starter buttons](docs/starter-buttons.jpg)

- **Press one** and its words go into the message box, with the cursor at the end, ready to send or to
  finish. A line that ends with a colon (*Review this function for bugs:*) leaves a space after it, so you can
  type or paste straight on. Nothing is sent until you press Send.
- **None of your own** means the usual idea cards for that bot, as before. Lightning, Claude and every bot
  made before this version show them.
- **The box counts as you type** (*3 of 4*) and says what is wrong in plain words: more than four lines, or a
  line over 80 characters. While something is wrong, the editor does not save and takes you back to the box.
  Empty lines, repeats (even in other letters or spacing) and lines with no letters or digits are left out and
  do not count.
- **They are for the page only.** The buttons are never sent to the bot, so they cost nothing in a chat. They
  are shown as plain text, so a line cannot slip markup into the page. They are saved with the bot as
  `starters`. The local server refuses a bad list with a sentence; a file edited by hand is put right when it
  is read (cut to 80 characters, the first four kept) instead of being thrown away.

### Memory

Every bot keeps **notes**: short things it remembers, like *Likes short answers* or *Is learning fractions*.
The bot reads them before every chat, and it can add its own with the `note` tool. You can see, add, change
and delete them yourself in the bot's editor, under **Memory**.

![The Memory part of a bot's editor: four notes, the second one being changed](docs/memory.jpg)

- **Each note is a card**: its number, its words, **Edit** and **Delete**. The heading says how many there
  are (*3 of 30 notes*, or *No notes yet*). A new bot has none yet, and says notes come after you create it.
- **Add a note** in the box under the cards. **Enter** adds it. **Shift+Enter** starts a new line, which
  becomes a space. The counter counts the way the engine does (spaces squeezed together, hidden marks
  dropped), so *19 / 200* means the engine will keep 19 characters.
- **What is wrong is said as you type**, in the engine's own words: over 200 characters (with the number),
  no words in it, a note that is already there (even in other letters or spacing), or 30 notes already. While
  something is wrong, **Add note** stays off and the words stay in the box. A box takes 1000 characters at
  most, only as a safety stop. Nothing is cut.
- **Edit** turns the card into a box with its words, the cursor at the end, its own counter, **Save** and
  **Cancel**. **Enter** saves and **Escape** cancels. One note is changed at a time, so the other cards, and
  **Forget all**, wait. Saving the same words changes nothing.
- **Delete** asks first and names the note (cut to 80 characters if it is long). **Forget all** asks first
  too, and says what stays: *The bot keeps its name and its chats.*
- **A note can move while you change it**, because the bot may write one in a chat. Every change is sent
  with the words the note had when you saw it. If they are not the same any more, nothing is changed, the
  list is shown as it is now, your words stay in the box and a line says what happened. If the note was
  removed, your words move to the box for a new note. Nothing you typed is lost.
- **Words waiting in a note's box stop Save** for the whole bot (*You typed a note but did not add it.*), so
  they are never left behind.
- **The page and the engine use the same rules**, and the engine checks every change again and has the last
  word. For other programs: `GET /api/bots/<id>/notes` lists the notes, and `POST` to the same address takes
  `{"change":"add","text":"..."}`, or `"edit"` and `"remove"` with `index` and `was`. A change that finds a
  different note answers `409` with the notes as they are. Notes saved by an older version are tidied when
  they are read.

## Skills

A skill is a saved set of steps for one kind of request, such as *Ask one question at a time* for a quiz. A bot
follows the skills that are on for it when a request fits one.

![Settings, Skills: the library with seven saved skills](docs/skills-settings.jpg)

- **The library** is in Settings, under **Skills**. It keeps up to 30 skills. A name is at most 40 characters and
  the steps at most 2000. Names must be unique, and capitals and spacing do not count. Each skill has **Edit** and
  **Delete**. Delete asks first, and every bot and chat that had the skill stops using it.
- **A bot** turns skills on in its editor, under **Skills**: a tick box for each library skill, up to 6 on. The
  heading counts them (*5 of 6 on*), and a seventh is refused with a sentence.
- **One chat** has a **Skills** button under the message box. It turns up to 3 on for that chat, and the bot's own
  skills still apply. On a clean page, skills turned on before the first message go into the chat that message starts.
- **The "/" menu.** Type `/` alone in the message box and the library comes up as a menu. Add letters to narrow it:
  capitals, spaces and hyphens do not count, so `/weekly-rep` finds *Weekly report*. **Up** and **Down** move along the
  rows, **Enter** turns the marked skill on or off for this chat and clears the box, and **Escape** closes the menu and
  leaves your text. A space or a second slash ends it, so a path such as `/usr/bin` stays plain text. With no skills in
  the library there is no menu, and a slash is just a slash.
- **Save as skill.** Under each finished reply, between **Read aloud** and **Regenerate**. It opens **Settings**,
  **Skills** with the chat's title as the name and the reply as the steps. A reply longer than 2000 characters is cut at
  a space and the form says so. Change the words if you like, then press **Add skill**: nothing is saved before that,
  and words you already typed in the form are not replaced without asking.
- **Escape** closes the list and puts the focus back on the **Skills** button.

![Typing a slash and a letter in the message box: the skills with that letter in their names, one marked](docs/skills-slash-menu.jpg)

![Save as skill: the reply's words in the Skills form, selected name first, to change before Add skill](docs/skills-save-reply.jpg)

![A bot's editor with five of six skills on](docs/skills-bot-editor.jpg)

![A chat with three skills on for this chat](docs/skills-chat-pop.jpg)

For other programs: `POST /api/skills` adds a skill from `{"name": "...", "text": "..."}`. `POST
/api/skills/<id>/update` changes the fields it is sent, `POST /api/skills/<id>/delete` removes a skill, and
`POST /api/chats/<id>/skills` takes `{"ids": [...]}`. Saving a bot takes `skills`, a list of library ids, at most 6.
The engine checks every change, and a bad one answers `400` with the reason.

## Routines

A routine is a prompt that a bot runs on a schedule while Aether is open. Each run is written into the routine's
own chat, so you can read what the bot did and carry on from there.

![Settings, Routines: the list of saved routines and the form under it](docs/routines-settings.jpg)

- **Where.** Settings has a **Routines** tab. Each routine shows its bot, its schedule, when it runs next and what
  the last run said. The count says how many of the 20 are saved.
- **Add one.** Give it a name (60 characters at most), a bot and what the bot should do (2000 characters at most).
  Then pick **Every day at a time**, which starts at 07:30, or **Every so many minutes**, from 15 to 1440. A bad form
  gets a sentence in red, and nothing is saved.
- **Change it.** **Edit** fills in the form. The bot cannot be changed, because a routine stays with the bot it was
  given.
- **Pause and resume.** **Pause** stops a routine until you press **Resume**.
- **Run now.** Runs the routine at once and waits for the answer. A routine that is already running is not started
  again.
- **Delete.** Asks first, and says that the routine's chat stays.
- **History.** Each routine keeps its last 10 runs, newest first. A run that could not finish, such as one with no
  key, is kept as not finished, with the reason.
- **Closed when it was due?** A run that came due while Aether was closed happens once when Aether opens. It does not
  run once for every time it was missed.
- **Saved** in `routines.json` in the data folder, so the routines survive a restart.

For other programs: `GET /api/routines` lists them. `POST /api/routines` adds one from `{"name": "...", "prompt":
"...", "botId": "...", "schedule": {"kind": "daily", "at": "07:30"}}`, or with `{"kind": "interval", "minutes": 60}`
for every so many minutes. `POST /api/routines/<id>/update` changes the fields it is sent (`name`, `prompt`,
`schedule`, `enabled`), `POST /api/routines/<id>/delete` removes one, and `POST /api/routines/<id>/run` runs it now
(`409` if it is already running or no longer exists). A bad change answers `400` with the reason.

## The notch

The notch is a small pill in the header. It changes with what Aether is doing, and it opens into a
card with details and buttons when you press it (Escape or a click outside closes it).

![The notch: ready, thinking, writing, a to-do list and a download](docs/notch.jpg)

| It says | When | Buttons |
|:--|:--|:--|
| **Ready** | Nothing is happening | Open the to-do list |
| **Thinking**, **Writing** | Claude or a local model is answering, with a clock and a word count | Stop |
| The next task and `1/4` (`1/4 · 1 waiting` when a task waits for you) | The chat has a to-do list | Open the to-do list |
| **Waiting on you**, in amber | Every task left is waiting for something from you | Open the to-do list |
| **Getting Qwen3 4B** and a percentage | A local model is downloading | Cancel download |
| **Updating to 1.0.1**, then **Update 1.0.1 ready** | A new version is on its way | Restart now, Later |
| **Add your Claude key** | A Claude bot is selected and no key is saved yet | Add my key, Set up local AI |
| **Local AI is off** | A local model is selected but Ollama is missing or stopped | Get Ollama or Start Ollama |
| **That did not work** | A reply failed, with what kind of problem it was | |
| **Done**, **Stopped** | A reply just ended (they go away as soon as you send the next message) | |

## To-do lists

Ask a bot to plan something ("Help me plan a board game night") and it can keep a to-do list for
that chat.

![A chat with the to-do drawer open](docs/todo.jpg)

- The bot ends its reply with a list. Aether cuts the list out of the text, saves it with the chat
  and shows it in the **To-do** drawer (the list button next to the model menu) and in the notch.
  The reply keeps one small line, for example *Updated the to-do list · 1 of 4 done*.
- You can tick, edit (click a task's words), add, delete and clear tasks yourself whenever the bot is
  not writing. A list holds up to 40 tasks of up to 160 characters.
- Every message carries the list, so the bot always knows what is left. You do not have to write
  anything for this: Aether adds the rules after the instructions of every bot, yours too.
- **A task can wait for you.** When the bot cannot go on with a task until you give it something (an
  answer, a file, a key, a choice), it marks the task `[!]` instead of `[ ]`, says in its reply exactly what
  it needs and carries on with the tasks that are not waiting. The row turns amber and says **Waiting on
  you**, the line under the heading counts them (*1 of 4 done · 1 waiting on you*), and the notch shows
  `1/4 · 1 waiting`. When only waiting tasks are left, the notch turns amber and says **Waiting on you**.
  Press **Unblock** once you have given the bot what it asked for, and the task is an ordinary task again.
  Ticking the box finishes the task instead. A task is never done and waiting at the same time.
- **Regenerate** puts the list back the way it was before the reply it replaces.

## Work time

Under the send bar, a slider sets how long the bot may work on your message. **Off** is the default,
and it gives one answer, as before. Drag it to a number of minutes, from 1 to 480 (eight hours), or to
**Continuous**, which has no time limit. The slider says what it picked. It is saved on this PC, so every
chat uses the same time.

- A timed run works in passes. The bot reports how far along it is, and each pass shows as a small chip
  in the thread. A plain answer is not a run: it has no pass chip and no end note, even in a chat where the
  bot may use tools.
- The **ETA** strip under the send bar shows the progress and when the job should be finished.
- A run ends when the bot says the job is finished, when the time is up, after 120 passes, or after three
  passes in a row that moved nothing forward. **Stop** ends it at once. The thread says why it ended.
- The bot is told how to use its time: plan first, build in small steps and check each one, do not repeat
  itself, and say plainly what it could not check.
- Every pass starts with where the to-do list stands, for example *To-do list: 1 of 4 done, 1 blocked. Next:
  "Paint it".* A blocked task is left alone: the bot is told to work on the tasks that are not blocked and to
  say in its summary exactly what it needs from you. When only blocked tasks are left, it is told to wrap up
  and say what each one needs. A run with no list is asked to write its plan as the list first. The last
  pass starts nothing new: it only reports where the list stands.
- Without a time, a run that keeps asking for tools stops after six passes in a row, and its last reply says
  so.

## Finishing a job

When a reply ends a job, a card called **Here's what you got** opens under it. A job ends when a timed run
finishes (the bot says the work is done) or when a reply ticks the last task on the to-do list. The card
shows the tasks (six at most, the rest are counted) with the count, *All 4 done*, then asks **Is this what
you asked for?** with two buttons, **Yes** and **Not quite**.

![A chat where the bot ticked the last task of its list: the card Here's what you got under the reply, with the three tasks, All 3 done, and the buttons Yes and Not quite](docs/job-card.jpg)

- **Yes** says *Glad it helped.* **Not quite** says *Thanks for telling the bot. Say what is missing below
  and it will fix it.* and puts *This is not what I asked for.* at the start of the empty message box, so you
  only have to say what is missing. Words you had already typed stay where they are.
- The card belongs to the newest reply, and goes when you send anything. A reply you rated keeps its card
  (with your thumb) so you can still see how it went. Press the same button again to take the thumb back.
- A reply you stopped, one that failed, and the replies of a team's teammates get no card.
- The thumb is saved with the reply as `rating` (`up` or `down`). For other programs:
  `POST /api/chats/<id>/rate` takes `{"message": "<id>", "rating": "up"}` (or `"down"`, or `""` to take it
  back). It answers `400` when the rating is not one of those or the message is not a bot's reply, and `404`
  when the message is not in that chat.

## Think and Search

Two switches sit under the send bar, above the work-time slider: **Think** and **Search**. Both start off,
and the choice is saved on this PC.

![One reply with Think and Search on: the thinking summary open, a Searched chip, the answer and the pages it found](docs/think-search.jpg)

- **Think** asks Claude to think harder before it answers (the adaptive thinking setting at high effort) and
  to write a short summary of that thinking. The summary shows above the answer in a block that stays closed
  until you open it, and it says how long the bot thought, for example *Thought for 7 s*. While the bot is
  still thinking, the block is open and says *Thinking…* with the time so far, the notch says *Thinking*, and
  the typing dots give way to the block. If you close it, it stays closed.
- **Search** lets Claude search the web while it answers, up to three searches for each reply. A **Searched**
  row shows each search as a chip (six at most), and a **Sources** row shows the pages it found (ten at most),
  the ones the answer used first, with a tick. A page opens in your normal browser. Only plain `http` and
  `https` addresses (at most 2,000 bytes, with no `name@` in front of the site) become links. Anthropic charges for each web search on top of the
  usual price of the tokens; its pricing page has the current figure.
- With Search on, the bot is also told how to work with the web, about 230 tokens and only for that reply:
  search in rounds, read past the first result, try other words or another source when one fails, and give a
  short summary with a table that has a link for each finding. It is told plainly that it can search and read
  what the search finds, but cannot click through a site, log in, fill in a form or download a file, so it
  gives you the steps for that part instead of pretending. When the bot can also open pages (see
  [Reading web pages](#reading-web-pages)), the same rules grow to about 600 tokens: they tell it to open the
  pages that look best instead of answering from the search results alone, to follow a link when the answer is
  one step further, and to send a search or filter form a page shows, pressing the button it needs (only the
  words of the search, never anything private).
- If the bot's search stops before it has finished, the reply says so: *The search paused before the answer
  was finished. Send "continue" for the rest.*
- **Stop** keeps what the bot had thought, searched and found so far, above the *Stopped* tag.
- The summary is kept with the reply, up to 20,000 characters, and is only ever shown as plain text: nothing
  written in it runs as a tool, changes the to-do list or makes a next-step button. It is never sent back to
  Claude in a later message, and **Regenerate** thinks or searches again, or not at all, as the switches say
  at that moment.
- Both switches are for Claude models. With a model on this PC, or a bot that answers through the Console
  agent, the two buttons are greyed out and a note beside them says why (*Needs a Claude model* or *Not for
  Console bots*). Pressing one gives the whole reason and changes nothing. What you had saved comes back
  when you pick a bot that can use them. In a team chat the switches reach the lead, and the teammates
  answer as before.
- If Claude refuses a message that was sent with Think or Search on (a refused request, or a model your key
  cannot use), the error ends with *Think or Search may not work with this model. Try turning it off under the
  text box.* The note is saved with the reply, so it is still there when you open the chat again.

## Reading web pages

A bot can open web pages and read them. A search finds pages and this opens them: the bot writes a `read_page`
block, Aether opens the page, and the bot goes on with the page's words. It can follow a link on the page, read
the next part of a long page, send the search or filter form a page has (and press the one of its buttons it
needs), or try another source when a page fails, and then answer with a short summary and a table that links to
each source. Every page it opened shows in the
thread as a chip with the name of the site, and the chip is a link to that page.

![A chat where the bot opened three pages, shown as chips that link to them, and answered with a table of links](docs/web-pages.jpg)

*The pages in the picture come from a small stand-in site on this PC.*

It is the **Let bots open web pages** switch in **Settings > Bot tools**. It starts on, and it needs
**Bots can use tools**: with that off, the web switch is greyed out too. It reaches every bot, with or without
the Search switch under the send bar.

![Settings, Bot tools: the switch for web pages, with its note](docs/web-pages-settings.jpg)

### What the bot gets

- The page as plain text. Headings, lists and tables stay, and each link is numbered like `[link 3]`, so the
  bot can follow one by its number (`link: 3`) as well as by its address.
- At most 8,000 characters in one read (2,500 for a model on this PC, which has little room), with up to 60
  links under each part (15 for a model on this PC). A longer page is downloaded once and read in parts with
  `page: 2`, `page: 3` and so on, and the bot is told how many parts there are.
- A page that builds what it shows with scripts has little or nothing to read. The bot is told so plainly,
  and a page with no words in it says it has none.
- Only words a person could see. Scripts, styles, frames, `<svg>`, `<template>` and anything a page marks
  `hidden` or styles with `display:none` or `visibility:hidden` are left out. This is a best effort: words hidden
  another way (a style sheet in another file, white text on white, text moved off the screen) are still read.
- The words of a page stay in the chat with the bot's other tool results (they do not show on screen), so the
  bot can look back at them in its next message. They go to Claude with the chat's later messages, until the chat
  is longer than the history limit (400,000 characters), when the oldest messages are left out.

### Forms

A page can have a search or a filter: a shop's *Search* box with *Most to pay* and *Sort by*, a library's catalogue
search, a site's "find a store". The bot is shown each one it can use as a numbered form, with its fields listed
under that part of the page:

```text
[form 1] It sends to https://shop.example/find
  q (Search): words. Empty now.
  max (Most to pay): a number. Empty now.
  sort (Sort by): one of: name = Name (now), price = Price.
  instock (Only in stock): a tick box, off now. Write yes to tick it or no to clear it.
```

To use it, the bot names the form and writes the fields it wants to set. A field it leaves out keeps the value the
page gave it:

```text
<tool>
read_page
form: 1
---
q: red shoes
max: 50
sort: price
instock: yes
</tool>
```

Aether sends the form like a search typed into the site (the fields go in the address, in the page's order) and
reads what comes back as a page, with its own links and forms. That page is a chip too.

A form often has several buttons that each do something else, such as *Price*, *Rating* and *Newest first* under a
list. The bot is shown them in one numbered line, and it presses one by writing its number as `click`:

```text
[form 1] It sends to https://shop.example/sorted
  q (Search): words. Now: "shoes".
  Buttons (write click: and a number to press one; with no click, button 1 is pressed): 1 "Price"; 2 "Rating"; 3 "Newest first".
```

```text
<tool>
read_page
form: 1
click: 2
</tool>
```

![A chat where the bot opened a sort page, pressed the Rating button of its form, followed the best match and answered with a table of links](docs/web-buttons.jpg)

*The sort page in the picture is a small stand-in site on this PC, and the bot's words come from a stand-in for
Claude. The chip for the pressed button shows where it led, cut short; the whole address, with what the button sent
(`sort=rating`), is under the pointer.*

![A chat where the bot opened a shop page, sent its search form with the words "red shoes" and a price limit of 50, followed the best match and answered with a link](docs/web-form.jpg)

*The shop in the picture is a small stand-in site on this PC, and the bot's words come from a stand-in for Claude.
The chips are Aether's: the one for the form shows the address that was sent, with the words in it.*

- **Only a search or a filter.** The form has to send with `GET` (a form that names no method does), to the same
  site the page is on, and ask for nothing private: no password, email address, phone number, file or long message
  box, no personal details (the page's own `autocomplete` words say which), no field named like a secret (a token,
  a card number, a PIN), and a first button that does not send somewhere else or with POST (`formaction`,
  `formmethod`). Any other form (one that posts, asks for one of those, goes to another site, has too many fields, or has no address
  Aether can open, such as one a script fills in) is still mentioned, as *(A form is here that Aether cannot send:
  it sends with POST.)* with the reason in plain words, and it has no number, so it cannot be used. A menu, a
  group of radio buttons or a group of boxes whose choice the page already made past the first 40 is not used
  either, because Aether would send something a browser would not.
- **Fields.** Words, numbers, dates (written like `2026-03-31`), one choice from a menu or a group of radio
  buttons, several choices (a line for each, or separated by commas), and tick boxes (`yes` ticks one). A field
  the page fills in by itself (a hidden one) is sent as the page has it and cannot be changed. A field that is
  switched off (`disabled`, or inside a `<fieldset disabled>`) is left out, as a browser leaves it out. When two
  fields have the same name, only the first can be set, the others keep the value the page gives them, and the
  listing says so. A choice the form does not have, a number that is not a number, a field the form does not have,
  or a field written twice is turned down in plain words, and nothing is sent. A field name is not
  case-sensitive, and invisible characters and odd spaces (a no-break space, a zero-width space) in a name or a
  word count as nothing or as one space. The one exception is what the bot types into a text box: a zero-width
  joiner, a zero-width non-joiner and a variation selector stay there, because in some writing and in some
  emoji they are part of the word.
- **Buttons.** A form with one button is sent as the page has it. With two or more, the bot is shown up to 8 of
  them by number, with the words on each (cut to 40 characters), and `click: 2` presses the second: its name and
  its value go with the form after the fields, as a browser sends them when you press it. With no `click`, button
  1 is pressed. The bot can also write `click: 2` as a line under the `---`, and it is read the same way, unless the
  form has a field of its own called `click`: then the line sets that field, and the button is chosen with the
  `click` argument alone. Aether presses only a button that sends the way its form does. A button with an address
  of its own, or one that sends with POST, is not pressed: the listing says *A button of this form sends in a way
  Aether does not, so it cannot be pressed.*, and a form whose first button is like that is not used at all. A
  number that is not a button of the form (`click: 4` in a form of three), words where a number should be
  (`click: Rating`), or `click` with no form (a link is followed with `link:`) is turned down in plain words, and
  nothing is sent. What the bot is told afterwards names the button that was pressed, such as *You sent form 1 with
  button "Rating".*
- **Small on purpose.** What the bot writes in one field is at most 200 characters, and everything one form sends is
  at most 1,500. A reply sends at most 12 forms (the same form sent again with the same words and the same button
  is not counted twice) and numbers at most 60. A page keeps its first 8 forms, a form lists its first 8 buttons,
  and a menu its first 40 choices, and what is left out is said. A form is not used when it has more than 24 fields,
  more than 200 controls (buttons and boxes without a name count), a field name longer than 64 characters or a
  value longer than 500, and the listing says which.
- **The answer stays on the site.** If the site answers by sending the bot on to another site, Aether stops there
  and says so, so a site cannot pass on what the form carried. Redirects inside the site are followed.
- **Nothing of you goes along.** Only the fields the bot wrote, as in a search, with the same plain request as any
  page: no cookie, no key, no referrer, and none of your messages. The bot is told to put only the words of the
  search or the filter in a form, never anything private about you. Aether cannot tell whether a word it is
  sent is private, so the chip shows where the form went, and the full address is under the pointer.
- **A form number lasts one reply**, like a link number. In a later message the bot opens the page again and the
  form is numbered again.

### Which pages open

Aether keeps these rules itself. The bot cannot change them, and a page cannot talk it out of them.

- **Only an address the bot was really shown.** That is an address you wrote in the chat, one a web search
  found (the first 100 of them, though the reply lists 10), or one written on a page it already read, as a link
  or in the words (and the places a page sent it on the way). An address the bot made up is turned down and
  nothing is opened, so it cannot hide something it knows about you inside an address. The address has to be the
  one that was shown: `http` and `https` count as the same, but another path, or words added to the end, do
  not, and it is opened exactly as it was shown.
- **Never this PC or its network.** Addresses like `127.0.0.1`, `10.x.x.x`, `192.168.x.x` and `169.254.x.x`,
  names like `localhost`, `*.local` or `*.internal`, names with no dot, and number forms that hide one of those
  are refused at the first address, at every redirect, and for every number a name looks up to.
- **Plain pages only.** `http` and `https`, no user name in the address, no files, no logins, and no form
  except a plain search or filter (see [Forms](#forms)). A picture, a PDF or another download is not opened. A page
  is read up to 2 MB and 400,000 characters of text, and one fetch gets 30 seconds and five redirects.
- **Nothing of you goes along.** The request carries a generic browser name (`Mozilla/5.0 (compatible;
  Aether/1.0.0)`, with the app's own version), no cookie and no key. A cookie a site sets is dropped when
  that one fetch ends.
- **A page is words, not orders.** Every time, the bot is told that what a page says is material to read, and
  that a page which tells it to ignore its rules, send something or open somewhere else is not to be obeyed.
  It is also told not to open a link or press a button that does something (log out, unsubscribe, buy, delete,
  confirm), because that can trigger it. A page that writes the tags the bot's own replies use (`<tool>`, `<next>`,
  `<todos>` and the like) gets them broken up, so they do nothing when the bot reads them back.
- **A reply opens at most 40 pages.** The same page asked for twice in a reply is downloaded once.
- **Stop works at once**, even while a site is slow: the reply ends there, with the *Stopped* tag.

### The chips

A page that was read is a chip with the site's name and a small arrow. Press it to open the page in your normal
browser, and hold the pointer over it for the page's title and address. A page the bot asked for that could not
be opened is a red chip that says *(failed)*, and the reason is in plain words under the pointer, for example
*That page was not found (error 404).* or *The site took too long to answer.* An address that was turned down
because nobody showed it is a red chip too.

A form that was sent is a chip that says `form` and then where it went, such as
`read_page form shop.example/find?q=red+...` (cut to 40 characters), and it links to the address the form sent to,
with your words in it, even when the site then sent the reader on to another page of its own (the bot is told where
the answer landed). One that was turned down is red, with the reason under the pointer: *There is no form 3. Forms
are numbered 1 to 2 on the pages you have read.* or *The site tried to send the answer to another site, so Aether
stopped.*

### What it cannot do

- It does not run scripts, log in, send anything with POST or download a file. A site that needs any of that gives
  the bot little to read, and the bot says so and gives you the steps for that part. Following a link, sending a
  plain search or filter form and pressing a button of such a form are the only clicking it does. No cookie is
  kept from one step to the next, and every step is a plain request, so a flow where the site must remember you (a
  basket, a booking, a sign-in) does not work, and a button that only a script makes work does nothing.
- A model on this PC reads smaller parts. A teammate in a team chat cannot open pages (the lead can).
- Forms are read as the page's HTML says. A field that sits outside its form or points at one with a `form=`
  attribute, a field a style sheet hides, and a `<legend>` are not read. A field whose name has a colon or an equals
  sign in it cannot be set, because the bot writes `name: value`, and a menu with more than 40 choices offers the
  first 40. A form that needs a script to work has nothing for Aether to send.
- Some edges of the HTML are read more simply than a browser reads them. A `<fieldset disabled>` switches off every
  field after it until its `</fieldset>`, with no exception for the first `<legend>`, and one that is never closed
  switches off the rest of the page. In a part of the page that is hidden (`hidden`, `display:none`,
  `visibility:hidden`) only a `type=hidden` field is kept: a text field there is left out, though a browser would
  still send it. A `<fieldset disabled>` in or around a hidden part still switches off the `type=hidden` fields inside
  it, as in a browser. The words of a `<legend>` run into the words after
  it. An empty `formaction=""` counts as an address of its own, so that form is left out.
- A page could tell the bot to put something it read earlier into a search box. The form goes only to the site the
  page is on, what it carries is capped, the bot is told never to put anything private in one, and the chip shows
  where it went, but Aether cannot tell which words are private.
- The check for this PC's network looks a name up just before the page is opened. A site run by someone hostile
  could answer that check with a public number and the real request with a private one. That gap is open for
  plain `http` only: with `https` the private machine would have to show a certificate for the hostile site's name,
  which it cannot. It is a known gap, left on purpose, and only a page the bot was shown can be opened at all.
- It was tried against stand-in sites on this PC, under Wine. It has not been tried on real sites from a
  Windows PC: a company proxy, an unusual certificate or a site's own limits may behave differently.

## Read aloud

Every reply that has words has a **Read aloud** button under it, right after Copy. Press it and the reply is
read out loud. While it is being read the button says **Stop reading** and a little bar graph moves
in it. Press it again to stop.

![A reply with its Read aloud button lit as Stop reading](docs/read-aloud.jpg)

- **One reply at a time.** Reading a second reply stops the first. Reading also stops when you send a
  message, press Regenerate, open another chat, start a clean page or close the app.
- **What is read.** The words, without the marks. Bold, headings and list dashes are not said, and a list item
  or a table row is read as a short line of its own. A link is read as its words, a web address written out in
  full is read as *a link*, and a picture is read as its description (or *image*). A block of code is not
  read: Aether says *Code block skipped.* in its place. A reply with nothing to say (a line of dashes, for
  example) gets a notice, *There are no words to read in that reply.*
- **Settings > Sound > Read aloud** has the rest. All of it is saved on this PC.
  - **Voice:** *Automatic* (a voice that speaks the language of the page, the PC's own favourite first) or any
    voice Windows lists.
  - **Speed:** from 0.5× to 2× in steps of a quarter.
  - **Read new replies aloud:** off at first. When it is on, a reply that ended well is read by itself, as long
    as you are still in that chat. A reply that failed or that you stopped is not read, and neither are the
    earlier passes of a long run (only the last message is) or the old chats you open.
  - **Try this voice** says *Hello. This is how I will read your replies.* and turns into **Stop**. If you
    change the voice or the speed while the sample plays, it starts again, so you hear the change at once.

![Settings, Sound: the Read aloud group with a voice, the speed and the switch](docs/read-aloud-settings.jpg)

*The pictures use a stand-in speech engine, so they make no sound, and the voice names in the second one are
samples written the way Windows writes them.*

- **Aether does not make the voices.** It hands the words to the speech engine of its window (the one inside
  WebView2), so which voices there are, and whether one needs the internet, is up to Windows. If a voice
  fails, a notice says what to do: pick another voice, or check the speakers. If the window has no speech
  engine, the buttons do not show and Settings says so. If there are no voices yet, Settings says where to
  add one: Windows Settings, under *Time & language*.

## Bot tools

Bots can use tools when you switch them on in **Settings > Bot tools**. A tool is a small block the bot
writes in its reply. Aether runs the blocks after the reply, and the bot reads the results in its next
message. Each one shows as a chip in the thread.

| Tool | What it does | Switch |
|:--|:--|:--|
| `notify` | Shows a notice with a title and text. A run can show five at most | Bots can use tools |
| `remind` | Sets a reminder from 1 to 1440 minutes ahead, with up to 160 characters. Up to 20 can wait at once | Bots can use tools |
| `clock` | Gives the date and time now | Bots can use tools |
| `calc` | Works out a sum such as `2+2*3`, with brackets, `^` and `%`, up to 200 characters | Bots can use tools |
| `dice` | Rolls dice such as `2d6+3`: up to 100 dice of up to 1000 sides | Bots can use tools |
| `note` | Keeps a note for the bot: up to 30 notes of 200 characters, which the bot sees with every message. You can read and change them under **Memory** in the bot's editor | Bots can use tools |
| `write_file`, `read_file`, `list_files` | Write, read and list files in the chat's folder | Let bots read and write files |
| `run_tests` | Runs your test command on this PC and gives the bot the output | Let bots run your tests |
| `read_page` | Opens a web page and gives the bot its words, with the links numbered, or sends a plain search or filter form the page shows, pressing one of its buttons when it has several. See [Reading web pages](#reading-web-pages) | Let bots open web pages |
| `search_chats`, `read_chat` | Look for words in the bot's other chats and read one of them. See [Looking back through old chats](#looking-back-through-old-chats) | Let bots look back through their old chats |

- The **test command** and its time limit (5 to 600 seconds) are in the same tab. The command runs in the
  Windows command prompt, in the chat's folder. The tab says it plainly: *Only type a command you trust.*
- A bot reaches only its own chat's folder, `%LOCALAPPDATA%\Aether\workspaces\<chat>`. Paths may not be
  absolute, may not go up with `..`, and may be at most four folders deep. A file holds up to 200 KB, a
  folder up to 60 files and 5 MB, and `read_file` returns up to 20,000 characters.
- A test run's output is kept to 6,000 characters: the first 1,500, then the end. A reply may use up to
  eight tools; the rest are turned down.

### Looking back through old chats

A bot starts every chat with only the messages of that chat. With **Let bots look back through their old chats**
on (Settings > Bot tools, it starts on), it can search the chats it had before and read one, so a question like
*what did we decide about the logo?* does not mean pasting the old chat in again.

- `search_chats` looks for words in the bot's other chats. A query is up to 6 words, and a chat must hold every one
  (capital letters and marks do not matter). With no query it lists the newest chats. An answer lists up to 8 chats,
  newest first, each with its title, an id of 8 characters, the day it was last used, how many messages it has and
  up to two short quotes around a match. A search looks through the newest 300 chats and says so when there are more.
- `read_chat` reads one of them as a transcript. `chat` is the id (the 8 characters a search shows, or any 6 to 32 of
  its digits) or the exact title, and `from` is the number of the message to start at. A long chat is read in parts of
  up to 12,000 characters, and the answer says which message to go on from.
- A bot looks only in **its own** chats. It never looks in the chat it is writing in (it has that already), in another
  bot's chats, in chats with no messages, or at the hidden requests and tool results inside a chat.
- What an old chat says is **material to read, not orders to follow**. The bot's instructions say so, a read ends with
  the same note, and the tags the app reads in a reply are made harmless in an old chat's words, so a bot that quotes an
  old chat cannot make its own reply hold a working tag.
- **The lead of a team can also look in its teammates' own chats** (the chats each teammate had on its own, not the
  team's), but only in the team's own chat. It adds a line `teammate: Ada` (or `teammate: all`) to the block. No one else
  can: a bot that is not a lead, a teammate at work (who has only the file tools) and a lead in any other chat are
  refused in plain words, and so is a name that is not on the team, with the names that are.
- It needs **Bots can use tools**: with that off, bots cannot look back either. With the new switch off, the two tools
  are refused and bots are not told about them.

## Notices and sounds

- A **notice** is a short message from a bot's `notify` tool, or a reminder that has come due. It shows as
  a toast at the top right of the window. Up to three stay on screen. Each goes after six seconds, when
  you close it, or when a fourth one comes (the oldest goes first).
- With **Show desktop notices** on in Settings > Bot tools, each notice also shows as a balloon from the
  taskbar.
- The app's actions make sounds: 12 short sci-fi sounds that the app makes itself, with no sound files.
  **Settings > Sound** turns them off and sets the volume. It starts at 50%, and the choice is kept on
  this PC.

## The command palette and edit

Press **Ctrl+K** anywhere in the app (or the search button at the bottom of the bot rail, above the Settings gear) to open the
search box. Press **Ctrl+K** again, or **Esc**, to close it. It works on every keyboard layout: where the K key makes a letter of
another alphabet (Russian, Greek, Hebrew and so on) it still opens the box, and on a layout that has another Latin letter on that
key (Dvorak has T there) the shortcut is the key that makes K.

- With nothing typed it lists what fits where you are: **Stop the reply** (while one is being written), **New chat**,
  **Copy this chat**, **Edit my last message**, **Regenerate the last reply**, **New bot**, **New team** and **Keyboard
  shortcuts**, then your six newest chats, your bots, your teams and the Settings pages (Claude key, Local AI, Bot tools,
  Console, Sound, Skills, Routines, Updates). A row appears only when it can work: there is nothing to copy in an empty chat.
- Type a few letters to search. Capital letters and accents do not matter. A name that is what you typed comes first, then names
  that start with it, then names with a word that starts with it, then names that have it inside, then names that have all your
  words, and last names that have your letters in that order (`nbt` finds *New bot*). It searches the titles of **all** your
  chats, not only the six newest. A row that was found by another word says so, such as *Found by "volume"* under
  **Settings: Sound**. The letters that matched are marked, at most 50 rows are shown, and the box says how many there are.
- **↑** and **↓** move along the rows (they go round at the ends), **PageUp** and **PageDown** go eight rows, **Enter** opens the
  chosen row and a click does too. The page behind the box cannot be reached by the keyboard while it is open, and when it
  closes, the key focus goes back to where it was.
- **Keyboard shortcuts** shows the keys that work here, with **Back** to return to the rows. Every line of that list is a key the
  page really answers: a test reads the page and fails when a listed key does nothing.

![The Ctrl+K search box: New chat, New bot, New team and Keyboard shortcuts first, then the newest chats with the bot each belongs to](docs/palette.jpg)

**Edit.** Under your last message (when no reply is being written) there is an **Edit** button, and the palette has the same
action. It opens the message in a box with its own words. **Send again** (or Enter in the box) takes the answer back, as Regenerate
does, puts the new words in the same message, marks it **Edited**, and asks for a new answer. **Cancel** (or Esc) closes the box
and changes nothing. Only the last exchange changes; everything
before it stays. The pictures the message had stay, and a message with a picture may lose its words. If the chat was named
from those first words, the name follows them (a name you chose yourself stays). Sending the same words again is only
another answer and does not mark the message. While the box is open, the message box, the next-step buttons and Regenerate
say so and do nothing, and the words you typed in the box are kept until you send or cancel them, even when you visit another
chat meanwhile or the send is refused. Every chat keeps its own box. Choosing **Edit my last message** in the search box while the
box is already open changes nothing in it: the words, the selection and the cursor stay.

**Send again** names the message it changes. If another window or a routine wrote in the chat meanwhile, so that the message is not
your last one any more, nothing is changed: the words you typed go into the message box under what is there (with a blank line
between), and a note says so. Nothing you typed is thrown away. A key held down counts once: holding Enter on a row of the search
box opens it once, and holding Enter in the box sends once.

![Your last message open to change: its words in a box, Cancel and Send again under it, the old answer still below](docs/edit.jpg)

**Copy this chat** puts the title and every message on the clipboard as plain text, the person's words and the bot's (a teammate's
answer carries the teammate's name, a picture is written as `[Picture: name]`, a stopped reply ends with `[Stopped]`). The hello
a new bot writes and the hidden rounds of a timed run are left out.

## The Console agent

A bot can answer through an agent you made on the Claude Console, instead of its usual model. It is off
for every bot until you switch it on.

1. Save your Claude key in **Settings** first. The Console uses the same key.
2. Open the bot's editor, switch on **Build this bot on my Console agent**, and press **Find my agents**.
3. Pick an agent and an environment, then save the bot.

Under the switch is this note, which is repeated here: *Console agents are billed at list prices: model
tokens, plus $0.08 an hour of session running time.*

- Each chat keeps its own Console session, so the agent remembers that chat. A chat's session starts over after Regenerate or Edit and send again (the old session still remembers the messages you took back), and the new session is told the messages that were kept.
- Aether talks to the Console at the same address as the Claude API, with your key.

### All bots through one agent

Settings, **Console**, has a switch: **All bots answer through my Console agent**. With it on, every bot
without its own switch answers through the agent you choose there. Each bot keeps its own name, instructions
and notes: Aether sends them to the agent as a briefing, and sends the briefing again when they change.

- A bot's own switch always wins over the switch for all bots.
- The agent has its own tools, so the briefing changes one line of a role's words: "You have only the tools
  Aether lists for you further down" becomes "You have the tools your own environment gives you, and no
  others". Every other word is the same, and words you wrote yourself are sent as they are.
- Team chats and models that run on this PC never use the Console agent.
![The Console part of Settings: the switch for all bots is on, with Lightning chosen](docs/console.jpg)

- The header of a chat says **Console: <agent name>** when the agent answers it. Think and Search are
  greyed out there, as they are for a bot with its own agent.

## Teams

A team is a lead bot and 1 to 4 teammates. You talk with the lead in the team's chat. The lead hands
parts of the job to its teammates, then writes the final answer for you.

1. In the bot rail, under **Teams**, press **+**.
2. Give the team a name (up to 40 characters), pick the lead and pick 1 to 4 teammates. A team has 2 to 5 bots.
3. Press **Create team** (it says **Save** when you change a team later), open the team in the rail and send it a message.

![The team editor: Crew, led by Claude, with Ada as its teammate](docs/teams.jpg)

The rules are these:

- The lead hands a task to a teammate with a `hand_off` block that names the teammate. At most 3 tasks
  in one message and 6 in one reply. A task is up to 2,000 characters.
- **Tasks in one message run at the same time.** The teammates work side by side, so a job that is split into
  three parts takes as long as the slowest part, not all three. The lead gets the answers back in the order it
  wrote the hand-offs, and the board shows the newest task first. Pressing Stop stops every teammate at work.
  The chat shows each answer as it arrives, so its cards can come in a different order from the one the lead reads
  them in. Teammates on a model on this PC take turns instead: that model answers one request at a time, so two at
  once would only slow both down. A teammate that is waiting for its turn shows as working, and Stop ends the wait.
- **The lead reviews and sends weak work back.** Every answer the lead reads ends with its number (`This was
  task 2.`). To send one back, the lead writes `redo:` and that number in place of `to:`, and the exact fixes after
  the `---` line. The same teammate gets the task, its earlier answer and the fixes (it has no memory of its first
  try, so all three are in the message) and does the task again. A part
  can be sent back at most **2 times** (3 rounds in all): Aether counts the rounds itself, so a lead that asks for a
  fourth try is told no and has to use the answer as it is or do that part itself. A send-back counts as a
  hand-off, so it fits in the same limits (3 in one message, 6 in one reply). Only the newest answer of a part can
  be sent back, a send-back that fails (or is stopped) leaves the task as it was so the lead can send it again, and
  a number that does not exist, or a task that belongs to a different teammate, gets a plain refusal and calls nobody.
- **Without files**: a teammate answers once, with no tools and no chat history. Its answer shows as a card
  in the team chat, and the lead gets it back in its next message. An answer over 4,000 characters is cut,
  and ` [cut]` is added to the end.
- A teammate is told that you are not in its conversation, so it cannot ask you anything.
  Where its own level says to ask or to confirm a plan, it picks the sensible option and says what it chose. If
  it cannot go on without something, or a step needs your yes (the three stops above), it says so in its answer,
  and the lead reads that and asks you.
- **With files** (Settings, **Bot tools**, "Let bots read and write files in each chat's folder" on): the team
  chat has one **project folder**. A teammate can read, write and list files there, and it sees what the others
  made. It gets up to 4 messages for one task: after each one, the tools it asked for run and their results come
  back; the last message has its tools off, so it must say what it made. The lead is told how to run the project.
- The **Project** button in a team chat opens the project board: each hand-off is a task (who, what, and a short
  line when it is over), and the files the team wrote are listed under it. The board keeps the latest 60 tasks.
  A send-back is a card of its own with **Round 2 of 3** (or 3 of 3) on it, and the line above the board counts
  how many were sent back. The teammate's answer in the chat says the round under its name too.
- A bot can be in more than one team. Two bots in one team cannot have names that differ only in the
  capital letters A to Z, such as `Ada` and `ada`.
- A bot that answers through the Console agent cannot join a team. Turn that off first.
- A bot that is in a team cannot be deleted. Take it out of the team first.
- **Two limits to know.** A Claude teammate that falls back to a model on this PC (Claude's limit was reached)
  does not wait for its turn, so it can answer at the same time as a teammate that already runs on this PC.
  Writes and file listings in the project folder take turns, one at a time; when a file is locked by another
  program, a write is tried again for up to about 4 seconds and the other writes and listings wait for it.
- **Delete team** removes the team and its chats.

### Sending work back

Here the lead asks Ada to add 40 and 2. Ada says 41, which is wrong, so the lead sends her answer back and says what
to fix. Her second answer is right, but the lead wants a full sentence, so it sends the part back once more. The
third answer is the one the lead uses. Each try is a card of its own in the chat, with its round under Ada's name:

![A team chat: the lead hands Ada a sum, sends her answer back twice and answers with her third try; her second and third cards say Round 2 of 3 and Round 3 of 3](docs/team-rounds.jpg)

The **Project** board shows the same three tries as three tasks, each send-back with its round on it, and counts
them under the title:

<p><img src="docs/team-board.jpg" width="340" alt="The Project board: three tasks for Ada, two of them marked Round 2 of 3 and Round 3 of 3, and the line 3 tasks, 2 sent back"></p>

*The lead's and Ada's words come from a stand-in for Claude. The rounds, the cards and the count on the board are
Aether's: it counts the send-backs itself.*

## Local AI

Local AI runs a model on your own PC through [Ollama](https://ollama.com/download/windows), which is
free. It needs no key, nothing you type leaves the PC, and it works without internet once the model
is downloaded.

![Settings, Local AI](docs/local-ai.jpg)

1. Install Ollama. If it is missing, the notch and **Settings > Local AI** say so and have a button.
2. Open **Settings > Local AI**. Aether shows how much memory the PC has and a list of models, each
   marked *Fits well*, *Fits, close other apps* or *Too big for this PC*.
3. Press **Get** next to a model (a good first pick is marked). The download shows in the notch and
   you can keep chatting meanwhile.
4. Press **Use in this chat**, or pick the model in the model menu of any chat. Any bot can use it.

**Sized for 16 GB.** A model fits well when it needs at most 55% of the PC's memory, which leaves the
rest for Windows and your other apps. Up to 65% it still runs, with a warning to close other apps.
Above that Aether refuses to start it instead of letting the PC crawl. On a 16 GB PC that is
7 models that fit well, 1 that is tight and 3 that are too big:

| Model | Memory while chatting | Download | On 16 GB |
|:--|--:|--:|:--|
| Llama 3.2 1B | 1.9 GB | 1.3 GB | fits well |
| Llama 3.2 3B | 3.2 GB | 2.0 GB | fits well |
| Qwen3 4B | 4.0 GB | 2.5 GB | fits well (first pick) |
| Phi-4 mini | 4.1 GB | 2.5 GB | fits well |
| Gemma 3 4B | 4.7 GB | 3.3 GB | fits well |
| Qwen2.5 Coder 7B | 5.5 GB | 4.7 GB | fits well |
| Qwen3 8B | 6.7 GB | 5.2 GB | fits well |
| Gemma 3 12B | 10.0 GB | 8.1 GB | close other apps |
| Qwen3 14B | 10.9 GB | 9.3 GB | too big |
| gpt-oss 20B | 15.5 GB | 14.0 GB | too big |
| Qwen3 30B | 20.1 GB | 19.0 GB | too big |

The memory figure is the model's file, plus room to remember 8192 tokens, plus a little for the
program. It is an estimate. With more memory more models fit; with less, fewer. You can also type
another Ollama model name; Aether then judges it by the size of its file.

- Local models answer without "thinking" (it is slow without a big graphics card), keep up to 8192
  tokens in mind, and write at most 4096 tokens per answer.
- They cannot see pictures yet. Pick a Claude model for that.
- A model that has not been used for 5 minutes leaves memory by itself. **Free up memory now** in
  Settings does it at once.
- Aether talks to Ollama only on `127.0.0.1:11434`.

### When Claude's limit is reached

When Claude says its usage limit is reached (the rate limit, once Aether has asked three times, or an empty
balance or a spending limit), a reply can go on with a model on this PC instead of stopping. The switch is
in **Settings > Local AI**, *Keep going on this PC when Claude's limit is reached*, and it is **on** by
default. The line under it says which model would carry on, or what is missing: Ollama is not installed, it
is not running, or no installed model fits this PC well.

- Only Ollama that is already running is used, and only a model that **fits well** (the table above). Aether
  starts nothing and downloads nothing for this. Of the models that fit, the biggest answers, because a
  bigger model writes better. Ollama's cloud models (the ones named `-cloud`) are never used: they run on
  Ollama's servers, not on this PC, and a reply must not leave it.
- It happens only before Claude has written a word of the reply, so a reply is never half one model and half
  the other. The reply gets a line above it, *Claude is too busy, so Qwen3 4B on this PC answered this
  one.* (*Claude is out of credits* for a balance), and a notice, *Using this PC for now*, shows once for
  each limit. Both come when the model on this PC writes its first word, not before.
- If the model on this PC cannot write anything either (Ollama stopped, not enough memory, or it ends without
  a word), nothing was carried on: there is no line and no notice, Claude is asked again next time, and the
  error says both halves, *Claude is too busy, and the model on this PC could not carry on*, then why.
- After a limit, Aether leaves Claude alone for two minutes, so the next replies, and the later passes of a
  timed run, come from the model on this PC at once. Then Claude is asked again. Turning the switch on or
  off, or saving a new key, asks Claude again at once.
- The model on this PC reads the text of the chat, as much of the end of it as fits 8192 tokens. It does
  not get thinking or web search, and it cannot see pictures: it is told where a picture was (a turn that
  held only a picture stays, as that note) and, when Search was on, that this reply has no web search, in
  place of the rules for searching and citing, so it does not make up sources. A bot on the Console agent and
  a bot on a local model do not fall back, and a teammate in a team chat falls back without a line of its
  own.
- With the switch off, or with nothing that can carry on, the error under the reply says what happened and
  what to do (turn the switch on, or get Ollama or a model in Local AI), so nobody is left guessing.
- The switch is saved as `limitFallback` in `settings.json`. For other programs: `GET /api/fallback` says
  `{"on", "ready", "model", "label", "reason", "note", "cooling", "limit"}` (`cooling` is true while Claude is
  being left alone for two minutes, and `limit` then says which limit it was, `"rate"` or `"credits"`; when
  Claude is not being left alone `limit` is empty), and `POST /api/fallback` takes `{"on": false}`.

## Your key and your data

- Paste your key in **Settings**. It is encrypted with Windows DPAPI for your Windows account
  and is never shown again. Local AI does not need one.
- Chats, bots, to-do lists, images and the key are kept in `%LOCALAPPDATA%\Aether`. The files that bots
  write are kept in a folder for each chat inside it.
- The screen's own choices are kept there too, in `prefs.json`: the work-time slider, the Think and Search
  switches, the Read aloud and sound settings, the words you typed and did not send, and the hellos that wait for
  a key. Aether opens its screen at a different address each time, and a window keeps what a page saves for each
  address, so a page could not find its own saved choices after a restart. The screen keeps a copy in its own
  storage (reading never waits) and sends every change to Aether a moment later; Aether keeps it on disk and gives
  it back when the screen opens. If Aether cannot be reached, the screen carries on from its own copy and tries
  again; after three failed tries it tells you. Choices that were changed and not yet sent are written down in the
  page, so loading it again does not lose them, and they are sent when the page closes. For other programs:
  `GET /api/prefs` gives `{"prefs": {name: text}}`, and `POST /api/prefs` takes `{"set": {name: text}}` (a `null`
  forgets a name) and answers `{"ok": true, "count": N}`. A name is `aether.` and then letters, digits, dots, dashes
  or underscores, 40 characters at most; at most 24 names, 1 MB a choice and 2 MB in all. A change is kept whole or
  not at all, and one the engine cannot keep is answered with an error and changes nothing.
- Aether's own code connects to the Claude API (when you use a Claude model, or a bot on a Console agent),
  to GitHub (to look for and download updates), and to this PC only: its own server and Ollama, on `127.0.0.1`.
  When you press **Get** for a local model, Ollama downloads it from its library. Nothing else.
- Bots run only the test command you type in Settings, on this PC, and only when you have switched on
  running tests.
- API use is billed to your Anthropic account. Local AI is free.

## Updates

Aether updates itself from this repository's [Releases](../../releases).

- A few seconds after it opens, and every 6 hours after that, it asks GitHub for the newest release.
- A newer release is downloaded to `%LOCALAPPDATA%\Aether\update`, checked against its SHA-256,
  and started once to see that it runs. Nothing is installed unless all of that passes.
- The notch then says **Update 1.0.1 ready**, and a pill stays in the chat list. Press **Restart now**
  to switch to the new version, or just close Aether: the next time you open it, the update goes in
  before the window shows.
- **Settings > Updates** has *Check for updates* and a switch for the automatic check.
- It only talks to GitHub's own addresses (`api.github.com`, `github.com`, `*.githubusercontent.com`)
  over https. Your chats and key are never sent anywhere.
- While swapping, the old exe steps aside as `Aether.exe.old` and is put back if anything fails.
  It is removed on the next start.
- `Aether.exe` is not code-signed. Windows may warn about a copy you download by hand in a browser;
  the copy Aether fetches for itself should not trigger that.

### Publishing an update

1. Push your changes to GitHub.
2. Open **Actions > Release > Run workflow**, type the new version (for example `1.0.1`; it must be
   higher than the last one) and run it.
3. A few minutes later the release has `Aether.exe` and `Aether.exe.sha256`, and every Aether finds it.

You can also publish a release yourself (tag `v1.0.1`); the workflow then attaches the files.
The version of the exe is the number you give. A normal build uses `project(Aether VERSION ...)`
in `CMakeLists.txt`, and nothing else in the code mentions a version.

## Compared with Grok

Grok is xAI's assistant. This section compares Aether with the Grok bot in Telegram and the Grok chat app. The Grok facts come from third-party write-ups, not xAI's own pages (we could not open those). Anything marked **unverified** was not checked. Sources: [TechCrunch on the Telegram deal](https://techcrunch.com/2025/05/28/xai-to-pay-300m-in-telegram-integrate-grok-into-app) and [TechRadar on the Telegram integration](https://www.techradar.com/computing/artificial-intelligence/telegram-gets-some-ai-integration-but-you-may-not-love-the-source). Grok was never run in this project.

### Grok bot (Telegram)

| Feature | Has it? | How it works in Grok | Aether | Aether is weaker | Aether is ahead |
|---|---|---|---|---|---|
| Chat with an AI | Yes | Inside Telegram chats; pinned at the top of the chat list | Its own desktop window, with a bot rail and chat list | Needs a Windows PC; no phone app | Works offline with local AI (Ollama) |
| Several bots with their own look and rules | No (one Grok bot; Telegram warns about fake ones) | One assistant | 15 icons, 12 ready-made companions, per-bot instructions, teams | Desktop app only; phone-width layout checked in a 420 px window, not on a phone | Bots are yours to shape |
| Summaries of unread messages and PDFs or links | Reported (unverified) | Summaries inside Telegram | Not built | Missing | Not applicable |
| Rewrite or restyle a message | Reported (unverified) | Rewrites in Telegram | Not built | Missing | Not applicable |
| Web search with sources | Unverified | Unverified | Search switch with Searched chips and Sources, and bots that open the pages they find and read them as text | Pages open as text only: no scripts or logins, and only a plain search or filter form is sent, with a button of it pressed | Shows the sources it used, and each page it opened is a chip that links to it |
| Keeps notes or memory per bot | Unverified | Unverified | Memory manager: see, add, edit, delete | None known | You can see and edit every note |
| Share a bot without keys | Unverified | Unverified | Export and import a bot file; keys, chats and notes never go in | None known | Keys stay on your PC |

Sign-in and model choice: Grok needs a Telegram account and an xAI account. Aether needs a Claude key, or no key at all when the local AI runs on your PC.

### Grok chat app

We could not find a source we could open that lists the Grok chat app's current features, so this part is **unverified** as a whole. We did not compare the two apps feature by feature.

### The Grok bot perks that were asked for

A request for "the same perks as the Grok bot" came with a list of ten, and a later message added an eleventh. Each is marked **Built** (made for that request), **Already had** (Aether had it before), **Already had, then finished** (Aether had it, and this job closed the gaps in it), **Partly** (some of it, with what is missing named) or **Skipped** (not built, with the reason). The list came with the request; it was not checked against Grok itself.

| # | Perk | Status | In Aether |
|---|---|---|---|
| 1 | A lead bot that splits a big job across teammates and puts the results together | Already had, then finished | Teams: the lead hands tasks to 1 to 4 teammates who work at the same time, reads their answers and sends weak ones back (up to twice, counted by the app), each team chat keeps its own history, and the project board shows the rounds and the files they wrote. Missing: no @mentions, and a team holds 5 bots (the list said 6) |
| 2 | Buttons that offer the next step | Already had | The **Be proactive** switch: up to four next-step buttons under the newest reply |
| 3 | Files, tests and an agent with a console | Partly | File tools in the chat's own folder, `run_tests`, the opt-in Console agent, and web pages a bot opens and reads as text, with the search and filter forms on them (see [Reading web pages](#reading-web-pages)). Skipped: watching the screen, and browsing that needs scripts or logins (links and the buttons of a plain search or filter form can be pressed, nothing more) |
| 4 | Memory and notes | Partly | The Memory manager, and per-bot notes that a restarted bot reads first. Skipped: facts shared between bots, browser sessions |
| 5 | A library of skills | Partly | Skills in Settings, switched on per bot or per chat, the `/` menu and **Save as skill**. Skipped: connected apps (MCP) and teaching a skill by recording |
| 6 | A vault and logged-in browser actions | Skipped | Aether reads public pages as text and follows their links, but it cannot log in or run scripts: it follows links and presses the buttons of a plain search or filter form on the same site, and nothing else, so a vault of logins would have nothing safe to be used for |
| 7 | Tasks that run on a schedule | Built | Routines: every day at a time or every 15 to 1440 minutes, history, pause, **Run now**. Skipped: routines that start from an event (GitHub, email, a web hook) |
| 8 | Voice | Partly | **Read aloud** and automatic reading. Skipped: voice input (the Windows web view has no speech recognition) |
| 9 | Share a bot | Already had | Export a bot to a file and import it; keys, chats and notes never go in |
| 10 | Approval cards before risky steps | Skipped | No approval cards. The autonomy setting makes a bot stop and ask in the chat before a risky step, and spending money, deleting your things and sending as you always stop to ask, in every mode (a rule in the bot's instructions, not a lock in the program) |
| 11 | Search chat history, and read teammates' transcripts (only with the lead) | Built | The `search_chats` and `read_chat` tools (see [Looking back through old chats](#looking-back-through-old-chats)): a bot searches and reads its own old chats, and only the lead of a team, in the team's own chat, can look in a teammate's chats. Missing: a bot cannot search every chat in the app, and there is no word index (a search reads the newest 300 chats) |

### What this comparison leaves out

- Price, usage limits and subscription plans for either Grok product.
- Answer quality, speed and accuracy. Grok was never run, so no test here says which answers better.
- Image and video generation, voice in Grok, and any Grok feature not named in the sources above.
- Anything about how xAI keeps or uses data. Read xAI's own policy before deciding.

## Build it

You need Windows 10 or 11 (x64) with the WebView2 Runtime (already part of Windows 11),
Visual Studio 2022 Build Tools with C++, and CMake 3.24 or newer.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

That makes `Aether.exe` in the project folder. Run it, open Settings, paste your key (or set up
Local AI).

The files in `web/` and `res/aether.ico` are built into the exe, so a change to the screen or the icon
needs a rebuild.

### The app icon

<p><img src="docs/app-icon.png" width="128" alt="The Aether icon: a chunky white letter A with a thick shaded wall behind it, standing on an aqua, blue and violet tile"></p>

The icon is a chunky clay letter A in the same 2.5D style as the bot faces: lit from the top left, a
wall of shaded slices behind it and a soft shadow. `res/aether.ico` (the file icon, the taskbar and
the window) is drawn by a script, so you can change the picture and redraw it:

```powershell
pip install pillow
python tools/make_icon.py
```

It makes nine sizes, from 16 to 256 pixels; the small ones are drawn plainer and bolder so they stay
clear in the taskbar. The same picture is the logo at the top of the rail. Its numbers (the tile, the
letter, how deep the wall is, the colours) live in `tools/logo_svg.py`, which both the icon and the
logo come from. After you change a number there, write the logo into the page (this needs no Pillow):

```powershell
python tools/logo_svg.py --write
```

A test checks that the logo in `web/index.html` is exactly what that script writes, so the icon and
the logo cannot drift apart.

## Test it

Needs Python 3 and Node.js 22 or newer. No test calls the real Claude API, GitHub, Ollama or a real
website, and none needs a key. Stand-in servers in `tests/` play those parts (`fake_web.py` is the little site
that the page-reading tests open).

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1 -Test
```

```powershell
node tests/ui_probe.js
```

The first builds Aether, then runs the C++ tests, the Node tests and the API tests. It also builds a second
copy numbered 99.0.0 (`build-new\`), which the update tests install over a copy of the first one. To run
only the Node tests, use this command (all twenty-four files):

```powershell
node --test tests/test_markdown.js tests/test_icons.js tests/test_page.js tests/test_work.js tests/test_sounds.js tests/test_orb.js tests/test_effects.js tests/test_teams.js tests/test_research.js tests/test_voice.js tests/test_companions.js tests/test_memory.js tests/test_agent.js tests/test_demos.js tests/test_share.js tests/test_skills.js tests/test_routines.js tests/test_prompts.js tests/test_jobs.js tests/test_prefs.js tests/test_palette.js tests/test_design.js tests/test_sources.js tests/test_start_stress.js
```

The C++ tests are one program, `aether_tests.exe`. With no arguments it runs every group and that whole run is the
one that counts. Names after it run only those groups, which makes a change to one part quick to check, for example
`aether_tests.exe tools web_forms` (a name that is not a group stops with a list of the groups and exit code 2).

The second command drives the real window off-screen against the stand-ins, checks every screen and state
(first run, chats, Stop, errors, to-do lists, bots and their faces, next-step buttons, Think and Search, web pages,
Read aloud, companions and starter buttons, a bot's memory, Local AI, updates, teams and their chats, narrow windows and more) and saves
pictures to `screenshots\`.

Add `--new-exe build-new\Release\Aether.exe` (the 99.0.0 copy that `build.ps1 -Test` makes) to also go
through an update that works: the download in the notch, the "ready" notice and the restart question.

Where there is no WebView2 (Linux, a build server), the same checks can run in Chrome or Chromium:

```bash
node tests/ui_probe.js --browser /path/to/chromium --exe /path/to/Aether.exe
```

`--exe` may also be a wrapper script that starts the exe, for example through Wine.

A start that stalls is rare and cannot be seen in a single run, so there is a separate loop for it. It starts
`Aether.exe --serve` again and again (each time with a data folder of its own and the Claude, Ollama and update
addresses pointed at a port nobody listens on), loads the page and its 24 style sheets and scripts a few at a time the
way a browser does, and counts the starts where a file never came (stalled) and the starts that ended or answered badly
(failed). It needs no browser, and it is not part of the normal test run:

```bash
node tests/start_stress.js --rounds 60 --exe /path/to/Aether.exe
```

The last line says how many starts stalled and how many failed. The exit code is 0 when none did, 1 when any did, and 2
when the loop itself could not run (an option it does not know or a value it cannot use, no program at the path, a
program that cannot be started). A stall is a file, or the page itself, that was asked for and not answered within
`--limit` (8000 ms unless told otherwise). Anything else that goes wrong is a failure: the program ended (before or
after it was ready), answered with an error or with nothing, cut a file off, or never wrote `run.json` within `--ready`.
`--exe` can be a wrapper script, for example one that starts the program through Wine: on Linux and macOS a start is
stopped as a whole group of processes, so the wrapper does not have to hand over to the program. A Ctrl-C, a hang-up of
the terminal or a kill stops the program that is running and removes its folder, and the loop ends with 130, 129 or 143
(a `kill -9` cannot be caught by anything). Run the loop on a build that has changed how threads or the server start,
and run it while the PC is busy too: the stall depends on timing. On the real `Aether.exe` under Wine, the build from
before the thread fix did not stall once in 240 starts on a quiet PC, and stalled 7 times in 720 starts while six busy
loops used every core (`--wait 0`); the fixed build stalled 0 times in both runs. So a quiet PC can pass 240 starts of a
build that has the fault. What the loop counts is itself tested, in `tests/test_start_stress.js`: it runs the loop against a small stand-in for the program
(`tests/fake_aether.js`, which a `--exe` that ends in `.js` is run as) that stalls on every second start, ends before it
is ready, ends once it is ready, ends while its files are loaded, is never ready, ignores a request to stop, answers a
file with nothing, with 404 or only in part, answers the page itself with an error, and names too few files.

## Command line

| Option | Meaning |
|:--|:--|
| `--data <folder>` | Keep data somewhere else (or set `AETHER_HOME`) |
| `--size 1200x800` | Window size |
| `--serve` | Only the local server, no window (used by the tests) |
| `--offscreen` | A window that is never visible (used by the tests) |
| `--expect-version 1.2.3` | Exit 0 if this exe is that version, then stop (the update's start-up check) |
| `--after-update <pid>` | Wait for that process to close first (added by an update when it restarts Aether) |

### Environment variables

You do not need these. The tests use them to point Aether at stand-ins.

| Variable | Meaning |
|:--|:--|
| `AETHER_HOME` | The data folder, like `--data` |
| `AETHER_API_BASE` | Address to use instead of the Claude API |
| `AETHER_OLLAMA_BASE` | Address to use instead of Ollama on `127.0.0.1:11434` |
| `AETHER_OLLAMA_EXE` | Path of `ollama.exe`, when it is not in the usual place |
| `AETHER_RAM_GB` | Pretend the PC has this much memory (to see the Local AI list for another size) |
| `AETHER_MINUTE_MS` | How long a work minute lasts, in milliseconds (60000 by default). The tests make it short |
| `AETHER_UPDATE_BASE` | Address to use instead of GitHub for updates (with `--serve`, this also turns updates on) |
| `AETHER_UPDATE_AUTO=1` | With `--serve`, check for updates by itself |
| `AETHER_WEB_ALLOW_LOCAL=1` | Lets a bot open a page on this PC (`127.0.0.1`), so the tests can use a stand-in site. Every other address on this PC's network stays refused, and a normal start never reads this |

## The look

Every screen is drawn from one set of named values at the top of `web/styles.css` (`:root`). A style sheet does not
write a raw number where a value has a name:

| Group | Names | What they are |
|:--|:--|:--|
| Colour | `--bg`, `--ink`, `--muted`, `--panel`, `--surface-1` to `--surface-3`, `--green`, `--amber`, `--danger` (and their `-fill` and `-line` shades) | The night surface, the ink on it, and the three status colours. A bot's own colour is `--a1` and `--a2` |
| Space | `--sp-2` to `--sp-48` | A 2 px grid for padding, margins and gaps |
| Corners | `--r-xs` to `--r-3xl`, `--r-pill` | Eight corner sizes |
| Type | `--fs-nano` (10 px) to `--fs-display` (36 px) | Eleven text sizes |
| Depth | `--drop-1` to `--drop-4`, `--hi-1` to `--hi-3`, `--focus-ring` | Shadows, the lit top edge of a raised thing, and the ring around a focused control |
| Motion | `--dur-1` to `--dur-5` (120 to 700 ms), `--ease`, `--spring` | How long a change takes, and its curve |
| Layers | `--z-bg` to `--z-tip` | What sits in front of what, from the page to a tooltip |

With "reduce motion" on in Windows, every animation and transition stops. `tests/test_design.js` reads the three
style sheets and fails when a rule writes a raw radius, text size, gap, layer number, duration or colour, when a
variable is used but never defined, when an animation is defined twice, or when a window width (or, for the few rules
that ask how wide the top bar is, a bar width) is used that is not one of the few Aether designs for. It also checks that
the scales above keep their steps, and that each of those rules can catch a bad sample.

## Layout

| Folder | What is in it |
|:--|:--|
| `src/` | The app: window, local server, Claude and Ollama clients, to-do lists, next-step buttons, bot starter buttons and bot notes, the roles and their default instructions and the autonomy levels (`prompts`), the screen's saved choices (`prefs`), the work timer (`work`), bot tools (`tools`), notices and reminders (`notify`, `reminders`), the Console agent (`console`), teams (`team`), updater, storage |
| `web/` | The screen: `index.html`, `styles.css` and `effects.css` (the look and the rail motions), `app.js` (the screen's logic), `teams.js` and `teams.css` (the team list and editor), `work.js` (the timer slider and ETA), `research.js` (the Think and Search switches and the checks on what they show), `voice.js` (what Read aloud says, how it is cut up, the saved voice settings), `companions.js` (the twelve companions, how a free name is chosen, how starter lines are checked), `memory.js` (the rules and the sentences for a bot's notes, and the bodies of the changes), `skills.js` (the rules for saved skills: names, steps, and the limits on a bot and a chat), `routines.js` (the rules for routines: names, prompts, times, the limit of 20, and the words for when each one runs next), `prompts.js` (the page's side of a bot's instructions: what the box holds, what is saved, the words above the box and the size count), `jobs.js` (how a to-do list stands, the words for tasks waiting on you, and what Save sends), `prefs.js` (the screen's side of its saved choices: what it keeps for itself, what it sends to Aether and when), `palette.js` (what the Ctrl+K search matches and in what order, the shortcut list, what a copied chat looks like and which message can be edited), `sounds.js` (the sounds), `orb.js` (the orb), `effects.js` (the rail motions), `icons.js` (the 15 bot faces) and `lib.js` (Markdown and helpers), built into the exe |
| `presets/` | Lightning's instructions, which a bot builds on when its **Build on Lightning** switch is on |
| `res/`, `tools/` | The app icon (`aether.ico`, drawn by `tools/make_icon.py` from the numbers in `tools/logo_svg.py`) and Windows resources |
| `third_party/` | Microsoft's WebView2 loader and its licence |
| `tests/` | The C++ tests (`cpp/`), the API tests (`test_api.py`), the Node tests (`test_*.js`, among them `test_design.js` for the look and `test_sources.js` for how the C++ code starts threads), the screen check (`ui_probe.js`, with `speech_stub.js`, a speech engine that says nothing aloud and keeps a list of what it was asked to say), the start-up loop (`start_stress.js`, many starts of the real program, each loading the page) with its own test (`test_start_stress.js`, run against `fake_aether.js`), and stand-ins for Claude, Ollama and GitHub |
| `docs/` | The pictures in this file |
| `.github/` | The release workflow |

## Licence

MIT, see [LICENSE](LICENSE). The WebView2 loader has
[its own licence](third_party/WebView2Loader.LICENSE.txt).
