<p align="center">
  <img src="viewer/logo.svg" width="72" height="72" alt="Agents Code logo">
</p>

<h1 align="center">Agents Code</h1>

<p align="center">
  <b>One persistent memory shared by Claude Code, Codex and Cursor: on your PC, and with your team.</b><br>
  Local first: SQLite, local embeddings, hooks and an MCP server. Team sync goes through a server you own, and only when you ask.
</p>

<p align="center">
  <img alt="License" src="https://img.shields.io/badge/license-ISC-blue.svg">
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg">
  <img alt="Local first" src="https://img.shields.io/badge/data-100%25%20local-success.svg">
  <img alt="Clients" src="https://img.shields.io/badge/clients-Claude%20Code%20%7C%20Codex%20%7C%20Cursor-8a63d2.svg">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-lightgrey.svg">
</p>

---

Coding agents forget everything when a session ends. The next morning you explain the same
architecture, the same conventions and the same bug you already fixed, and if you switch from
Claude Code to Cursor or Codex, you start from zero again.

**Agents Code** gives all of them one shared, long-term memory that lives on your machine. It
listens to each session through the agents' own hook systems, stores a compact record of what was
asked, answered and done in a local SQLite database, and feeds the relevant parts back at the
right moment. A decision made in Cursor at 10:00 is there when you open Claude Code at 15:00.

It also works as a **team**. A small server you deploy yourself (the *hub*) shares the right parts
between PCs: the skills and agents library, each project's distilled facts and notes, the
documents the agents write in `.ai/`, shared folders, and a daily history of who did what with
agents. Conversations stay on each PC. Everyone keeps their repos wherever they like, and syncs
with one button.

Everything is plain Node.js with two runtime dependencies.

## Contents

- [What's new](#whats-new)
- [Highlights](#highlights)
- [Supported clients](#supported-clients)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Working as a team: what you need](#working-as-a-team-what-you-need)
- [Using it](#using-it)
- [Maintenance](#maintenance)
- [Configuration](#configuration)
- [Privacy and security](#privacy-and-security)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)
- [Development](#development)
- [Uninstall](#uninstall)
- [Limitations and roadmap](#limitations-and-roadmap)
- [License](#license)

## What's new

The latest version turns Agents Code from a personal memory into a team tool. In short:

| Feature | What it gives you | Where |
|---|---|---|
| **Teams (groups)** | Everyone is in **General**; the administrator creates specific teams (*Backend*, *QA*…) and decides which projects each team sees. Members see the same view read-only. | Tab **Equipos** → [Teams](#teams-groups-and-who-sees-what) |
| **Project summary and history** | A **Resumen** tab in every team project: what changed (documents, facts, repos, folders) and what each person did with agents, day by day, with commits. | Project → **Resumen** → [History](#project-summary-and-history) |
| **Agent documents that follow the project, not the path** | Specs, plans, reviews and QA in `.ai/` sync between PCs. Each person can move their project folder whenever they like: nothing is lost or deleted on the team. | Project → **Documentos de los agentes** → [Agent documents](#agent-documents) |
| **Git branch on facts, notes and documents** | Each fact, note and `.ai/` document records its branch, so work from a sibling branch does not leak into yours. `memory_search` and `memory_recent` filter by `branch`. | [Git branches](#git-branches) |
| **Agents panel** | A live flow diagram of which models are working in each project: the leader, its subagents and delegations, with what each one is doing and for how long. | Button **Agentes** in the header → [Agents panel](#agents-panel) |
| **Agent bridge (`agent_delegate`)** | Claude Code can hand a task to Cursor (Grok by default) or the other way round, read-only or with write access, and get the answer back. | MCP tool → [Agent bridge](#agent-bridge-agent_delegate) |
| **Several PCs, username and password** | The same user on several PCs, each with its own revocable key; sign in with username and password; log out without deleting local data. | Tab **Mi cuenta**, user menu |
| **Team instructions for the agents** | In team projects, the agents are told to use the team's orchestrator and subagents, search the shared memory and document in `.ai/`. | [Team instructions](#team-instructions-for-the-agents) |
| **Code graph and index in every repo** | After each sync, every team repo gets its graphify graph and codebase-memory-mcp index, if those tools are installed. | [graphify and codebase-memory-mcp](#graphify-and-codebase-memory-mcp-in-every-team-repo) |
| **Projects you can manage** | Rename, leave a team project, set aside folders, and delete a project from the team by typing its name. | Project header |

## Highlights

- **One knowledge base for every agent.** Claude Code, Codex and Cursor read and write the same
  database. Every record keeps track of which client stored it.
- **Automatic.** Hooks capture prompts, answers and tool calls, and inject relevant memory without
  you doing anything. The agents can also search and save notes on demand through MCP.
- **100% local.** One SQLite file on your disk. The only network calls go to your own Ollama on
  `localhost`, and only if you install it.
- **Hybrid search.** Keyword search (SQLite FTS5) and semantic search (local embeddings with
  `nomic-embed-text` via [Ollama](https://ollama.com)), fused with Reciprocal Rank Fusion. "login"
  finds a note about "JWT authentication" even with no words in common.
- **Distilled facts.** When a session ends, a small local model (Ollama, `qwen2.5:7b`) turns it
  into a few durable facts and open to-dos. Facts outrank raw prompts and answers in search, are
  shown first at session start, and replace older facts that say almost the same thing.
- **Precision over recall.** A calibrated distance threshold, a minimum shared-term rule and
  near-duplicate removal keep unrelated memory out of your prompts.
- **Private by default.** Common secrets are redacted before anything touches disk, and
  `<private>...</private>` blocks are never stored.
- **Fails safe.** If anything breaks inside Agents Code, the error is logged and your session
  continues untouched. Without Ollama, it quietly falls back to keyword search.
- **Global skills and agents.** Write a skill or a subagent once and Agents Code hands it to
  Claude Code, Cursor, Codex and OpenCode, each in its own format, for every project. You edit
  them from the dashboard.
- **Team sync, on demand.** A hub you host shares the library, facts and notes, agent documents,
  folders and activity history. Each project chooses what it shares; conversations never leave
  the PC. See [Working as a team](#working-as-a-team-what-you-need).
- **Watch your agents work.** The **Agentes** panel draws, live, which model is doing what in each
  project, and `agent_delegate` lets Claude Code and Cursor hand work to each other.
- **See your memory.** A local dashboard with filters, search, activity charts and a 3D graph of
  how your memories connect, plus an Obsidian export.

## Supported clients

| | Claude Code | Codex | Cursor |
|---|:---:|:---:|:---:|
| Recent project memory at session start | yes | yes | yes |
| Relevant memory injected with each prompt | yes | yes | no (1) |
| Prompts, answers and tool calls stored automatically | yes | yes | yes |
| `memory_search`, `memory_recent`, `memory_save` over MCP | yes | yes | yes |
| `agent_delegate` (hand a task to Cursor or Claude Code) | yes | yes | yes |
| Shows up in the **Agentes** panel (leader and subagents) | yes | leader only | yes |

(1) Cursor's `beforeSubmitPrompt` hook can only allow or block a prompt, not add context. In
Cursor the agent gets memory at session start and through the MCP tools.

## Quick start

```bash
git clone https://github.com/jairsemblantes01/agents-ram.git
cd agents-ram
npm install
node bin/install.js        # registers hooks + MCP in every client it finds
node bin/doctor.js         # checks that everything is wired up
```

Restart your agents. In Codex, run `/hooks` once to trust the new hooks. That's it: keyword
search works right away. For semantic search, also install Ollama
([details below](#3-optional-enable-semantic-search-and-distilled-facts)).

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
   [`lib/hook-io.js`](lib/hook-io.js) how to translate that client's input and output formats.
2. **MCP server (on demand).** [`bin/mcp.js`](bin/mcp.js) is a dependency-free MCP server over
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

## Installation

### Requirements

- Node.js 22 or newer (`better-sqlite3` 13 requires it). With an older `node` first in `PATH`,
  `npm install` stops with an engine error and the hooks report the version instead of crashing.
  With nvm: `nvm install 22 && nvm alias default 22`, then open a new terminal
- At least one of [Claude Code](https://claude.com/claude-code), [Codex](https://developers.openai.com/codex)
  or [Cursor](https://cursor.com)
- Optional: [Ollama](https://ollama.com) with `nomic-embed-text`, for semantic search. Easy to turn off on
  PCs that can't run it (see step 3)

### 1. Get the code

```bash
git clone https://github.com/jairsemblantes01/agents-ram.git   # or, with SSH:
# git clone git@github.com:jairsemblantes01/agents-ram.git
cd agents-ram
npm install
```

### 2. Register it in your agents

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

### 3. Optional: enable semantic search and distilled facts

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

### 4. Verify

```bash
node bin/doctor.js
```

You should see every check in green. See [Maintenance](#maintenance) for what it checks.

## Working as a team: what you need

Agents Code works alone with no server. To share with a team you need one hub and, on each PC,
the same installation plus an invitation. Sync is **manual**: nothing leaves a PC until someone
presses **Sincronizar** (or runs `node bin/team.js sync-all`).

```mermaid
flowchart LR
    subgraph PC1["Administrator's PC"]
        A1[Agents Code<br/>memory.db]
    end
    subgraph PC2["Member's PC"]
        A2[Agents Code<br/>memory.db]
    end
    subgraph PC3["Member's other PC"]
        A3[Agents Code<br/>memory.db]
    end
    HUB[("Hub (your server)<br/>users, teams, projects,<br/>library, facts and notes,<br/>.ai/ documents, folders,<br/>reports, history")]
    A1 <-->|Sincronizar| HUB
    A2 <-->|Sincronizar| HUB
    A3 <-->|Sincronizar| HUB
```

**Once, for the whole team (administrator)**

1. Deploy the hub on a server with a domain and HTTPS: [hub/README.md](hub/README.md)
   (`docker compose up -d`). Copy the administrator key and the recovery code it prints once.
2. On your PC, in **Equipos → Soy el administrador**, connect with that key.
3. In **Proyectos**, give your project a name, then share it with the team. Its GitHub repos
   become the team project. Paths are never shared.
4. Choose what the project shares (facts, notes, files, agent documents, conversation memories,
   activity reports) and who sees it (General, specific teams or people).
5. Invite people as **editor** or **lector** with a link.

**On every PC (each member)**

| Requirement | Why | How |
|---|---|---|
| Node.js 22+ | Runtime (`better-sqlite3`) | `nvm install 22 && nvm alias default 22` |
| This repo, installed | Hooks, MCP server and dashboard | `git clone …`, `npm install`, `node bin/install.js` |
| An invitation link (first time) | Joins the PC to the team with its own key | `node bin/install.js --join "<link>" --name "Ana"`, or open the link |
| The project repos, anywhere | Agents Code finds them by their GitHub remote, in any folder and under any name. It only asks to clone what is missing | Already cloned? Do nothing. Elsewhere: **Cambiar carpeta** or `node bin/team.js locate "<project>" <folder>` |
| GitHub CLI signed in (team standard) | The agents work with PRs and issues through `gh` | `gh auth login` |
| Optional: Ollama | Semantic search, distilled facts and report summaries | See [step 3](#3-optional-enable-semantic-search-and-distilled-facts) |
| Optional: graphify, codebase-memory-mcp | Code graph and index of each team repo, prepared after every sync | The sync summary and `doctor.js` print the install commands |
| Optional: Cursor CLI (`cursor-agent`) | Lets `agent_delegate` hand tasks to Grok | `curl https://cursor.com/install -fsS \| bash` |
| Optional: desktop app | Dashboard always on, top-bar icon | `npm run desktop` |

Then press **Sincronizar** in the dashboard (top right). The first sync brings the library, the
projects you can see, their facts, notes, folders and agent documents, and the team instructions
for your agents. Do it again whenever you want to send your work and receive everyone else's.

**What travels and what stays**

| Goes to the hub (if the project shares it) | Never leaves the PC |
|---|---|
| Distilled facts and saved notes, with author and branch | Prompts and answers (unless the project shares conversation memories) |
| `.ai/` documents of the project and its repos, with version and branch | Commands and tool calls |
| Shared folders (non-repo files) | Local paths of your folders and repos |
| Daily or per-session activity report: counts, changed files, commits, a short summary | The text of your conversations |
| Your skills and agents per project, and library edits (editors) | The encrypted **Información** content in clear text |

## Using it

### In your agent

Most of the time you do nothing: memory is captured and recalled automatically. The agent also
has three MCP tools it can call on its own, or when you ask ("check your memory for how we
deployed this", "remember that we use pnpm here"):

| Tool | What it does | Arguments |
|---|---|---|
| `memory_search` | Hybrid search over past sessions from any client | `query`, optional `project`, `all_projects`, `limit` |
| `memory_recent` | The latest prompts, answers and notes of the project | optional `project`, `limit` |
| `memory_save` | Stores a note for future sessions, with secret redaction | `text`, optional `project` |
| `agent_delegate` | Hands a task to another agent and returns its answer ([details](#agent-bridge-agent_delegate)) | `to` (`cursor`/`claude`), `task`, optional `mode`, `role`, `model`, `session_id`, `project` |

`memory_search` and `memory_recent` also take `branch` (a branch name, or `actual` for the
current one) to keep only facts and notes saved on that git branch.

Notes saved with `memory_save` appear at the start of future sessions, alongside prompts and answers.

### Agent bridge (`agent_delegate`)

The leader agent can give work to an agent of another client and keep deciding and verifying
itself. For example, Claude Code (Opus) asks Cursor's Grok to run QA, or Cursor asks Claude Code
(Sonnet) for a review.

- `to: "cursor"` uses `cursor-grok-4.6-high` by default; `to: "claude"` uses `sonnet`
  (`AGENTS_RAM_CURSOR_MODEL`, `AGENTS_RAM_CLAUDE_MODEL`, or `model` per call).
- `mode: "read"` (default) changes nothing. `mode: "write"` may edit files in the project folder,
  never commit, push or deploy.
- `role` makes the delegate follow a subagent's instructions (`software-developer`,
  `code-reviewer`, `software-qa`…). `session_id` continues the same conversation.
- A delegate cannot delegate again. Every exchange is saved as a note in the project's memory,
  and it appears in the **Agentes** panel joined to the leader that asked for it.

From the terminal: `node bin/delegate.js --to cursor [--write] [--role software-qa] "task"`
(`--check` lists which CLIs are installed).

### From the terminal

```bash
node bin/search.js "jwt authentication"                  # hybrid search in the current project
node bin/search.js --recent                              # latest activity in the current project
node bin/search.js "deploy" --project /path/to/project   # another project
npm link                                                 # optional: makes `mem-search "query"` global
```

### Dashboard

```bash
npm run viewer        # http://localhost:4317, bound to 127.0.0.1 only
```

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

#### Agents panel

The **Agentes** button in the header (or `/?agentes`) opens a live flow diagram per project: the
leader session on the left, arrows to each subagent and delegation, coloured by model (Opus,
Sonnet, Haiku, Grok…), labelled with the job (analyses, designs, writes code, reviews, tests),
and animated while they work. Each card shows the role, model, client, task, current action and
two timers: how long on the current action and in total. Subagents of a subagent hang below it,
and delegations made with `agent_delegate` join the leader that asked for them, even when they run
in a repo inside the project. It is fed by the hooks of Claude Code (leader, subagents),
Cursor (leader, subagents) and Codex (leader), and by `agent_delegate`. Nothing leaves the PC.

Icons come from [Lucide](https://lucide.dev) (ISC license), bundled in `viewer/icons.svg` so the
dashboard works offline.

### Desktop app (Linux)

```bash
npm run desktop                 # install or update, and start it
node bin/desktop.js --status
node bin/desktop.js --uninstall # memory and library are left untouched
```

Turns Agents Code into a desktop app that is always there:

- **The dashboard runs as a systemd user service** (`agents-ram-viewer.service`): it starts when
  you log in and restarts if it crashes.
- **An icon in the top bar** (`desktop/tray.py`) with: open Agents Code, dashboard status,
  start/restart/stop, sync skills and agents, run the health check (as a notification with the
  full report one click away), open the library folder, start with the computer (on/off) and
  quit. Clicking the icon opens the app. It dims when the dashboard is stopped.
- **"Agents Code" in the applications menu**, which opens the dashboard in its own window
  (Chromium app mode when Chrome, Chromium, Edge, Brave or Vivaldi is installed; the default
  browser otherwise), with *Sync* and *Health check* as quick actions.

The icon speaks StatusNotifierItem and dbusmenu over D-Bus directly with Python's `gi`, which ships
with Ubuntu, so there is nothing to install. It works with GNOME's AppIndicator extension (on by
default in Ubuntu), KDE, Cinnamon, XFCE and other panels with tray support. The service and the
launchers keep the absolute path of `node` and any `AGENTS_RAM_*` variables set when you install,
so run `npm run desktop` again after moving the project or changing Node versions.

### Global skills and agents

A library of skills and subagents that every client sees in every project: a commit convention,
a review orchestrator that hands work to subagents, and so on. It lives in
`~/.local/share/agents-ram/library` (`AGENTS_RAM_LIBRARY_DIR` changes it, for example to keep it in
a git repository):

```
library/
├── skills/<name>/SKILL.md     plus any scripts or references the skill uses
└── agents/<name>.md           frontmatter + instructions
```

Manage it from the dashboard's **Biblioteca** tab (create, edit, choose clients, delete, sync and
import what each client already has), or from the terminal. The editor has three views: **Formato**
(the Markdown rendered, with the frontmatter as a card; click any block, such as a paragraph,
list, table or code block, to edit its Markdown right there, then Ctrl+Enter or click outside to
apply and Esc to cancel), **Dividida** (code and live preview side by side) and **Código** (the raw
file). The renderer is built in, needs no network and escapes all HTML from the file, so a
downloaded skill cannot run anything in the dashboard. You can also **upload from your
computer**: pick `.md` files or a folder, or drag them anywhere onto the tab. Every `SKILL.md` is a
skill and brings the rest of its folder (scripts, references); any other `.md` is an agent. A review
panel lets you change the kind and the name, fill in a missing `description` and decide whether to
replace an existing one (a lone `SKILL.md` keeps the skill's other files; a whole folder replaces
the skill). Non-Markdown files outside a skill folder are skipped.

```bash
npm run library                         # status: up to date, pending, conflicts
node bin/library.js sync [--dry-run]    # hand everything out to the clients
node bin/library.js found               # skills/agents the clients have outside the library
node bin/library.js import skills <name> <path>
node bin/library.js unsync              # remove everything the library put in the clients
```

How each kind is handed out:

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

### Team

A team server (`hub/`, see [hub/README.md](hub/README.md)) is the home of the team's shared
knowledge. Each PC syncs with it by hand. For the setup checklist, see
[Working as a team](#working-as-a-team-what-you-need).

| Lives on the hub | Detail |
|---|---|
| Teams | **General** (everyone) plus the specific teams the administrator creates, with their members and the projects each one sees |
| Users | Three roles: **administrador** (everything), **editor** (edits the team library, contributes facts and notes) and **lector** (receives only) |
| Library | Team skills (with their files) and agents, with version history |
| Projects | A name plus the GitHub repos that form it, with no paths, and who can see each one |
| Facts and notes | Distilled facts and saved notes of each project, with their author and git branch. Prompts, answers and tool calls never leave the PC |
| Agent documents | The `.ai/` Markdown of each project (specs, plans, reviews, QA, decisions), with version, history and branch |
| Activity reports | Per member, project and day or session: counts, changed files, commits, command kinds, facts and a short summary. They feed each project's **Resumen** (history) |
| Events | What changed and who did it, shown to the administrator |

#### Administrator and invited people

**Administrator.** Deploy the hub; it prints an administrator key and a recovery code once. In
**Equipos → Soy el administrador**, connect with the key: your library moves to the
team copy (with a backup) and is uploaded. Share a local named project (**Proyectos**) and its
repos become a team project. Choose who sees it, and invite people as editors or readers with a
link.

**Invited people.** Many already have the repos cloned, in any folder and under any name. On
joining (`node bin/install.js --join "<link>" --name "Ana"`), Agents Code first searches the PC for
the team's repos by their GitHub remote. The folder that contains them becomes the project's folder
on that PC, and it only asks to clone what is missing, inside that folder. If a project lives
somewhere it did not look: `node bin/team.js locate "<project>" ~/path/to/project` (its repos are
found inside, whatever their folder names), or **Equipos → Tus proyectos y carpetas → Cambiar
carpeta**. `node bin/team.js discover` (or **Buscar en este PC**) searches again. The invitation
page asks first ("do you already have these projects?"), including a note for AI agents to ask
before cloning, and lists `git clone` commands only for what is missing. The administrator's folder
is the one of their local project. Facts and notes of teammates land in the right repo, labelled
with their author.

#### Teams (groups) and who sees what

The **Equipos** tab opens on the team's groups. Everyone invited belongs to **General**. The
administrator creates specific teams (for example *Backend* or *QA*), adds and removes people,
renames and deletes teams, and invites people straight into one. For each team the tab shows its
people, who is **working right now** (with which agent and in which project), and which projects
the team sees. Members get the same view read-only, limited to the projects they can see: no
keys, PCs or other private data.

Each project decides who sees it: the whole General team, specific teams or individual people.
Each project has its own page (**Equipos → Ver y gestionar**, or **Proyectos → project → En el
equipo**) showing everything it shares (repos with their local status, shared folders and their
files, and the facts and notes with author, date and branch), who sees it and why, a button to
add someone new to that project, and **Sincronizar** for that project only. Members get the same
page without the access section. Each item of the team library reaches the whole team by
default; the administrator can limit it to some teams or people from the library editor (**Llega
a**). When someone loses access, the item disappears from their clients on their next sync.
Deleting a team or removing a project from the team asks you to type its name first.

#### What each project shares

What each project shares is chosen with checkboxes on its page (**Proyectos → project →
En el equipo**): facts, notes, conversation memories (prompts and answers, off by default),
files (shared folders) and agent documents. The hub enforces it for everyone: an unchecked kind
is neither uploaded nor delivered, and what was already shared stays on the hub in case it is
checked again. Commands and tool calls are never shared. The same section lists, row by row, what
is shared and what stays on the PC (repos, folders, and memories with uploaded and pending
counts), and the project's members with the reason each one sees it.

#### Agent documents

Under each named project in **Proyectos** there is a file explorer with the Markdown the agents
write in `.ai/` (the project's and each repo's: specs, plans, reviews, QA, decisions). Click to
read it formatted or edit it, create new ones, and **Sincronizar** to upload your changes and
download the team's. Readers receive them but do not upload.

- **Same key on every PC, whatever the path.** A document is identified by its place inside the
  project (`.ai/specs/SPEC-1.md`, `api/.ai/plans/PLAN-1.md`, where `api` is the repo's folder in
  the team project), never by its absolute path. Each person can keep the project anywhere and
  **change its folder whenever they like**: the next sync brings the documents into the new
  folder, and nothing is deleted on the team because it is missing from a new location.
- **Only real deletions travel.** A document is deleted on the team only if you deleted it in the
  same file where it was synced (from the dashboard or by hand).
- **Copies from another folder are not pushed.** If the new folder already has a different copy
  of a document (another clone, an old version), it shows as *Copia de otra carpeta*, is never
  uploaded on its own, and becomes a conflict on sync so you choose.
- **Versions and conflicts.** Concurrent edits become a conflict you resolve by keeping the
  team's version or uploading yours. The hub keeps every version.
- **Branch.** Each document records the git branch where it was written (by an agent or in the
  dashboard), and the explorer shows it.

Each file's status in the explorer: synced, edited here, new, in the team (arrives on sync),
repo not cloned on this PC, deleted here, copy from another folder, or conflict.

#### Activity reports

Each invited person's PC builds a report of what they did with agents in
each team project, **per day** or **per session** (the administrator picks it per project, next
to the share checkboxes, or turns it off). A report counts sessions, agents used and requests made,
lists the files the agents changed (relative to the project), the person's git commits in the
project's repos (by their `user.email`), commands counted by kind only (`npm ×3`, never arguments)
and the facts of those sessions, plus a 2-4 bullet summary written by the local model when Ollama
is available (`AGENTS_RAM_REPORT_SUMMARY=0` turns it off). The text of prompts and answers never
leaves the PC. Reports are sent on sync; a day is rebuilt whole if more work lands on it. The
administrator reads them in the project's page (**Proyectos → project → En el equipo →
Reportes de actividad**, filtered by member and period) and across projects in **Equipos**.
Each member sees exactly what is reported about them in the same section of their project page.

#### Project summary and history

Every team project opens on a **Resumen** tab: the history of the project, grouped by day and
filterable by person and period.

- **What changed in the project:** agent documents created or edited, facts and notes added,
  repos and folders added, and changes to what the project shares.
- **What each person did with agents:** the day's summary, their commits in the project's repos
  and the facts of their sessions.
- **Who sees what:** the administrator sees everyone's work, with the list of changed files.
  Members see everyone's work except the administrator's, without file lists. Nobody sees the
  text of conversations, and people without access to the project see nothing. In
  *Lo que se reporta de ti*, each member is told that teammates see their daily summary and
  commits.

#### Git branches

Facts, notes and `.ai/` documents record the git branch where they were written and the branch it
came from. At session start, facts from sibling branches of the same repo are set aside, so work
on `feature/a` does not leak into `feature/b`. `memory_search` and `memory_recent` show the branch
and accept `branch` (`actual` = the current one). The hub stores branches, and the dashboard shows
them in Activity, documents and team notes.

#### Roles and presence

 The administrator changes anyone between **editor** and **lector** from the
project's member list (**Proyectos → project → En el equipo**) or from **Equipos → Usuarios**; the
person picks it up on their next sync. Both lists show who is **active now**, meaning a session
of an agent is open, with which agent and in which team project. While someone works, their hooks
tell the hub at most once a minute, from a separate process so the session is not slowed down. Only
the agent's name and the team projects matching the working folder travel; work outside team
projects is reported without a project name. The list refreshes every 30 seconds;
`AGENTS_RAM_PRESENCE=0` turns the signal off on a PC.

#### Your user on several PCs

In **Equipos → Usar tu usuario en otro PC**, create a one-use link (30
minutes) and open it on the other PC (`node bin/install.js --login "<link>"` or `node bin/team.js
login "<link>"`). That PC gets its own revocable key and receives your projects, finding your clones
there, plus the team library, the facts and notes (including your own, marked as coming from
another PC) and your project skills and agents. Each PC sends its own activity report. The
administrator can create such a link for anyone from **Usuarios → Enlace para entrar** (valid 24
hours), for example after a lost PC. Your other PCs are listed there and can lose access at any time.

#### Username and password

After entering for the first time (with the invitation or a login
link), each person can create a username and password in **la pestaña Mi cuenta** (or `node bin/team.js
password --user <name>`). From then on any other PC can enter without a link: **Equipos → Ya tengo
usuario**, `node bin/team.js login-user <team address> <name>`, or `node bin/install.js --hub
<address> --user <name>`. The password is asked without echo and never passed as an argument. The
hub stores only a scrypt hash. Five wrong attempts lock the user for 15 minutes. Changing it needs the
current one. The administrator can remove someone's password without ever seeing it, and that
person creates a new one after entering with a link. Login links last 15 minutes, 30 minutes, 1
hour, 4 hours, 1 day or 7 days, chosen when creating them.

#### Team instructions for the agents

In team projects, the agents are told how to work there:
use the `orquestador-desarrollo` skill and its subagents for non-trivial changes, search the shared
memory before asking, save decisions with `memory_save`, keep work documents in `.ai/`, and follow
`herramientas-del-equipo`. Only skills and agents that exist in the library are mentioned. This is
written as a delimited section into the `CLAUDE.md` and `AGENTS.md` files that already exist in the
project folder or its repos; new files are never created, and the rest of the file is untouched. It
is refreshed on every sync and removed when the PC leaves the team. The same text is injected when
a session starts in a team project, so repos without those files get it too. Turn it off with
`node bin/team.js instructions off` or `AGENTS_RAM_PROJECT_INSTRUCTIONS=0`.

#### graphify and codebase-memory-mcp in every team repo

After each full sync, in the background,
every repo of the team's projects on that PC is prepared:
- If **codebase-memory-mcp** is installed, the repo is indexed when it is not indexed yet.
- If **graphify** is installed, the code graph is created when missing (`graphify update`, no AI)
  and its git hook is installed, so the graph rebuilds on every commit. `graphify-out/` goes to
  `.git/info/exclude` and the merge rule graphify adds to `.gitattributes` is removed, so git shows
  nothing new.

The full graph, which adds docs and concepts, still needs `/graphify` in an agent session because
it uses the model. Missing tools are never installed automatically: the sync summary, **Equipos →
Proyectos** and `doctor.js` show the install commands. Run it now with `node bin/team.js code-tools`
or the **Preparar grafo e índice** button. Turn it off with `node bin/team.js code-tools off` or
`AGENTS_RAM_CODE_TOOLS=0`.

#### Your skills and agents per project

Each project page has a **Skills y agentes** tab for
skills and agents that apply only to that project. They live on your PC, sync to your other PCs
with **Sincronizar**, and are installed inside the project's repos for Claude Code
(`.claude/skills/<name>`, `.claude/agents/<name>.md`), listed in `.git/info/exclude` so git does not
show them. They are stored on the team hub; the administrator sees them in the project's
**Miembros** tab.

#### Project and repo paths

Each project's folder on this PC can be changed (**Cambiar carpeta**,
`node bin/team.js locate`), and so can each repo's (**Cambiar ruta**, `node bin/team.js locate-repo
"<project>" <repo> <folder>`). A manual path is kept even if its remote differs, with a warning.

#### Managing projects

From the project header: **rename** it (in a team project only the administrator, and the name
changes on the hub too), **leave** a team project (this PC stops receiving it without deleting
memory or folders; it is listed under *Proyectos que dejaste* to join again), **set aside** a
folder (it stays out on this PC and sync does not add it back; it can be restored), and, for the
administrator, **delete it from the team** after typing its name.

The user menu in the header shows who is signed in, opens the account settings and **logs out**:
the PC's key is revoked on the hub and that user's local data is set aside, so another person
starts clean and the same person gets it back when they sign in again.

#### Projects grow

When the administrator clones another repo into the folder of a shared project,
the next sync adds it to the team project as *required* (it can be switched to optional), and
everyone else's sync tells them to clone it, with the exact command. The administrator can also
share **folders** that are not repos (documents, designs…) in a project: they are uploaded on sync
and everyone who sees the project downloads them into their project folder. A file someone changed
locally is never overwritten; they are told instead.

#### Sync

**Sincronizar** (the button at the top right of the dashboard syncs everything at once: team, agent documents of every team project and the library into your clients; also **Equipos → Sincronizar ahora**, `node bin/team.js sync` or `sync-all`, or the top-bar menu) uploads your
library changes and your projects' facts and notes, and downloads everyone else's. Library edits
carry a version: if someone changed the same item first, it becomes a conflict you resolve by
keeping theirs or uploading yours. The administrator gets a desktop notification (top-bar icon,
every 5 minutes) and a list of unread **Novedades** when someone joins, edits the library or adds
notes.

#### Backup and recovery

Everything lives in the hub's database, which keeps a daily copy (last
14). The administrator can also download a full JSON backup to the PC. If the administrator's PC
dies: `node bin/team.js restore <hub> <recovery-code>` on a new PC (or **Recuperar el
administrador** in the dashboard) brings back the role, the library and the projects, and issues
a new recovery code. The old PC's key stops working.

#### Relevant information (administrator only)

The **Información** tab, visible only on the
administrator's PC, holds what must survive a lost PC: server access, business decisions,
contacts, deployment procedures, with attachments. Each entry is encrypted on the PC
(AES-256-GCM, key derived with scrypt from a passphrase only the administrator knows) before it
is backed up to the hub, which stores ciphertext only, titles included. Editors and readers have
no access. On a new PC: `restore` with the recovery code, then unlock with the passphrase. If the
passphrase is lost, nobody can recover the content, not even from the server.

Keys live in `team.json` (mode 600) and never reach the browser. The hub stores only hashes of
keys, invitation codes and the recovery code. Terminal: `node bin/team.js status | sync | guide |
resolve | connect | restore | share | share-folder | unshare-folder | required | invite | users |
projects | invites | events | role | revoke-user | backup | join | leave`.

### Obsidian export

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
│   ├── delegate.js         agent_delegate: hand a task to Cursor or Claude Code
│   ├── vault.js            encrypted Información (administrator only)
│   ├── distill.js, local-ai.js, node-check.js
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
├── viewer/                 dashboard front end (plain HTML, CSS and JS)
├── desktop/                top-bar icon (tray.py, StatusNotifierItem over D-Bus) and its icons
├── hub/                    team server (own package.json, Dockerfile, docker-compose + Caddy)
└── test/                   node:test suites
```

Runtime dependencies: [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) and
[`sqlite-vec`](https://github.com/asg017/sqlite-vec). Nothing else.

## Development

```bash
npm test
```

The tests use a temporary database and never touch your memory. They cover redaction, search and
scoping, retention, the client adapters (including the real hooks run with Cursor and Codex
payloads), the MCP server over stdio, the installer's config merging and the skills/agents
library (with a temporary home, so your clients are never touched).

## Uninstall

1. `node bin/desktop.js --uninstall` removes the desktop app, if you installed it.
1. `node bin/install.js --uninstall` removes the hooks and the MCP server from every client and
   leaves everything else in their configs untouched.
2. Delete `~/.local/share/agents-ram/` to erase all stored memory.
3. Optional: `sudo systemctl disable --now ollama` if you do not use Ollama for anything else.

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

## License

[ISC](LICENSE)
