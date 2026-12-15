# Claude Code quota for the «Uso» button

The **Uso** button of the dashboard shows the used and remaining quota of every provider on the
PC. Codex, Cursor (Grok) and OpenCode give it on their own. **Claude Code only hands its plan
quota (the 5-hour and 7-day windows) to its status line**, so the status line has to save it to
`~/.cache/agents-ram/claude-rate-limits.json`. Without that, the Claude Code card says «Aún sin
datos». It only works with a subscription plan (Pro or Max): with an API key there is no quota.

## Instructions for the agent setting up a PC

Do this once per PC, after `node bin/install.js`. `<repo>` is the absolute path of this clone of
agents-ram.

1. Read `~/.claude/settings.json` and look at `statusLine`.
2. **No `statusLine` yet:** add this one, which shows model · folder · context · quota and saves
   the quota:

   ```json
   "statusLine": { "type": "command", "command": "node <repo>/bin/statusline.js", "refreshInterval": 30 }
   ```

3. **There is already a `statusLine`:** do not replace it. Open the script its `command` runs and,
   right after it parses the JSON that Claude Code sends on stdin (call that object `data`), add:

   ```js
   // Plan quota for the «Uso» button of Agents Code (docs/CLAUDE-STATUSLINE.md in agents-ram).
   try { require('<repo>/lib/usage').saveClaudeLimits(data) } catch {}
   ```

   If the status line is not written in Node, write the same file yourself whenever the input has
   `rate_limits`: `{"at": "<ISO time>", "model": "<model.id>", "rate_limits": <rate_limits as is>}`,
   through a temporary file and a rename so the dashboard never reads it half written.
4. Check it: open a Claude Code session, wait for the status line to refresh (30 s at most) and
   confirm that `~/.cache/agents-ram/claude-rate-limits.json` exists and has `rate_limits`. Then
   open the dashboard, press **Uso** and the Claude Code card shows its two bars.
5. Tell the person what you changed in their settings or status line. Do not touch anything else
   in `settings.json`.

If the dashboard runs as the systemd service, nothing needs restarting: it reads the file on every
request.
