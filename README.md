<p align="center">
  <img src="viewer/logo.svg" width="72" height="72" alt="Agents Code logo">
</p>

<h1 align="center">Agents Code</h1>

<p align="center">
  <b>A shared memory and workspace for teams that code with AI agents.</b><br>
  Claude Code, Cursor and Codex remember the project, share the team's skills, agents and documents, and show who is working on what.
</p>

<p align="center">
  <img alt="License" src="https://img.shields.io/badge/license-ISC-blue.svg">
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg">
  <img alt="Local first" src="https://img.shields.io/badge/data-local%20first-success.svg">
  <img alt="Clients" src="https://img.shields.io/badge/clients-Claude%20Code%20%7C%20Codex%20%7C%20Cursor-8a63d2.svg">
  <img alt="Self-hosted hub" src="https://img.shields.io/badge/team%20hub-self--hosted-lightgrey.svg">
</p>

---

When several people code with AI agents, each agent starts from zero: it does not know what a
teammate decided yesterday, which conventions the team follows, or the spec someone else's agent
just wrote. **Agents Code** gives the whole team one memory and one set of tools:

- every agent remembers the project's decisions and pending work, on every PC;
- the team's **skills and agents** reach every client of every member;
- the **documents the agents write** (specs, plans, reviews, QA) are shared and versioned;
- a **history** shows what each person did with agents, day by day;
- a live panel shows **who is working now**, with which model and on what.

Each PC keeps its own memory locally. A small server you host (the **hub**) shares only what each
project allows, and only when someone presses **Sincronizar**. Conversations never leave the PC.

## Contents

- [What's new](#whats-new)
- [How it works, in one minute](#how-it-works-in-one-minute)
- [Getting started](#getting-started)
- [Team features](#team-features)
  - [Teams, roles and who sees what](#teams-roles-and-who-sees-what)
  - [Projects](#projects)
  - [Agent documents (`.ai/`)](#agent-documents-ai)
  - [Shared skills and agents](#shared-skills-and-agents)
  - [Instructions and tools for the agents](#instructions-and-tools-for-the-agents)
  - [Sync](#sync)
  - [Project summary and history](#project-summary-and-history)
  - [Active sessions and the Agents panel](#active-sessions-and-the-agents-panel)
  - [Agent bridge (`agent_delegate`)](#agent-bridge-agent_delegate)
  - [Your user on several PCs](#your-user-on-several-pcs)
  - [Backup, recovery and private information](#backup-recovery-and-private-information)
- [What travels and what stays](#what-travels-and-what-stays)
- [Dashboard and desktop app](#dashboard-and-desktop-app)
- [Technical details](#technical-details)
- [Uninstall](#uninstall)
- [License](#license)

## What's new

| Feature | What it gives you |
|---|---|
| **Teams (groups)** | Everyone is in **General**; the administrator creates teams (*Backend*, *QA*…) and decides which projects each one sees. |
| **Project summary and history** | A **Resumen** tab per project: what changed and what each person did with agents, by day, with commits. |
| **Documents that follow the project, not the path** | `.ai/` documents sync between PCs, and anyone can move their project folder at any time without losing or deleting anything on the team. |
| **Git branch on facts, notes and documents** | Work from a sibling branch does not leak into yours. |
| **Agents panel** | A live flow diagram of the leader agent, its subagents and delegations, with model, task and timers. |
| **Agent bridge** | Claude Code hands a task to Cursor's Grok (or the other way round) and gets the answer back. |
| **Several PCs, username and password** | The same user on several PCs, each with its own revocable key; log out without losing local data. |
| **Instructions for the agents** | In team projects, agents are told to use the team's orchestrator and subagents, search the memory and document in `.ai/`. |
| **Code graph and index** | Every team repo gets its graphify graph and codebase-memory-mcp index after sync. |
| **Project management** | Rename, leave a project, set folders aside, delete from the team by typing its name. |

## How it works, in one minute

```mermaid
flowchart LR
    subgraph PC["Each PC"]
        direction TB
        AG["Claude Code · Cursor · Codex"]
        AC["Agents Code<br/>hooks + MCP server<br/>local memory (SQLite)"]
        UI["Dashboard<br/>localhost:4317"]
        AG <--> AC
        AC --- UI
    end
    HUB[("Hub (your server)<br/>teams · projects · library<br/>facts and notes · .ai/ documents<br/>folders · reports · history")]
    AC <-->|Sincronizar| HUB
```

1. **On each PC**, Agents Code plugs into the agents through their own hooks and an MCP server.
   It records what was asked, answered and done in a local SQLite database, distils it into
   short facts and to-dos, and gives the relevant parts back to the agent at the right moment:
   when a session starts and with each prompt. Agents can also search and save notes on demand.
2. **The hub** is the team's source of truth: users and teams, projects (a name plus their GitHub
   repos, never local paths), the skills and agents library, and whatever each project shares.
3. **Sync is manual.** The **Sincronizar** button uploads your library edits, facts, notes,
   documents and activity report, and brings everyone else's.

Search is hybrid (keywords plus local embeddings with Ollama, optional), secrets are redacted
before anything is stored, and if Agents Code fails, the agent session goes on untouched. The
full internals are in [docs/TECHNICAL.md](docs/TECHNICAL.md).

## Getting started

### Once, for the whole team (administrator)

1. **Deploy the hub** on a server with a domain and HTTPS: see [hub/README.md](hub/README.md)
   (`docker compose up -d`). Copy the administrator key and recovery code it prints once.
2. **Install Agents Code on your PC** (next section) and, in **Equipos → Soy el administrador**,
   connect with that key. Your library becomes the team library.
3. In **Proyectos**, give your project a name and **share it with the team**: its GitHub repos
   become the team project.
4. Choose **what the project shares** and **who sees it**, then **invite people** as editor or
   reader with a link.

### On every PC

```bash
git clone https://github.com/jairsemblantes01/agents-ram.git
cd agents-ram
npm install
node bin/install.js --join "<invitation link>" --name "Ana"   # without --join: personal use only
node bin/doctor.js                                            # checks that everything is wired up
```

Restart your agents (in Codex, run `/hooks` once to trust the new hooks), open the dashboard at
<http://localhost:4317> and press **Sincronizar**.

| Requirement | Why |
|---|---|
| **Node.js 22+** | Runtime (`nvm install 22 && nvm alias default 22`) |
| **Claude Code, Cursor, Codex or OpenCode** | The agents Agents Code works with |
| **An invitation link** (first time only) | Joins the PC to the team with its own key. Later PCs can use [username and password](#your-user-on-several-pcs) |
| **The project repos, anywhere** | Already cloned? Do nothing: Agents Code finds them by their GitHub remote, in any folder and under any name, and only asks to clone what is missing |
| **GitHub CLI signed in** (team standard) | `gh auth login`, so agents can work with PRs and issues |
| Optional: **Ollama** | Semantic search, distilled facts and report summaries ([details](docs/TECHNICAL.md#local-model-ollama)). Easy to turn off on PCs that can't run it |
| Optional: **graphify**, **codebase-memory-mcp** | Code graph and index of each team repo, prepared after every sync |
| Optional: **Cursor CLI** (`cursor-agent`) | Lets [`agent_delegate`](#agent-bridge-agent_delegate) hand tasks to Grok |
| Optional: **Codex CLI** (`codex`) | Lets [`agent_delegate`](#agent-bridge-agent_delegate) hand tasks to Codex (GPT): `npm install -g @openai/codex`, then `codex login` |
| Optional: **desktop app** | `npm run desktop`: dashboard always on and a top-bar icon (Linux) |
| Optional: **Claude Code status line** | Lets the **Uso** button show the Claude Code plan quota. Ask your agent to follow [docs/CLAUDE-STATUSLINE.md](docs/CLAUDE-STATUSLINE.md) |

## Team features

### Teams, roles and who sees what

- **Roles.** **Administrador** (everything), **editor** (edits the team library and contributes
  facts, notes and documents) and **lector** (receives only). The administrator changes roles
  from **Equipos → Usuarios** or a project's member list.
- **Teams (groups).** The **Equipos** tab opens on the team's groups. Everyone invited is in
  **General**. The administrator creates teams (for example *Backend* or *QA*), adds and removes
  people, renames and deletes them, and can invite people straight into one. Each team shows its
  people, who is working right now and which projects it sees. Members see it read-only, limited
  to their projects.
- **Who sees a project.** The whole General team, specific teams or individual people. Each
  project page lists its members and why each one sees it, with a button to add someone.
- **Who gets a library item.** The whole team by default, or only some teams or people
  (**Llega a**). When someone loses access, the item leaves their clients on the next sync.
- Deleting a team, or a project from the team, asks you to type its name.

### Projects

A team project is a name plus the GitHub repos that form it, **never local paths**. Each person
keeps the repos wherever they like.

- **Finding the repos.** On joining, Agents Code searches the PC for the team's repos by their
  remote. The folder that contains them becomes the project folder on that PC, and only the
  missing repos need cloning (the exact `git clone` command is shown). If a project lives
  elsewhere: **Cambiar carpeta**, or `node bin/team.js locate "<project>" <folder>`; a single repo
  with **Cambiar ruta** (`locate-repo`).
- **What each project shares** is chosen with checkboxes on its page (**Proyectos → project → En
  el equipo**): facts, notes, agent documents, files (shared folders), conversation memories (off
  by default) and activity reports (per day, per session or off). The hub enforces it for
  everyone. Commands and tool calls are never shared.
- **Projects grow.** A repo the administrator clones into a shared project is added on the next
  sync as *required* (or optional), and everyone else is told to clone it. The administrator can
  also share **folders** that are not repos (documents, designs): they reach everyone's project
  folder, and a file someone changed locally is never overwritten.
- **Managing a project.** From its header: **rename** it (in a team project, only the
  administrator), **leave** it (this PC stops receiving it, nothing is deleted, and it can join
  again from *Proyectos que dejaste*), **set aside** a folder on this PC, or, as administrator,
  **delete it from the team**.
- **Git branches.** Facts, notes and documents record the git branch where they were written.
  At session start, facts from sibling branches are set aside, so work on `feature/a` does not
  leak into `feature/b`.

### Agent documents (`.ai/`)

The agents write their work documents (specs, plans, reviews, QA, decisions, notes) in the
`.ai/` folder of the **project folder**, the one that holds the repos and is not under git, never
inside a repo: `biometric/.ai/`, not `biometric/api/.ai/`. Inside it, by type (`specs/`,
`plans/`…), and what belongs to a single repo goes in a subfolder named after it
(`specs/api/`). Only a project that is a single repo with no folder around it keeps `.ai/` at
its root. The team instructions and the team's agents tell them so. Each named project in **Proyectos** has a
**Documentos de los agentes** explorer to read them formatted, edit them and create new ones, and
**Sincronizar** shares them with the team.

- **Same document on every PC, whatever the path.** A document is identified by its place in the
  project (`.ai/specs/SPEC-1.md`, `.ai/plans/api/PLAN-1.md`), not by its absolute path. Anyone can
  **move their project folder whenever they like**: the next sync brings the documents into the
  new folder, and nothing is deleted on the team.
- **Only real deletions travel.** A document is deleted on the team only if it was deleted in
  the same file where it was synced.
- **No silent overwrites.** Concurrent edits become a **conflict** you resolve by keeping the
  team's version or uploading yours. A different copy found in a new folder is shown as *Copia de
  otra carpeta* and never uploaded on its own. The hub keeps every version.
- Each file shows its status (synced, edited, new, coming from the team, conflict…) and its branch.
  Readers receive documents but do not upload.

### Shared skills and agents

- **Team library.** Skills (with their scripts and references) and subagents written once and
  handed to **Claude Code, Cursor, Codex and OpenCode**, each in its own format, in every project
  of every member. They are managed in the **Biblioteca** tab: a Markdown editor with formatted,
  split and code views, upload from files or folders, and version history. Edits carry a version,
  so two people changing the same item get a conflict instead of overwriting each other.
  The administrator's items are read-only for others; copying one to your own library gives your
  copy priority on your PC.
- **Your skills and agents per project.** A project's **Skills y agentes** tab holds skills and
  agents that apply only to that project. They are installed inside its repos for Claude Code
  (`.claude/skills`, `.claude/agents`, kept out of git) and follow you to your other PCs.
- Agents Code only touches what it installed: an existing skill or agent with the same name is
  reported as a conflict and left alone. Details per client:
  [docs/TECHNICAL.md](docs/TECHNICAL.md#how-the-library-is-handed-out-to-each-client).

### Instructions and tools for the agents

- **Team instructions.** In team projects, the agents are told how to work there: use the
  `orquestador-desarrollo` skill and its subagents for non-trivial changes, search the shared
  memory before asking, save decisions with `memory_save`, keep work documents in `.ai/` and
  follow `herramientas-del-equipo`. The text goes into the project's existing `CLAUDE.md` and
  `AGENTS.md` as a delimited section (new files are never created) and is injected at session
  start. Turn it off with `node bin/team.js instructions off`.
- **Code graph and index in every repo.** After each sync, in the background, every team repo on
  the PC gets its **graphify** graph (rebuilt on each commit) and its **codebase-memory-mcp**
  index, if those tools are installed. Git shows nothing new. Missing tools are never installed
  for you; the sync summary and `doctor.js` print the commands.
- **Memory tools.** Every agent has `memory_search`, `memory_recent` and `memory_save` over MCP
  (with a `branch` filter), plus [`agent_delegate`](#agent-bridge-agent_delegate).

### Sync

The **Sincronizar** button (top right of the dashboard, the top-bar icon, or
`node bin/team.js sync-all`) does everything in one go:

1. **Team:** uploads your library edits, facts and notes, activity report and per-project skills;
   downloads the library, projects, teammates' facts and notes, shared folders and role changes.
2. **Agent documents** of every team project that shares them.
3. **Library into your clients:** installs or updates the skills and agents in Claude Code,
   Cursor, Codex and OpenCode.

Each project page also has its own **Sincronizar** for that project only. Nothing syncs on its
own: changes reach a teammate when both of you have synced. The administrator gets desktop
notifications and a **Novedades** list when someone joins, edits the library or adds notes.

### Project summary and history

Every team project opens on a **Resumen** tab with its history, grouped by day and filterable by
person and period:

- **What changed in the project:** documents created or edited, facts and notes, repos and
  folders added, changes to what it shares.
- **What each person did with agents:** the day's summary, their commits in the project's repos
  and the facts of their sessions.

It is built from **activity reports** that each member's PC sends on sync, per day or per session:
sessions, agents used, requests, files the agents changed, the person's commits, commands counted
by kind only (`npm ×3`, never arguments), facts, and a short summary written by the local model
when Ollama is available. The text of prompts and answers never leaves the PC.

**Who sees what:** the administrator sees everyone, with the list of changed files; members see
everyone except the administrator, without file lists; people without access to the project see
nothing. Each member can read exactly what is reported about them in *Lo que se reporta de ti*.

### Active sessions and the Agents panel

- **Active now.** While someone has an agent session open in a team project, their PC tells the
  hub at most once a minute (agent name and project only). The **Equipos** tab and each project's
  member list show who is **active now**, with which agent and where. `AGENTS_RAM_PRESENCE=0`
  turns it off on a PC.
- **Agents panel.** The **Agentes** button in the header opens a live flow diagram per project:
  the leader session on the left and arrows to each subagent and delegation, coloured by model
  (Opus, Sonnet, Haiku, Grok…), labelled with the job (analyses, designs, writes code, reviews,
  tests), with the current action and two timers: on the current action and in total.
  Delegations join the leader that asked for them, even when they run in a repo inside the
  project. It covers Claude Code and Cursor (leader and subagents) and Codex (leader).

### Agent bridge (`agent_delegate`)

The leader agent can hand work to an agent of another client and keep deciding and verifying
itself, for example Claude Code (Opus) asking Cursor's Grok to run QA.

- `to: "cursor"` runs `cursor-agent` (or `agent`). If its `--version` says `grok` (Grok Build, the default since `cursor-agent update`), the bridge speaks Grok's headless protocol and the default model is `grok-4.7-high`; with the old Cursor CLI it stays `cursor-grok-4.6-high`. `AGENTS_RAM_CURSOR_FLAVOR=grok|cursor` forces one protocol. `AGENTS_RAM_CURSOR_MODEL` overrides that default when no `model` is passed; a `model` you pass is sent as is. `to: "claude"` uses `sonnet`.
- `to: "codex"` runs `codex exec --json` (`--sandbox read-only` to read, `workspace-write` to write). Without a `model` Codex uses the one in `~/.codex/config.toml` and the panel shows it as `codex`; `AGENTS_RAM_CODEX_MODEL` sets a default. `session_id` continues the thread with `codex exec resume`.
- A delegation is stopped after 60 minutes by default. Change it per call with `timeout_min` (MCP) or `--timeout <minutes>` (`bin/delegate.js`), or for every call with `AGENTS_RAM_DELEGATE_TIMEOUT_MIN` (1 to 1440). Files the agent already wrote stay on disk when it is stopped.
- `mode: "read"` (default) changes nothing; `mode: "write"` may edit project files, never commit,
  push or deploy. In read mode Grok gets no MCP tools (`--deny '*__*'`): a headless Grok that asks
  for one cancels the whole run.
- The delegation card joins the leader that asked for it even when `project` is a folder no leader
  works in (e.g. a scratchpad in `/tmp`): it falls back to the MCP server's folder.
- `role` makes the delegate follow a subagent's instructions (`software-developer`,
  `code-reviewer`, `software-qa`…); `session_id` continues the same conversation.
- A delegate cannot delegate again, and every exchange is saved as a note in the project memory.

From the terminal: `node bin/delegate.js --to cursor|claude|codex [--write] [--role software-qa] "task"`.

### Your user on several PCs

- **Another PC.** **Equipos → Usar tu usuario en otro PC** creates a one-use link; that PC gets its
  own revocable key and receives your projects (finding your clones there), the library, the facts
  and notes and your per-project skills and agents.
- **Username and password.** Created in **Mi cuenta**. From then on any PC can sign in without a
  link (**Equipos → Ya tengo usuario**, or `node bin/install.js --hub <address> --user <name>`).
  The hub stores only a scrypt hash, and five wrong attempts lock the user for 15 minutes.
- **Log out.** The user menu in the header shows who is signed in and logs out: the PC's key is
  revoked and that user's local data is set aside, so another person starts clean and the same
  person gets it back on signing in again.
- The administrator can create a sign-in link for anyone (for a lost PC) and revoke any PC.

### Backup, recovery and private information

- **Backups.** The hub keeps a daily copy (last 14), and the administrator can download a full
  JSON backup.
- **Recovery.** If the administrator's PC dies, `node bin/team.js restore <hub> <recovery-code>` on
  a new PC brings back the role, library and projects.
- **Información** (administrator only): server access, business decisions, contacts and
  procedures, encrypted on the PC (AES-256-GCM) with a passphrase only the administrator knows.
  The hub stores ciphertext only.

## What travels and what stays

| Goes to the hub (if the project shares it) | Never leaves the PC |
|---|---|
| Distilled facts and saved notes, with author and branch | Prompts and answers (unless the project shares conversation memories) |
| `.ai/` documents, with version and branch | Commands and tool calls |
| Shared folders | Local paths of your folders and repos |
| Activity reports: counts, changed files, commits, short summary | The text of your conversations |
| Library edits (editors) and your per-project skills and agents | The **Información** content in clear text |

Keys live in `team.json` (mode 600) and never reach the browser. The hub stores only hashes of
keys, invitation codes and the recovery code. Common secrets are redacted before anything is
stored, and `<private>...</private>` blocks are never stored.

## Dashboard and desktop app

`npm run viewer` serves the dashboard on <http://localhost:4317> (bound to `127.0.0.1`):
**Proyectos**, **Biblioteca**, **Equipos**, **Información** (administrator) and **Mi cuenta**, plus
**Actividad** (the memory feed) and **Cerebro** (a 3D graph of memories) in the ⋯ menu, and the
**Agentes** panel. The **Uso** button opens the used and remaining quota of each provider installed
on the PC (Claude Code, Codex, Cursor and OpenCode); Claude Code's needs its status line to save it
([docs/CLAUDE-STATUSLINE.md](docs/CLAUDE-STATUSLINE.md)).

Every project with a name has a **Consola** tab: a real terminal (your own shell, as a login shell)
opened in the project's folder, so you can run `claude`, `cursor-agent` or `npm` without leaving the
dashboard. It keeps running while you switch tabs or reload, closes after 30 minutes with no window
attached, and dies when the dashboard stops or restarts (including the agents running inside it).
It needs `python3` 3.9+ and works on Linux and macOS only; nothing typed or shown is stored. How it
is protected is in [docs/TECHNICAL.md](docs/TECHNICAL.md#privacy-and-security).

On Linux, `npm run desktop` turns it into a desktop app: the dashboard runs as a systemd user
service that starts on login, a top-bar icon offers open, sync, health check and start with the
computer, and **Agents Code** appears in the applications menu.

## Technical details

Everything about the internals and maintenance is in **[docs/TECHNICAL.md](docs/TECHNICAL.md)**:
hooks per client, data model, hybrid search and relevance, distilled facts, project scope, manual
installation, the local model, maintenance commands, environment variables, privacy, troubleshooting,
project layout and tests. The hub's deployment is in [hub/README.md](hub/README.md).

Quick reference:

```bash
node bin/doctor.js          # health check
node bin/team.js status     # team connection and projects
node bin/team.js sync-all   # same as the Sincronizar button
npm test                    # test suite (temporary data, never touches your memory)
```

## Uninstall

1. `node bin/desktop.js --uninstall` removes the desktop app, if installed.
2. `node bin/install.js --uninstall` removes the hooks and the MCP server from every client.
3. Delete `~/.local/share/agents-ram/` to erase all local memory.

## License

[ISC](LICENSE)
