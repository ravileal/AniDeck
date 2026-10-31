# AGENTS.md — anime-tracker

Copy-paste commands for agents working on this repository. Run them from the repository root.
The sandbox stack is isolated (`anime-sandbox` project, loopback ports 8481/8491/8495); prod
ports and `/opt/stacks/plex` are never touched. Every script is idempotent.

```bash
# --- install + static checks ---------------------------------------------------------
pnpm install --frozen-lockfile
pnpm -s format:check                 # prettier; markdown is ignored by .prettierignore
node scripts/gate.sh                 # lint + typecheck + test -> GATE: PASS|FAIL <step>
pnpm -s gate                         # same gate
pnpm -s test                         # every project through nx
pnpm -s exec nx test api             # one project (api | web | domain | indexers | event-hub)
pnpm -s exec nx run-many -t build --exclude=api   # libs + web (api builds in the image)
docker compose -f infra/sandbox/docker-compose.yml build api
pnpm -s exec nx graph                # project graph

# --- sandbox: boot, verify, stop -----------------------------------------------------
bash scripts/sandbox-executor.sh build   # hub-executor:local from ~/projects/media-stack
bash scripts/sandbox-executor.sh ls      # must list transmission-add
bash scripts/sandbox-up.sh               # .env + dirs + compose up + wait for hub
bash scripts/sandbox-status.sh           # services, hub health, topics; exit 1 if hub down
curl -fsS http://127.0.0.1:8495/health
curl -fsS http://127.0.0.1:8481/health
curl -fsS http://127.0.0.1:8481/config
bash scripts/sandbox-down.sh             # state preserved

# --- end-to-end + live probes --------------------------------------------------------
bash scripts/e2e-sandbox.sh              # full pipeline -> E2E: PASS
bash scripts/e2e-sandbox.sh --keep       # leave the fixture for inspection
bash scripts/e2e-sandbox.sh --reset      # wipe data/downloads/library, boot, E2E
bash scripts/probe-indexers.sh "Yagate Kimi ni Naru"   # live Nyaa + TokyoTosho
curl -fsS 'http://127.0.0.1:8481/api/v1/metadata/search?q=Yagate%20Kimi%20ni%20Naru'

# --- observe -------------------------------------------------------------------------
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 hub
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 api
docker compose -f infra/sandbox/docker-compose.yml logs --tail 50 transmission
docker logs anime-sandbox-transmission 2>&1 | grep on-torrent-done | tail -5
curl -s 'http://127.0.0.1:8495/deliveries?limite=5' | python3 -m json.tool
sqlite3 -header -column infra/sandbox/data/hub/event-hub.db \
  "select e.id, t.name, e.received_em from events e join topics t on t.id=e.topic_id order by e.id desc limit 10;"
sqlite3 -header -column infra/sandbox/data/api/anime-tracker.db \
  "select id, state, attempts, last_error from queue_items order by created_at desc limit 10;"
docker exec anime-sandbox-transmission transmission-remote 127.0.0.1:9091 -l

# --- reset / rebuild -----------------------------------------------------------------
docker run --rm -v "$PWD/infra/sandbox/data:/d" node:26-slim sh -c 'find /d -mindepth 1 -maxdepth 1 -exec rm -rf {} +'
rm -rf /mnt/hdd_storage/anime-tracker-sandbox/downloads /mnt/hdd_storage/anime-tracker-sandbox/animes
docker compose -f infra/sandbox/docker-compose.yml build api
docker compose -f infra/sandbox/docker-compose.yml up -d api
```

Rules of the road:

- One branch per task; never commit to `main` and never edit another worktree.
- `node scripts/gate.sh` must print `GATE: PASS` before a task is considered done.
- Do not add a host service, daemon, cron or sudo step. Everything is compose + scripts.
- Do not point sandbox paths or ports at prod; do not reuse the sandbox secret in prod.
- Docs are the contract for operators: if behaviour changes, update `README.md`,
  `docs/architecture.md`, `docs/runbook.md` and this file in the same branch.
