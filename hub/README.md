# Agents Code Hub

The team server for Agents Code, and the source of truth for the team: users and roles
(administrator, editor, reader), the team library (skills with their files, agents) with version
history, projects (a name plus required or optional GitHub repos, with no paths, and shared
folders of files) and who can see each one, the facts
and notes of each project with their author, and an event log for the administrator. Everything
lives in one SQLite file that only this process writes, with a daily copy in `<data>/backups`
(last 14 kept). Keys, invitation codes and the recovery code are stored only as SHA-256 hashes.

## Deploy with Docker and automatic HTTPS (recommended)

You need a server with Docker, ports 80 and 443 open, and a domain (for example
`agents.yourdomain.com`) whose DNS points to the server.

```bash
# on the server
git clone https://github.com/jairsemblantes01/agents-ram.git
cd agents-ram/hub
cp .env.example .env          # set HUB_DOMAIN and HUB_NAME
docker compose up -d
docker compose logs hub       # shows the administrator key and recovery code ONCE: copy both
```

Caddy gets and renews the Let's Encrypt certificate on its own. Data lives in the `hub-data`
volume; back it up with `docker compose cp hub:/data ./backup`.

### If the server already runs nginx on ports 80/443

Run only the hub, bound to `127.0.0.1:8787`, and let nginx proxy to it
(example config with certbot in `nginx-agents-ram.conf`; keep `client_max_body_size` at 30m or more):

```bash
docker compose -f docker-compose.yml -f docker-compose.solo-hub.yml up -d hub
```

## Without Docker

Node 20 or later, behind any reverse proxy that terminates HTTPS (nginx, Caddy, Traefik):

```bash
cd agents-ram/hub && npm install --omit=dev
HUB_PUBLIC_URL=https://agents.yourdomain.com HUB_DATA_DIR=/var/lib/agents-ram-hub PORT=8787 node server.js
```

A systemd unit is enough to keep it running. Members refuse plain `http://` hubs, except
`localhost`.

## Connect, share and invite

On the administrator's PC, in the dashboard (**Biblioteca → 👥 Equipo**) or:

```bash
node bin/team.js connect https://agents.yourdomain.com arh_admin_…
node bin/team.js share miapp                          # a local named project → team project (its repos)
node bin/team.js share-folder 1 ~/proyectos/miapp/docs   # a shared folder in project 1
node bin/team.js invite --role editor --projects 1 --note "Ana"
```

The invitation page shows the folder structure and `git clone` commands for the projects the
person can see, and how to install and join in one step
(`node bin/install.js --join "<link>" --name "Ana"`).

Keep the recovery code outside your PC. If the PC dies, on a new one:
`node bin/team.js restore https://agents.yourdomain.com arh_rec_…`. You get a new code; the old one
and the old key stop working.

## Operations

| Task | Command |
|---|---|
| New administrator key and recovery code (the old ones stop working) | `docker compose exec hub node server.js --reset-admin` |
| Daily copies of the database | `docker compose exec hub ls /data/backups` |
| Full JSON export | Dashboard → 👥 Equipo → Respaldo, or `node bin/team.js backup` |
| Health | `curl https://agents.yourdomain.com/health` |
| Logs | `docker compose logs -f hub` |

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `HUB_PUBLIC_URL` | from the request | Base URL used in invitation links |
| `HUB_NAME` | `Agents Code` | Team name shown to members (also editable from the dashboard) |
| `HUB_DATA_DIR` | `./data` | Where `hub.db` lives |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listening address |

Shared folders: 20 MB per file and 500 MB per folder.

## Security notes

- Invitations are single-use by default and expire (7 days by default, 90 at most). They can be
  revoked, and so can members.
- Joining is rate-limited per IP.
- Readers cannot upload anything. Editors can change the team library and add facts and notes to
  the projects they can see. Only the administrator manages users, projects, access and
  invitations.
- The administrator's relevant information (vault) arrives already encrypted from their PC; the
  hub cannot read it, titles included, and only the administrator key can reach it.
- Library changes carry a version, so a concurrent edit becomes a conflict instead of
  overwriting someone else's work.
- Skills and agents are instructions your teammates' agents will follow. Publish only what you
  would run yourself.
