# Agents Code: technical details

How Agents Code works inside, how it is installed by hand, and how to maintain it. For what it
does and how a team uses it, see the [README](../README.md).

## Contents

- [How it works](#how-it-works)
- [Supported clients](#supported-clients)
- [Installation details](#installation-details)
- [Search and memory from the terminal](#search-and-memory-from-the-terminal)
- [How the library is handed out to each client](#how-the-library-is-handed-out-to-each-client)
- [Dashboard views](#dashboard-views)
- [Obsidian export](#obsidian-export)
- [Maintenance](#maintenance)
- [Configuration](#configuration)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)
- [Development](#development)
- [Limitations and roadmap](#limitations-and-roadmap)

## How it works

```mermaid
flowchart TB
    subgraph Clients["Your agents"]
        direction LR
        CC[Claude Code]
        CX[Codex]
        CU[Cursor]
    end

    H["Hooks: hooks/*.js<br/>automatic capture and recall<br/>(one set, --client adapter)"]
    M["MCP server: bin/mcp.js<br/>memory_search, memory_recent, memory_save"]
    DB[("memory.db<br/>SQLite + FTS5 + sqlite-vec<br/>hybrid search with RRF")]
    OL["Ollama, nomic-embed-text<br/>(optional, localhost)"]
    V["Dashboard :4317, CLI,<br/>Obsidian export"]

    Clients -->|lifecycle events| H
    Clients <-->|tool calls| M
    H <-->|store, inject memory| DB
    M <-->|search, save| DB
    DB <-.->|embeddings| OL
    DB --> V
```

### Two ways in

1. **Hooks (automatic).** Each client runs a small Node script on lifecycle events. The scripts are
   the same for all three clients; a `--client codex|cursor` flag tells
   [`lib/hook-io.js`](../lib/hook-io.js) how to translate that client's input and output formats.
2. **MCP server (on demand).** [`bin/mcp.js`](../bin/mcp.js) is a dependency-free MCP server over
   stdio. The agent can call it whenever it needs to look something up or remember something.

### What each hook does

| Event (Claude Code / Codex) | Cursor event | Script | What it does |
|---|---|---|---|
| `SessionStart` | `sessionStart` | `session-start.js` | Injects the 8 most recent prompts, answers and notes of this project. Starts a background job that fills in missing embeddings and warms up the model. |
| `UserPromptSubmit` | `beforeSubmitPrompt` | `user-prompt-submit.js` | Stores the prompt. Runs a hybrid search with it and injects up to 3 relevant memories from earlier sessions. |
| `PostToolUse` | `postToolUse` | `post-tool-use.js` | Stores a one-line summary of the tool call (command run, file edited, search made). |
| `Stop` | `afterAgentResponse` | `stop.js` | Stores the agent's final answer (one-line replies are skipped). |

Injected memory is always labelled as unverified notes with their date, so the agent checks the
current state before trusting it.

### Data model

Everything lives in one table, `observations`, with a full-text index and a vector index next to it:

| Column | Meaning |
|---|---|
| `kind` | `user_prompt`, `session_summary` (an answer), `tool_use`, `note` (saved through MCP) or `fact` (distilled from a finished session) |
| `summary` | The compact, redacted text that is indexed and shown |
| `project_path` | The working directory of the session |
| `session_id` | The client's session or conversation ID |
| `source` | Which client stored it: `claude`, `codex` or `cursor` |
| `tool_name`, `detail`, `created_at` | Extra metadata |

### How search decides what is relevant

1. **Keywords.** The query is reduced to its significant terms (accents, stopwords in English and
   Spanish and very short words are removed) and matched with FTS5. A hit must share at least two
   significant terms with the query, so a single common word is not enough.
2. **Meaning.** The query is embedded locally and compared with stored vectors by cosine distance.
   Only matches closer than `0.3` count. Vector search always returns some nearest match, even
   when nothing is relevant, so this cutoff is what keeps noise out. It was calibrated on real data
   (related queries 0.18-0.29, unrelated 0.32-0.42).
3. **Fusion.** Both rankings are combined with Reciprocal Rank Fusion, so a memory that ranks well
   in either list rises to the top.
4. **Clean-up.** Notes that say almost the same thing (Jaccard similarity of 0.6 or more) keep only
   the newest one, so "X is broken" does not come back after "X is fixed". Memories from the current
   session are skipped, because they are already in the conversation.

### Distilled facts

Raw prompts and answers are noisy: in a real database about 94% of the rows are tool calls and
only a handful are notes someone chose to save. So Agents Code distils each finished session into
up to five facts, in the background:

1. At every session start, `bin/distill.js` is spawned detached (it never delays the session).
2. It picks up to 3 sessions from the last 30 days that have been idle for 20 minutes and have
   new prompts or answers since they were last distilled.
3. Their prompts, answers and touched files go to a local model (`qwen2.5:7b` by default) with
   instructions to keep only the **final state**: how something works, decisions, business
   rules and explicit to-dos (`Pendiente: …`).
4. The output is validated (JSON, length, secrets redacted, log-style lines like "file X was
   modified" dropped) and stored as `kind = 'fact'`. A new fact replaces any older fact of the
   same project with a Jaccard similarity of 0.5 or more.

Facts weigh 1.6× in the fused ranking, together with notes, and session start injects them in
their own section, open to-dos first. Without the model installed, nothing changes.

Tool calls are still stored (keyword search over MCP finds them), but they no longer get vectors
and are no longer injected with prompts: they were the main source of unrelated memory.

### Project scope

Memory is scoped by folder. A session in `/a/b/c` sees memory from that folder, its subfolders and
its parent folders down to (but not including) your home directory, so a monorepo's `apps`,
`apps/api` and `apps/api/src` behave as one project, with or without git. Unrelated projects never
see each other's memory.

**Named projects** (stored as tags) go further. Sibling folders do not share memory by default: with
`~/proyectos/miapp/app` and `~/proyectos/miapp/api` (two GitHub repos you work on together), a
session in `app` does not see what was done in `api`. A tag groups one or more root folders, and
every session inside any of them shares memory with all of them. Tag `~/proyectos/miapp` and both
repos share; tag `~/work/api` and `~/clients/app` together and two repos in unrelated places
share. Injected memory says which tag applies and marks lines from another folder, as in
`[api] The API signs JWTs with RS256`, so the agent knows where each one comes from. A root that
contains your home directory is rejected because it would merge every project.

The dashboard's **Proyectos** tab lists every folder Agents Code has memory for, with the git repo
detected in each one (read from `.git/config`, worktrees included; only host, owner and name are
shown, never the remote URL, which may carry a token). It also suggests:

- a name per folder from its GitHub (or GitLab, Bitbucket…) repo, created with one click;
- a name of your own for a folder you worked in that contains two or more repos, such as
  `~/proyectos/miapp` with `app` and `api`;
- joining clones of the same repo in different folders, or adding a clone to the named project that
  already has that repo.

From the terminal:

```bash
npm run projects                                # list (alias: npm run tags)
node bin/tags.js add miapp ~/proyectos/miapp    # create, or add folders to an existing tag
node bin/tags.js set miapp ~/a ~/b              # replace its folders
node bin/tags.js which                          # tags of the current folder
node bin/tags.js rm miapp                       # memory stays; the folders stop sharing it
```

The **Activity** and **Cerebro** project filters also list named projects.

## Supported clients

| | Claude Code | Codex | Cursor |
|---|:---:|:---:|:---:|
| Recent project memory at session start | yes | yes | yes |
| Relevant memory injected with each prompt | yes | yes | no (1) |
| Prompts, answers and tool calls stored automatically | yes | yes | yes |
| `memory_search`, `memory_recent`, `memory_save` over MCP | yes | yes | yes |
| `agent_delegate` (hand a task to Cursor, Claude Code or Codex) | yes | yes | yes |
| Shows up in the **Agentes** panel (leader and subagents) | yes | leader only | yes |

(1) Cursor's `beforeSubmitPrompt` hook can only allow or block a prompt, not add context. In
Cursor the agent gets memory at session start and through the MCP tools.

## Installation details

### Registering in each client

```bash
node bin/install.js                    # Claude Code, plus Codex and Cursor if ~/.codex or ~/.cursor exist
node bin/install.js --client cursor    # only one client: claude | codex | cursor
node bin/install.js --dry-run          # print what would change, write nothing
```

The installer:

- adds the four hooks and the MCP server to each client's own config files;
- is idempotent: running it again changes nothing;
- touches only its own entries and keeps everything else in each file;
- saves a `.bak` copy before modifying any file;
- writes the absolute path to `node`, because desktop apps often do not see nvm's `PATH`;
- replaces entries left by an older copy of the project instead of duplicating them.

Then restart the clients. **In Codex, run `/hooks` once and trust the new hooks**: Codex does not
run new or changed hooks until you approve them.

<details>
<summary>Prefer to configure by hand? Here is exactly what the installer writes.</summary>

Replace `/path/to/agents-ram` with where you cloned the repo, and `/path/to/node` with the output
of `command -v node`.

**Claude Code**, `~/.claude/settings.json`, plus the MCP server:

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node /path/to/agents-ram/hooks/session-start.js" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node /path/to/agents-ram/hooks/user-prompt-submit.js" }] }],
    "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "node /path/to/agents-ram/hooks/post-tool-use.js" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "node /path/to/agents-ram/hooks/stop.js" }] }]
  }
}
```

```bash
claude mcp add --scope user agents-ram -- node /path/to/agents-ram/bin/mcp.js
```

**Codex**, `~/.codex/hooks.json` and `~/.codex/config.toml`:

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "/path/to/node /path/to/agents-ram/hooks/session-start.js --client codex", "timeout": 10 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "/path/to/node /path/to/agents-ram/hooks/user-prompt-submit.js --client codex", "timeout": 10 }] }],
    "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "/path/to/node /path/to/agents-ram/hooks/post-tool-use.js --client codex", "timeout": 10 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "/path/to/node /path/to/agents-ram/hooks/stop.js --client codex", "timeout": 10 }] }]
  }
}
```

```toml
[mcp_servers.agents-ram]
command = "/path/to/node"
args = ["/path/to/agents-ram/bin/mcp.js"]
```

**Cursor**, `~/.cursor/hooks.json` and `~/.cursor/mcp.json`:

```json
{
  "version": 1,
  "hooks": {
    "sessionStart":       [{ "command": "/path/to/node /path/to/agents-ram/hooks/session-start.js --client cursor" }],
    "beforeSubmitPrompt": [{ "command": "/path/to/node /path/to/agents-ram/hooks/user-prompt-submit.js --client cursor" }],
    "postToolUse":        [{ "command": "/path/to/node /path/to/agents-ram/hooks/post-tool-use.js --client cursor" }],
    "afterAgentResponse": [{ "command": "/path/to/node /path/to/agents-ram/hooks/stop.js --client cursor" }]
  }
}
```

```json
{ "mcpServers": { "agents-ram": { "command": "/path/to/node", "args": ["/path/to/agents-ram/bin/mcp.js"] } } }
```

</details>

### Local model (Ollama)

```bash
curl -fsSL https://ollama.com/install.sh | sh   # installs Ollama as a local service
ollama pull nomic-embed-text                     # about 275 MB, one-time download
ollama pull qwen2.5:7b                           # about 4.7 GB, for distilled facts
```

Nothing else to configure. Agents Code detects Ollama on `http://localhost:11434` and starts using
it. Memory stored before Ollama was available gets its vectors filled in automatically in the
background. Each model is optional on its own: without `qwen2.5:7b` there are no distilled facts,
everything else works the same.

**A PC that can't run it.** The local model is optional and easy to turn off, entirely or per
feature. Turned off, Agents Code never contacts Ollama: search is by keywords, and there are no
distilled facts or report summaries.

| Where | How |
|---|---|
| Dashboard | **⋯ → Ajustes → Modelo local (Ollama)**: one switch plus one per feature |
| Terminal | `node bin/local-ai.js` (status), `off` / `on`, or per feature: `off hechos`, `on busqueda`, `off resumen` |
| Installing | `node bin/install.js --no-local-ai` |
| Environment | `AGENTS_RAM_LOCAL_AI=0` (wins over the saved setting) |

Semantic search uses the light model (`nomic-embed-text`, about 275 MB). Distilled facts and report
summaries use the heavy one (`qwen2.5:7b`, about 4.7 GB). On a slow PC, turning off just the heavy
one (`node bin/local-ai.js off hechos`) keeps semantic search. The setting lives in
`<DB_DIR>/local-ai.json`, and hooks, MCP, dashboard and commands all read it. `doctor.js` treats a
missing Ollama as information, not as a problem.

### Verify

```bash
node bin/doctor.js
```

You should see every check in green. See [Maintenance](#maintenance) for what it checks.

## Search and memory from the terminal

```bash
node bin/search.js "jwt authentication"                  # hybrid search in the current project
node bin/search.js --recent                              # latest activity in the current project
node bin/search.js "deploy" --project /path/to/project   # another project
npm link                                                 # optional: makes `mem-search "query"` global
```

## How the library is handed out to each client

| | Claude Code | Cursor | Codex | OpenCode |
|---|---|---|---|---|
| Skills (symlink) | `~/.claude/skills` | `~/.cursor/skills` | `~/.agents/skills` | read from the Claude/Codex folders; `~/.config/opencode/skills` otherwise |
| Agents (generated) | `~/.claude/agents/*.md` | `~/.cursor/agents/*.md` | `~/.codex/agents/*.toml` | `~/.config/opencode/agents/*.md` |

Agent frontmatter: `description` (required), `tools` (Claude Code names; with no `Write`, `Edit`
or `Bash` the agent is read-only everywhere: `readonly` in Cursor, `sandbox_mode = "read-only"` in
Codex, `edit/bash: deny` in OpenCode), `readonly`, `model` (Claude Code), `codex_model`,
`codex_reasoning`, `cursor_model`, `opencode_model`, `mode` (OpenCode, default `subagent`) and
`clients: [claude, cursor, codex, opencode]` (default: all). Skills also accept `clients`.

Agents Code only touches what it owns: symlinks that point into the library and generated files
that carry the `agents-ram:managed` marker. An existing skill or agent with the same name is
reported as a conflict and left alone. Importing copies it into the library and moves the
originals to `library-backups/<date>/`. `install.js` syncs the library at the end, and
`--uninstall` removes what it handed out. The library itself is never deleted.

## Dashboard views

The dashboard opens on **Proyectos**, with **Biblioteca** next to it. **Activity** and **Cerebro**
are in the three-dots menu on the right.

- **Activity**: the full feed of memories, with project and client filters, live hybrid search,
  counters by kind and client, a 14-day activity chart and disk usage. The client filter appears
  once more than one client has stored memory.
- **Cerebro (brain)**: an interactive 3D graph in which every prompt, answer and note is a
  neuron. Each one is linked to its 3 closest neighbours by meaning and to the previous memory of
  its session. Drag to rotate, scroll to zoom, click a neuron to read it and see related ones, and
  type in the search box to light up matches. It follows the same project and client filters, and
  shows a button when new memories arrive. It needs embeddings.

## Obsidian export

```bash
npm run export-obsidian [dir]
```

Writes one note per session and one per project, with wikilinks between related sessions, to
`~/agents-ram-vault` by default. Open the folder as a vault and use Obsidian's graph view. Keep it
separate from any vault you curate by hand.

## Maintenance

| Command | What it does |
|---|---|
| `node bin/doctor.js` | Health check, read-only. Checks the hooks in each client (including the `--client` flag), the MCP registrations, database size, whether prompts and answers are stored in a sane ratio, vector coverage over the last 7 days, Ollama availability and latency, and hook errors from the last 7 days. Exits with code 1 if anything needs attention. |
| `node bin/doctor.js --clear-errors` | Empties the hook error log once you have dealt with old errors. |
| `node bin/backfill-embeddings.js [--limit N] [--quiet]` | Computes missing vectors. Runs automatically at each session start, 300 rows at a time. |
| `node bin/prune.js [--days N] [--apply]` | Deletes `tool_use` rows older than N days (30 by default). Without `--apply` it only counts them. |
| `node bin/prune.js --vectors [--apply]` | Deletes the vectors of `tool_use` rows (stored by older versions). The rows stay. Follow with `node bin/prune.js --vacuum` to give the space back to the disk. |
| `node bin/distill.js [--limit N] [--days N] [--session ID] [--dry-run]` | Distils finished sessions into facts. Runs automatically at session start, 3 sessions at a time. `--dry-run` prints the facts without storing them. |
| `node bin/scrub.js [--apply]` | Re-applies secret redaction to rows stored before it existed. Without `--apply` it only counts them. |

`tool_use` rows are about 95% of the database and lose value quickly. Nothing is ever deleted unless
you run `prune.js --apply` or set `AGENTS_RAM_PRUNE_DAYS` (minimum 7) to prune at every session
start. No `tool_use` row is embedded: keyword search finds them fine.

## Configuration

There is no config file. Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `AGENTS_RAM_DB_DIR` | `~/.local/share/agents-ram` (under `$XDG_DATA_HOME` if set) | Where the database and the error log live |
| `AGENTS_RAM_VIEWER_PORT` | `4317` | Dashboard port |
| `AGENTS_RAM_LIBRARY_DIR` | `<DB_DIR>/library` | Global skills and agents library |
| `AGENTS_RAM_PRUNE_DAYS` | unset | Opt-in: delete `tool_use` rows older than N days (min 7) at session start |
| `AGENTS_RAM_SOURCE` | from the MCP client's name | Force the `source` recorded by the MCP server |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama endpoint |
| `AGENTS_RAM_DISTILL_MODEL` | `qwen2.5:7b` | Ollama model that distils sessions into facts |
| `AGENTS_RAM_DISTILL` | unset | `0` turns off distillation at session start |
| `AGENTS_RAM_LOCAL_AI` | unset | `0` turns off the local model (Ollama) entirely; also from **⋯ → Ajustes** or `node bin/local-ai.js off` |
| `AGENTS_RAM_PRESENCE` | unset | `0` stops telling the team hub when an agent session is open |
| `AGENTS_RAM_CONSOLE_IDLE_MS` | `1800000` | Development and tests only: idle time (min 1000) before a console with no browser attached is closed |
| `AGENTS_RAM_REPORT_SUMMARY` | unset | `0` leaves out the local-model summary in team activity reports |

Tuning constants, as plain values in the code:

| Constant | Where | Default | Purpose |
|---|---|---|---|
| `SEMANTIC_DISTANCE_THRESHOLD` | `lib/db.js` | `0.3` | Max cosine distance for a semantic match to count |
| `minTerms` | `hybridSearch` in `lib/db.js` | `2` | Significant terms a keyword hit must share with the query |
| `INJECT_LIMIT` | `hooks/user-prompt-submit.js` | `3` | Memories injected per prompt |
| `RECENT_LIMIT` | `hooks/session-start.js` | `8` | Memories injected at session start |
| `LINE_MAX_CHARS` | hooks | `240`-`260` | Length of each injected line (keeps head and tail) |
| `EMBED_TIMEOUT_MS` | hooks | `600`-`1500` | How long a hook waits for an embedding before going on without it |
| `KIND_WEIGHT` | `lib/db.js` | `fact: 1.6, note: 1.6` | Extra weight in the fused ranking |
| `IDLE_MINUTES` | `lib/distill.js` | `20` | Inactivity before a session is distilled |
| `REPLACE_SIMILARITY` | `lib/distill.js` | `0.5` | Jaccard similarity at which a new fact replaces an old one |

## Privacy and security

- **Local storage only.** Everything is in `~/.local/share/agents-ram/memory.db`. Nothing is
  uploaded. The only outbound requests go to your local Ollama, and only if it is installed.
- **The dashboard** listens on `127.0.0.1` only, and answers only requests whose `Host` is
  itself. The library endpoints that write also require a JSON body and a same-origin `Origin`,
  so a web page you visit cannot change your skills or agents.
- **Console tab** (a real terminal inside a project's page; it runs commands with your own
  permissions, so it has its own layers). Linux and macOS only, never as root, and it needs
  `python3` 3.9+ (standard library only; on macOS `xcode-select --install`) plus `pgrep`. It is not
  offered on Windows. Layers, all in the dashboard process:
  - Every console request needs `Host` equal to the dashboard, the peer's user id equal to the
    dashboard's (read from `/proc/net/tcp` on Linux; `lsof` on macOS, unverified: if the user cannot
    be determined the console is disabled), `Sec-Fetch-Site` `same-origin` or `none`, and for
    commands an exact `Origin`, a JSON body and a per-run random token (`X-Console-Token`, only in
    memory, handed out by `GET /api/console/info`, never in the shell environment, URL or logs).
  - The terminal stream is a WebSocket ([`lib/console-ws.js`](../lib/console-ws.js), a minimal
    RFC 6455 server) opened with a one-time ticket (30 s) and the same Host, peer and `Origin` checks.
  - The browser never sends a path or a command: only the project name and, at most, the index of one
    of its registered folders. The shell starts in that folder (symlinks resolved) as an interactive
    login shell with fixed arguments.
  - A Content-Security-Policy (`script-src 'self'`, `frame-ancestors 'none'`, no `unsafe-eval`),
    `X-Frame-Options: DENY` and `nosniff` apply to the whole dashboard.
  - Limits: 4 consoles, 4 windows per console, 256 KiB of replay buffer per console (memory only),
    bounded messages and backpressure both ways. A console with no browser attached closes after 30
    minutes; deleting or renaming the project, or removing its folder, closes it; stopping or
    restarting the dashboard (any signal, including SIGKILL) closes every console and kills the
    shells' whole session. Programs that leave their session on purpose (`setsid`, `tmux new -d`)
    survive.
  - Accepted debt: pongs are answered without backpressure (a ticket holder can grow the socket
    buffer with a ping flood); the first `info` call may block the event loop up to 3 s while
    `python3` is probed (`spawnSync`, once); and if the helper hangs for more than 5 s, the
    fallback SIGKILL only reaches the shell's process group, so jobs in other groups of the same
    session can survive.
  - Terminal input and output are never stored, logged or sent to the hub. The log
    (`[consola]` lines in the service journal) only has open, close and rejection events, without terminal
    bytes or paths; rejections are capped at 30 per minute.
  - Browser extensions with access to `localhost` can read the token: that is outside what a web page can
    defend against.
  - The terminal emulator is xterm.js, vendored in `viewer/vendor/xterm/` (see `VENDOR.md` there).
- **`<private>` tags.** Text wrapped in `<private>...</private>` in a prompt or an answer is
  replaced with `[redacted]` before it is written.
- **Automatic secret redaction** before anything is stored: keys with known prefixes (`sk-`,
  `sk-ant-`, `ghp_`, `GOCSPX-`, `xoxb-`, `AKIA...`), JWTs, `Bearer` tokens, passwords inside URLs,
  hex strings of 32 or more characters, and `NAME=value` / `NAME: value` pairs whose name mentions
  a secret, password, token or key. This is pattern matching, not a guarantee: a secret with no
  known prefix and no telling name next to it will not be caught. Use `<private>` when in doubt.
- **Vectors** are numbers derived from the redacted text. They do not contain the original text.
- **Project isolation.** Memory never crosses between unrelated project folders.
- **No telemetry**, no analytics, no account.

## Troubleshooting

**The agent does not seem to remember anything.** Run `node bin/doctor.js` first. Then make sure
you restarted the client after installing. Memory is per project folder, so open the agent in the
same folder (or a subfolder) where the earlier work happened.

**Codex ignores the hooks.** Run `/hooks` inside Codex and trust them. Codex records trust per hook
hash, so it asks again whenever a hook command changes.

**Cursor does not show memory at session start.** Some Cursor versions have been reported to drop
`additional_context` from `sessionStart`. Prompts and answers are still stored, and the agent can
always use `memory_search` and `memory_recent`. The Cursor CLI (`cursor-agent`) has also been
reported to skip some hook events, so capture there can be partial.

**Semantic search is not working.** `doctor.js` reports whether Ollama answers and how fast. If the
model is cold, the first prompt falls back to keyword search; requests ask Ollama to keep the model
loaded for an hour afterwards. Run `node bin/backfill-embeddings.js` to fill in old rows.

**A desktop app cannot start the hooks or the MCP server.** It probably cannot find `node` on its
`PATH`. Re-run `node bin/install.js`, which writes the absolute path to `node` for Codex and Cursor.

**I moved the project folder.** Run `node bin/install.js` again from the new location. It removes
the entries pointing to the old folder and registers the new ones.

## Project layout

```
agents-ram/
├── hooks/                  one script per lifecycle event, shared by all clients
│   ├── session-start.js
│   ├── user-prompt-submit.js
│   ├── post-tool-use.js
│   ├── stop.js
│   └── agents-live.js      subagent start/stop events for the Agentes panel
├── lib/
│   ├── db.js               schema, storage, keyword/semantic/hybrid search, scoping
│   ├── hook-io.js          per-client input/output adapters, fail-safe runner, error log
│   ├── embeddings.js       Ollama client
│   ├── summarize.js        summaries, secret redaction, term extraction, dedupe
│   ├── graph.js            similarity graph for the dashboard and the Obsidian export
│   ├── install.js          config merging logic used by bin/install.js
│   ├── library.js          global skills/agents: storage, per-client translation, sync, import
│   ├── repos.js            git repo detection from .git/config (no git binary, no URLs exposed)
│   ├── projects.js         Proyectos tab: folders, detected repos, naming suggestions
│   ├── team.js             team client: hub API, projects, folders, invitations, sync
│   ├── docs.js             .ai/ agent documents: explorer, versions, path-independent sync
│   ├── sync-all.js         the Sincronizar button: team, documents and library in one go
│   ├── reports.js          per-day / per-session activity reports
│   ├── presence.js         "active now" signal to the hub
│   ├── team-stream.js      live updates from the hub
│   ├── project-instructions.js  team instructions written into CLAUDE.md / AGENTS.md
│   ├── project-items.js    your skills and agents per project
│   ├── code-tools.js       graphify and codebase-memory-mcp in every team repo
│   ├── agent-runs.js       who is working now (leader, subagents, delegations)
│   ├── delegate.js         agent_delegate: hand a task to Cursor, Claude Code or Codex
│   ├── vault.js            encrypted Información (administrator only)
│   ├── distill.js, local-ai.js, node-check.js
│   ├── console.js          Console tab: sessions, replay buffer, limits (no HTTP)
│   ├── console-http.js     Console tab: Host/Origin/token/peer-uid checks, tickets, routes, audit
│   ├── console-ws.js       Console tab: minimal WebSocket server (RFC 6455)
│   ├── console-pty.py      Console tab: pty helper (Python standard library, cleans the session)
│   └── paths.js            data location and environment variables
├── bin/
│   ├── install.js          register / unregister in Claude Code, Codex and Cursor
│   ├── mcp.js              MCP server (stdio, no dependencies)
│   ├── doctor.js           health check
│   ├── library.js          global skills and agents from the terminal
│   ├── desktop.js          Linux desktop app: systemd service, top-bar icon, app launcher
│   ├── tags.js             named projects (tags) from the terminal
│   ├── team.js             team: connect, publish, invite, join, sync, locate
│   ├── delegate.js         agent_delegate from the terminal
│   ├── search.js           terminal search
│   ├── viewer.js           dashboard server
│   └── backfill-embeddings.js, prune.js, scrub.js, export-obsidian.js
├── viewer/                 dashboard front end (plain HTML, CSS and JS; vendor/xterm = terminal emulator)
├── desktop/                top-bar icon (tray.py, StatusNotifierItem over D-Bus) and its icons
├── hub/                    team server (own package.json, Dockerfile, docker-compose + Caddy)
└── test/                   node:test suites
```

Runtime dependencies: [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) and
[`sqlite-vec`](https://github.com/asg017/sqlite-vec). Nothing else (the optional Console tab also
needs `python3` 3.9+ on the PATH, and ships xterm.js as static files).

## Development

```bash
npm test
```

The tests use a temporary database and never touch your memory. They cover redaction, search and
scoping, retention, the client adapters (including the real hooks run with Cursor and Codex
payloads), the MCP server over stdio, the installer's config merging and the skills/agents
library (with a temporary home, so your clients are never touched).

## Limitations and roadmap

- The relevance threshold (0.3) is a hand-calibrated heuristic with a narrow gap between related
  and unrelated queries. Depending on how you write prompts it may need retuning; the comment in
  `lib/db.js` explains how.
- Near-duplicate removal works on shared terms, so it cannot catch contradictions phrased with
  different words.
- Each hook pays Node and SQLite startup, about 300 ms per tool call.
- Semantic search scans the nearest vectors broadly and filters by project in JavaScript instead of
  using sqlite-vec partitions. That is simple and fast at personal scale, but not built for a
  shared multi-user setup.
- Cursor cannot receive memory per prompt, only at session start and through MCP (see
  [Supported clients](#supported-clients)).
- Retention is opt-in and has no UI.
- Team sync is manual by design: changes reach teammates when both sides press **Sincronizar**.
- The desktop app (systemd service and top-bar icon) is Linux only.
- Codex subagents do not show in the **Agentes** panel (only its leader session): Codex has no
  subagent hooks.
- Ideas: more clients (any agent with hooks or MCP can be adapted in `lib/hook-io.js`) and a
  pruning view in the dashboard.
