# Aether as an always-on agent: plan

The owner's idea: Aether is a proactive agent that is always on. It can start threads, switch their models, message them
silently and delete them. It gives a morning brief every day, and it reaches out only when it lacks permission.

## Mapping onto what Aether already has
| Idea | Already there | New |
| --- | --- | --- |
| Always on | work loop (`work.cpp`), brief timer, status timer | one **agent loop** thread that ticks every 5 s |
| Threads | one main chat only | **agent threads**: a goal, a model, a status and a silent inbox each (`src/agent.*`, `agent.json`) |
| Switch a thread's model | model picker for the chat | `set_model` on a thread, checked against the real model list |
| Message a thread silently | work mode "say" | `message`: goes to the thread's inbox, never pings the owner |
| Delete a thread | `clear_main_chat` archives | `remove`: moves the thread to an archive list in the same file. Nothing is lost |
| Morning brief | PR #18 (`brief.cpp`) | unchanged; the agent loop will hand it the thread summaries later |
| Ask only without permission | tool switches, confirm boxes | a **permission table** per action; an action set to "ask" becomes a pending request, which is the only thing that can ping the owner |

## Safety rules kept
- Defaults: create and switch model and message are allowed; **delete asks first**. The owner can pick "always allow" on a request.
- Delete never destroys data: the thread is kept in `archived` inside `agent.json`.
- Models must pass `config::is_model`. Thread and inbox sizes are capped.
- Tools stay behind the same switches as the main chat. Writing files and running commands are not widened.
- The loop only drives threads whose status is `active`, at most 2 at a time, one step per thread every 60 s.

## Pieces, in order
1. **Thread manager + loop skeleton (this PR):** pure logic in `src/agent.*` with tests, saved to `agent.json`, the 5 s loop that saves and picks due threads, and the API `/api/agent*`.
2. **Step runner:** each due thread runs one model step with its model and its inbox (reusing the work-mode turn code), then `record_step`.
3. **Agent tools:** the main chat gets tools `thread_create`, `thread_model`, `thread_message`, `thread_delete`, so Aether itself can manage threads.
4. **Permission pings:** a quiet badge and a Windows toast for pending requests only. Nothing else ever pings.
5. **Morning brief:** includes what each thread did overnight.
6. **Window:** a small threads panel (list, status, last note, model picker, pending requests).

## Not decided (assumptions made)
- "Delete" means archive inside `agent.json`, never wipe.
- Threads are Aether's own background workers, not extra chats in the sidebar.
