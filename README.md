# Aether

A chat app for Windows. Talk to Claude with your own Anthropic API key, or to AI models that run
on your own PC. One small `.exe`, written in C++, with a roster of bots you can shape.

![A chat with the Lightning bot](docs/chat.jpg)

## What it does

- **Bots.** A big vertical rail on the left holds your bots. Lightning (a builder) and plain Claude
  come first; add your own with a name, a colour, one of 15 faces, a model and instructions. Every
  bot has its own look and its own chats, and builds on Lightning's way of working unless you switch
  that off. See [Bots and icons](#bots-and-icons).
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
- **Read aloud.** A button under every reply reads it out loud with a voice from Windows. Settings has the
  voice, the speed, and a switch that reads new replies by themselves. See [Read aloud](#read-aloud).
- **Bot tools.** Bots can keep notes, set reminders, work out sums, roll dice, read and write files in
  their chat's folder, and run your tests. See [Bot tools](#bot-tools).
- **Notices and sounds.** Notices from bots and reminders show in the app and, if you want, as balloons
  from the taskbar. Sci-fi sounds mark the app's actions, with mute and volume. See
  [Notices and sounds](#notices-and-sounds).
- **The Console agent.** A bot can answer through an agent you made on the Claude Console. It is off
  until you switch it on. See [The Console agent](#the-console-agent).
- **Teams.** A lead bot hands tasks to 1 to 4 teammates and writes the final answer. See [Teams](#teams).
- **An orb in each bot chat** shows what the bot is doing: idle, thinking, writing, working, done or a
  problem.
- **Local AI.** Chat with models on your own PC through Ollama. No key, nothing leaves the PC, and
  the list is sized for a 16 GB machine. See [Local AI](#local-ai).
- **Chats.** Replies stream in, with Stop and Regenerate. Search, rename and delete.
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

### Building on Lightning

Lightning's instructions (`presets/lightning.txt`) are a way of working: say what "done" looks like,
build the riskiest part first, state your assumptions, never ship placeholders, check the work and say
what was and was not checked. **Every bot you make builds on that way of working.** The **Build on
Lightning** switch in a bot's editor is on for new bots.

- **On:** every chat with the bot starts with Lightning's instructions, then one line saying who the
  bot is (*You are called "Study buddy", not Lightning*), then the bot's own instructions. Where its
  own words and Lightning's disagree, its own win. With no instructions of its own, the bot is just
  Lightning's way of working under its own name.
- **Off:** the bot is told only its own instructions (empty means plain Claude).
- New bots and bots saved by an older version start **on**. Plain Claude starts **off**. Either can be
  switched. Lightning has no switch, because it is the base.
- If you change Lightning's instructions (**Edit** on Lightning), every bot built on it follows.
- It costs room: Lightning's text is about 900 tokens. That is nothing for Claude, and about a ninth of
  the 8192 tokens a local model keeps in mind, so switch it off for a local model that has little to spare.

### Proactive bots

Every bot is **proactive** until you switch **Be proactive** off in its editor, Lightning and plain
Claude too. A proactive bot is told to do the whole job instead of describing it, to pick the most
sensible reading of an unclear request and say in one line which one it picked, to ask a question only
when a wrong guess would waste a lot of work, and to try another way before it says it is stuck.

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
  cost about 270 tokens. Like Lightning, switch them off for a local model that has little room to spare.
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
- **Escape** closes the list and puts the focus back on the **Skills** button.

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
| The next task and `1/4` | The chat has a to-do list | Open the to-do list |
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
- **Regenerate** puts the list back the way it was before the reply it replaces.

## Work time

Under the send bar, a slider sets how long the bot may work on your message. **Off** is the default,
and it gives one answer, as before. Drag it to a number of minutes, from 1 to 480 (eight hours), or to
**Continuous**, which has no time limit. The slider says what it picked. It is saved on this PC, so every
chat uses the same time.

- A timed run works in passes. The bot reports how far along it is, and each pass shows as a small chip
  in the thread.
- The **ETA** strip under the send bar shows the progress and when the job should be finished.
- A run ends when the bot says the job is finished, when the time is up, after 120 passes, or after three
  passes in a row that moved nothing forward. **Stop** ends it at once. The thread says why it ended.
- The bot is told how to use its time: plan first, build in small steps and check each one, do not repeat
  itself, and say plainly what it could not check.
- Without a time, a run that keeps asking for tools stops after six passes in a row.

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

- The **test command** and its time limit (5 to 600 seconds) are in the same tab. The command runs in the
  Windows command prompt, in the chat's folder. The tab says it plainly: *Only type a command you trust.*
- A bot reaches only its own chat's folder, `%LOCALAPPDATA%\Aether\workspaces\<chat>`. Paths may not be
  absolute, may not go up with `..`, and may be at most four folders deep. A file holds up to 200 KB, a
  folder up to 60 files and 5 MB, and `read_file` returns up to 20,000 characters.
- A test run's output is kept to 6,000 characters: the first 1,500, then the end. A reply may use up to
  eight tools; the rest are turned down.

## Notices and sounds

- A **notice** is a short message from a bot's `notify` tool, or a reminder that has come due. It shows as
  a toast at the top right of the window. Up to three stay on screen. Each goes after six seconds, when
  you close it, or when a fourth one comes (the oldest goes first).
- With **Show desktop notices** on in Settings > Bot tools, each notice also shows as a balloon from the
  taskbar.
- The app's actions make sounds: 12 short sci-fi sounds that the app makes itself, with no sound files.
  **Settings > Sound** turns them off and sets the volume. It starts at 50%, and the choice is kept on
  this PC.

## The Console agent

A bot can answer through an agent you made on the Claude Console, instead of its usual model. It is off
for every bot until you switch it on.

1. Save your Claude key in **Settings** first. The Console uses the same key.
2. Open the bot's editor, switch on **Build this bot on my Console agent**, and press **Find my agents**.
3. Pick an agent and an environment, then save the bot.

Under the switch is this note, which is repeated here: *Console agents are billed at list prices: model
tokens, plus $0.08 an hour of session running time.*

- Each chat keeps its own Console session, so the agent remembers that chat.
- Aether talks to the Console at the same address as the Claude API, with your key.

### All bots through one agent

Settings, **Console**, has a switch: **All bots answer through my Console agent**. With it on, every bot
without its own switch answers through the agent you choose there. Each bot keeps its own name, instructions
and notes: Aether sends them to the agent as a briefing, and sends the briefing again when they change.

- A bot's own switch always wins over the switch for all bots.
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
- **Without files**: a teammate answers once, with no tools and no chat history. Its answer shows as a card
  in the team chat, and the lead gets it back in its next message. An answer over 4,000 characters is cut,
  and ` [cut]` is added to the end.
- **With files** (Settings, **Bot tools**, "Let bots read and write files in each chat's folder" on): the team
  chat has one **project folder**. A teammate can read, write and list files there, and it sees what the others
  made. It gets up to 4 messages for one task: after each one, the tools it asked for run and their results come
  back; the last message has its tools off, so it must say what it made. The lead is told how to run the project.
- The **Project** button in a team chat opens the project board: each hand-off is a task (who, what, and a short
  line when it is over), and the files the team wrote are listed under it. The board keeps the latest 60 tasks.
- A bot can be in more than one team. Two bots in one team cannot have names that differ only in the
  capital letters A to Z, such as `Ada` and `ada`.
- A bot that answers through the Console agent cannot join a team. Turn that off first.
- A bot that is in a team cannot be deleted. Take it out of the team first.
- **Delete team** removes the team and its chats.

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

## Your key and your data

- Paste your key in **Settings**. It is encrypted with Windows DPAPI for your Windows account
  and is never shown again. Local AI does not need one.
- Chats, bots, to-do lists, images and the key are kept in `%LOCALAPPDATA%\Aether`. The files that bots
  write are kept in a folder for each chat inside it.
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
| Web search with sources | Unverified | Unverified | Search switch with Searched chips and Sources | None known | Shows the sources it used |
| Keeps notes or memory per bot | Unverified | Unverified | Memory manager: see, add, edit, delete | None known | You can see and edit every note |
| Share a bot without keys | Unverified | Unverified | Export and import a bot file; keys, chats and notes never go in | None known | Keys stay on your PC |

Sign-in and model choice: Grok needs a Telegram account and an xAI account. Aether needs a Claude key, or no key at all when the local AI runs on your PC.

### Grok chat app

We could not find a source we could open that lists the Grok chat app's current features, so this part is **unverified** as a whole. We did not compare the two apps feature by feature.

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

Needs Python 3 and Node.js 22 or newer. No test calls the real Claude API, GitHub or Ollama, and
none needs a key. Stand-in servers in `tests/` play those parts.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1 -Test
```

```powershell
node tests/ui_probe.js
```

The first builds Aether, then runs the C++ tests, the Node tests and the API tests. It also builds a second
copy numbered 99.0.0 (`build-new\`), which the update tests install over a copy of the first one. To run
only the Node tests, use this command (all sixteen files):

```powershell
node --test tests/test_markdown.js tests/test_icons.js tests/test_page.js tests/test_work.js tests/test_sounds.js tests/test_orb.js tests/test_effects.js tests/test_teams.js tests/test_research.js tests/test_voice.js tests/test_companions.js tests/test_memory.js tests/test_agent.js tests/test_demos.js tests/test_share.js tests/test_skills.js tests/test_routines.js
```

The second command drives the real window off-screen against the stand-ins, checks every screen and state
(first run, chats, Stop, errors, to-do lists, bots and their faces, next-step buttons, Think and Search, Read aloud,
companions and starter buttons, a bot's memory, Local AI, updates, teams and their chats, narrow windows and more) and saves
pictures to `screenshots\`.

Add `--new-exe build-new\Release\Aether.exe` (the 99.0.0 copy that `build.ps1 -Test` makes) to also go
through an update that works: the download in the notch, the "ready" notice and the restart question.

Where there is no WebView2 (Linux, a build server), the same checks can run in Chrome or Chromium:

```bash
node tests/ui_probe.js --browser /path/to/chromium --exe /path/to/Aether.exe
```

`--exe` may also be a wrapper script that starts the exe, for example through Wine.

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

## Layout

| Folder | What is in it |
|:--|:--|
| `src/` | The app: window, local server, Claude and Ollama clients, to-do lists, next-step buttons, bot starter buttons and bot notes, the work timer (`work`), bot tools (`tools`), notices and reminders (`notify`, `reminders`), the Console agent (`console`), teams (`team`), updater, storage |
| `web/` | The screen: `index.html`, `styles.css` and `effects.css` (the look and the rail motions), `app.js` (the screen's logic), `teams.js` and `teams.css` (the team list and editor), `work.js` (the timer slider and ETA), `research.js` (the Think and Search switches and the checks on what they show), `voice.js` (what Read aloud says, how it is cut up, the saved voice settings), `companions.js` (the twelve companions, how a free name is chosen, how starter lines are checked), `memory.js` (the rules and the sentences for a bot's notes, and the bodies of the changes), `skills.js` (the rules for saved skills: names, steps, and the limits on a bot and a chat), `routines.js` (the rules for routines: names, prompts, times, the limit of 20, and the words for when each one runs next), `sounds.js` (the sounds), `orb.js` (the orb), `effects.js` (the rail motions), `icons.js` (the 15 bot faces) and `lib.js` (Markdown and helpers), built into the exe |
| `presets/` | Lightning's instructions, which every bot builds on unless you switch that off |
| `res/`, `tools/` | The app icon (`aether.ico`, drawn by `tools/make_icon.py` from the numbers in `tools/logo_svg.py`) and Windows resources |
| `third_party/` | Microsoft's WebView2 loader and its licence |
| `tests/` | The C++ tests (`cpp/`), the API tests (`test_api.py`), the Node tests (`test_*.js`), the screen check (`ui_probe.js`, with `speech_stub.js`, a speech engine that says nothing aloud and keeps a list of what it was asked to say), and stand-ins for Claude, Ollama and GitHub |
| `docs/` | The pictures in this file |
| `.github/` | The release workflow |

## Licence

MIT, see [LICENSE](LICENSE). The WebView2 loader has
[its own licence](third_party/WebView2Loader.LICENSE.txt).
