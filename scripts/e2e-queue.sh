#!/usr/bin/env bash
# ============================================================================
# E2E descartável da fila de download: a tag "Fila de download", os verbos
# "Furar fila"/"Remover da fila" e o comportamento real do cliente BitTorrent.
#
# Por que é opt-in: este teste sobe containers Docker de verdade (Transmission
# 4.1.3, um semeador e um tracker local), compila a api e abre um Chromium.
# O gate normal (`node scripts/gate.sh`) não tem daemon docker, tracker nem os
# ~360 MiB de fixture, então ele roda apenas quando pedido:
#
#   QUEUE_E2E=1 bash scripts/e2e-queue.sh
#
# (Rode com `bash`, nunca com zsh sem aspas: o script usa arrays e expansões do
# bash.) Ele imprime `QUEUE_E2E: PASS` na última linha, ou
# `QUEUE_E2E: FAIL <passo> (<motivo>)` no primeiro erro. Tudo que ele cria
# (containers, rede docker, worktree, diretório temporário) é removido no trap,
# inclusive quando falha; defina QUEUE_E2E_KEEP=1 para guardar /tmp/anime-queue-e2e
# e inspecionar os logs de uma falha.
#
# O que ele monta (tudo sob /tmp/anime-queue-e2e):
#
#   client    Transmission real com download-queue-enabled e
#             download-queue-size=1: um download por vez, o resto na fila.
#   seed      outro Transmission segurando os três torrents completos.
#   sandbox   tracker HTTP mínimo (os peers se acham) + o SSE
#             `download.progress`, amostrado do RPC do cliente real.
#   api       a api compilada DESTE worktree (branch queue-e2e), em porta própria.
#   web       o Vite desta branch (e, no passo "bite", o da base 99194a1^).
#
# Portas (todas verificadas livres antes de começar e conferidas livres no fim):
#   19099 api · 19100 hub · 18580 web da branch · 18581 web da base
#   18582 tracker · 18595 RPC do cliente · 18696 RPC do semeador
# Cada uma pode ser trocada por QUEUE_E2E_API_PORT, QUEUE_E2E_HUB_PORT,
# QUEUE_E2E_WEB_PORT, QUEUE_E2E_BITE_PORT, QUEUE_E2E_TRACKER_PORT,
# QUEUE_E2E_TX_PORT e QUEUE_E2E_SEED_PORT.
#
# As provas, em ordem, são de ESTADO (RPC do Transmission, JSON da api, DOM do
# Chromium), nunca de grep no log:
#
#   1. o cliente deixa UM torrent baixando (status 4, posição 0) e dois na fila
#      (status 3, posições 1 e 2);
#   2. GET /api/v1/queue carrega queuePriority/jumpedAt e o SSE relaya status 3
#      para as linhas em espera — o fato que a tag usa;
#   3. no Chromium, as linhas em espera mostram "Fila de download", "Furar fila"
#      e "Remover da fila"; a linha que baixa mostra os controles normais
#      ("Opções de download" e "Cancelar o download") e nenhum dos verbos;
#   4. o MESMO spec contra 99194a1^ falha na tag: a asserção morde;
#   5. clicar em "Furar fila" (na UI) coloca o torrent em queuePosition 0 no
#      cliente; a linha volta aos controles normais;
#   6. repetir o POST /jump é idempotente (mesmo jumpedAt, cliente não mexe);
#   7. liberar a vaga faz o torrent furado começar (status 4) e o outro ficar
#      em espera (status 3);
#   8. clicar em "Remover da fila" tira só aquele item do cliente: o torrent
#      removido some do RPC, o que está baixando continua status 4 com o mesmo
#      progresso, e a linha da api fica `cancelled`.
#
# Nada aqui toca /opt/stacks, /mnt/hdd ou a biblioteca do usuário: todo caminho
# nasce sob o diretório da execução e é conferido para estar sob /tmp.
# ============================================================================
set -euo pipefail

if [ "${QUEUE_E2E:-}" != "1" ]; then
	cat <<'EOF'
queue E2E é opt-in: sobe containers Docker reais (Transmission 4.1.3), um
tracker local, compila a api e abre um Chromium — alguns minutos.

  QUEUE_E2E=1 bash scripts/e2e-queue.sh

Docs: docs/queue-e2e.md
EOF
	exit 0
fi

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO_ROOT"

RUN_DIR=${QUEUE_E2E_DIR:-/tmp/anime-queue-e2e}
PROJECT=anime-queue-e2e
API_PORT=${QUEUE_E2E_API_PORT:-19099}
HUB_PORT=${QUEUE_E2E_HUB_PORT:-19100}
WEB_PORT=${QUEUE_E2E_WEB_PORT:-18580}
BITE_PORT=${QUEUE_E2E_BITE_PORT:-18581}
TRACKER_PORT=${QUEUE_E2E_TRACKER_PORT:-18582}
TX_PORT=${QUEUE_E2E_TX_PORT:-18595}
SEED_PORT=${QUEUE_E2E_SEED_PORT:-18696}
PORTS=("$API_PORT" "$HUB_PORT" "$WEB_PORT" "$BITE_PORT" "$TRACKER_PORT" "$TX_PORT" "$SEED_PORT")
CLIENT=queue-e2e-client
SEEDER=queue-e2e-seed
SANDBOX=queue-e2e-sandbox
FIXTURE_BYTES=125829120 # 120 MiB: longo o bastante para a vaga seguir ocupada
BASE_COMMIT=${QUEUE_E2E_BASE_COMMIT:-99194a1^}

case "$RUN_DIR" in
/tmp/*) ;;
*) printf 'QUEUE_E2E: FAIL args (QUEUE_E2E_DIR must stay under /tmp, got %s)\n' "$RUN_DIR" >&2; exit 1 ;;
esac

COMPOSE=(docker compose -p "$PROJECT" -f "$RUN_DIR/compose.yml")
TX_URL="http://127.0.0.1:$TX_PORT/transmission/rpc"
SEED_URL="http://127.0.0.1:$SEED_PORT/transmission/rpc"
API_URL="http://127.0.0.1:$API_PORT"
HUB_URL="http://127.0.0.1:$HUB_PORT"
TRACKER_PEERS_URL="http://127.0.0.1:$TRACKER_PORT/announce?__peers__"
API_DB="$RUN_DIR/data/anime-tracker.db"
RPC="$REPO_ROOT/tests/queue-e2e/transmission_rpc.py"
SPEC_ENV=(QUEUE_E2E_SERIES_ID=1 QUEUE_E2E_WAITING=2,3 QUEUE_E2E_DOWNLOADING=1)

ok() { printf 'ok: %s\n' "$*"; }
fail() {
	local step=$1
	shift
	printf 'QUEUE_E2E: FAIL %s (%s)\n' "$step" "$*" >&2
	exit 1
}

# --- housekeeping -------------------------------------------------------------

API_PID=
WEB_PID=
BITE_PID=

port_busy() { ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1$"; }

require_port_free() {
	port_busy "$1" && fail ports "127.0.0.1:$1 is already listening (choose another QUEUE_E2E_*_PORT)"
	return 0
}

kill_pid() {
	local pid=${1:-}
	[ -n "$pid" ] || return 0
	kill "$pid" >/dev/null 2>&1 || true
	wait "$pid" >/dev/null 2>&1 || true
}

# Removes everything the run created and waits for the ports to be released.
# Returns non-zero only when a port is still listening after the grace period.
teardown() {
	"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
	docker rm -f "$CLIENT" "$SEEDER" "$SANDBOX" >/dev/null 2>&1 || true
	docker network rm "${PROJECT}_default" >/dev/null 2>&1 || true
	kill_pid "${WEB_PID:-}"
	kill_pid "${BITE_PID:-}"
	kill_pid "${API_PID:-}"
	git -C "$REPO_ROOT" worktree remove --force "$RUN_DIR/legacy" >/dev/null 2>&1 || true
	git -C "$REPO_ROOT" worktree prune >/dev/null 2>&1 || true

	local attempt busy="" port
	for attempt in $(seq 1 20); do
		busy=""
		for port in "${PORTS[@]}"; do
			port_busy "$port" && busy="$busy $port"
		done
		[ -z "$busy" ] && break
		sleep 1
	done

	local rc=0
	if [ -n "$busy" ]; then
		printf 'busy after teardown:%s\n' "$busy" >&2
		rc=1
	fi

	if [ "${QUEUE_E2E_KEEP:-0}" = "1" ] && [ -d "$RUN_DIR" ]; then
		printf 'run directory kept for inspection: %s\n' "$RUN_DIR"
	else
		rm -rf "$RUN_DIR"
	fi

	if [ "$rc" -eq 0 ]; then
		printf 'ok: teardown (containers and network down; worktree pruned; ports free: %s)\n' \
			"${PORTS[*]}"
	fi
	return "$rc"
}

cleanup() {
	local code=$?
	trap - EXIT
	set +e
	teardown
	local teardown_code=$?
	if [ "$code" -ne 0 ]; then
		exit "$code"
	fi
	if [ "$teardown_code" -ne 0 ]; then
		printf 'QUEUE_E2E: FAIL cleanup (a port stayed busy after teardown)\n' >&2
		exit 1
	fi
	printf 'QUEUE_E2E: PASS\n'
	exit 0
}
trap cleanup EXIT

# O checkout pode ser um worktree sem `node_modules`: empresta a árvore instalada
# do checkout principal. O código compilado e servido continua sendo o deste
# checkout (o da branch), que é o que o E2E prova. Isto vem antes do preflight
# porque é ele quem deixa `playwright` existir num worktree recém-criado.
MAIN_ROOT=$(cd "$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
if [ ! -e "$REPO_ROOT/node_modules" ] && [ -d "$MAIN_ROOT/node_modules" ]; then
	ln -s "$MAIN_ROOT/node_modules" "$REPO_ROOT/node_modules"
fi
for relative in apps/api apps/web packages/domain packages/indexers packages/event-hub; do
	if [ ! -e "$REPO_ROOT/$relative/node_modules" ] && [ -d "$MAIN_ROOT/$relative/node_modules" ]; then
		ln -s "$MAIN_ROOT/$relative/node_modules" "$REPO_ROOT/$relative/node_modules"
	fi
done

# --- preflight ----------------------------------------------------------------

for tool in docker python3 node curl sqlite3 ss; do
	command -v "$tool" >/dev/null || fail bootstrap "$tool is not installed"
done
docker info >/dev/null 2>&1 || fail bootstrap "docker is not available to this user"
[ -f "$REPO_ROOT/tests/queue-e2e/sandbox.py" ] || fail bootstrap "tests/queue-e2e/sandbox.py is missing"
[ -f "$REPO_ROOT/tests/queue-e2e/transmission_rpc.py" ] || fail bootstrap "tests/queue-e2e/transmission_rpc.py is missing"
[ -x "$REPO_ROOT/node_modules/.bin/playwright" ] || fail bootstrap "playwright is not installed (pnpm install)"
for port in "${PORTS[@]}"; do require_port_free "$port"; done

# A ref da mordida é resolvida aqui, antes de subir qualquer container: uma ref
# inválida (ou um commit que já tem a feature) falha em segundos, sem deixar stack,
# volume nem worktree para trás. O passo da mordida usa o SHA resolvido.
BASE_SHA=$(git -C "$REPO_ROOT" rev-parse --verify --quiet "${BASE_COMMIT}^{commit}") ||
	fail bite "QUEUE_E2E_BASE_COMMIT '$BASE_COMMIT' is not a commit in this repository"
if git -C "$REPO_ROOT" grep -qE 'Fila de download([^s]|$)' "$BASE_SHA" -- apps/web; then
	fail bite "$BASE_SHA already carries \"Fila de download\": pass a commit before the feature"
fi

# --- sandbox files ------------------------------------------------------------

printf '[e2e] resetting %s\n' "$RUN_DIR"
"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
docker rm -f "$CLIENT" "$SEEDER" "$SANDBOX" >/dev/null 2>&1 || true
git -C "$REPO_ROOT" worktree remove --force "$RUN_DIR/legacy" >/dev/null 2>&1 || true
git -C "$REPO_ROOT" worktree prune >/dev/null 2>&1 || true
rm -rf "$RUN_DIR"
mkdir -p "$RUN_DIR"/{seed-data,client-downloads,client-config,seed-config,data,library}

# A fila do cliente é o fixture inteiro: uma vaga de download, um teto de taxa
# para a vaga seguir ocupada durante a execução, e sem uTP/DHT/PEX/LPD — os peers
# só se acham pelo nosso tracker, então um run verde não pode ser acidente de
# descoberta na LAN.
cat >"$RUN_DIR/client-config/settings.json" <<'JSON'
{
  "rpc-authentication-required": false,
  "rpc-whitelist-enabled": false,
  "rpc-host-whitelist-enabled": false,
  "download-queue-enabled": true,
  "download-queue-size": 1,
  "seed-queue-enabled": false,
  "seed-queue-size": 10,
  "speed-limit-down-enabled": true,
  "speed-limit-down": 200,
  "speed-limit-up-enabled": false,
  "incomplete-dir-enabled": false,
  "download-dir": "/downloads",
  "peer-port": 51413,
  "port-forwarding-enabled": false,
  "dht-enabled": false,
  "pex-enabled": false,
  "lpd-enabled": false,
  "utp-enabled": false,
  "ratio-limit-enabled": false
}
JSON
cat >"$RUN_DIR/seed-config/settings.json" <<'JSON'
{
  "rpc-authentication-required": false,
  "rpc-whitelist-enabled": false,
  "rpc-host-whitelist-enabled": false,
  "download-queue-enabled": false,
  "seed-queue-enabled": false,
  "dht-enabled": false,
  "pex-enabled": false,
  "lpd-enabled": false,
  "utp-enabled": false,
  "peer-port": 51414,
  "port-forwarding-enabled": false,
  "speed-limit-down-enabled": false,
  "ratio-limit-enabled": false
}
JSON

cat >"$RUN_DIR/compose.yml" <<YAML
services:
  sandbox:
    image: lscr.io/linuxserver/transmission:latest
    container_name: $SANDBOX
    entrypoint: ["python3", "/sandbox.py"]
    command:
      - --tracker-bind
      - 0.0.0.0
      - --tracker-port
      - "8573"
      - --hub-bind
      - 0.0.0.0
      - --hub-port
      - "8572"
      - --transmission-url
      - http://client:9091/transmission/rpc
    volumes:
      - $REPO_ROOT/tests/queue-e2e/sandbox.py:/sandbox.py:ro
    ports:
      - "127.0.0.1:$HUB_PORT:8572"
      - "127.0.0.1:$TRACKER_PORT:8573"
    restart: "no"
  seed:
    image: lscr.io/linuxserver/transmission:latest
    container_name: $SEEDER
    environment:
      PUID: "1000"
      PGID: "1000"
      TZ: America/Sao_Paulo
    volumes:
      - $RUN_DIR/seed-config:/config
      - $RUN_DIR/seed-data:/data
    ports:
      - "127.0.0.1:$SEED_PORT:9091"
    depends_on: [sandbox]
    restart: "no"
  client:
    image: lscr.io/linuxserver/transmission:latest
    container_name: $CLIENT
    environment:
      PUID: "1000"
      PGID: "1000"
      TZ: America/Sao_Paulo
    volumes:
      - $RUN_DIR/client-config:/config
      - $RUN_DIR/client-downloads:/downloads
      - $RUN_DIR/seed-data:/torrents:ro
    ports:
      - "127.0.0.1:$TX_PORT:9091"
    depends_on: [sandbox]
    restart: "no"
YAML

"${COMPOSE[@]}" up -d >"$RUN_DIR/up.log" 2>&1 ||
	fail stack "docker compose up failed: $(tail -3 "$RUN_DIR/up.log" | tr '\n' ' ')"

deadline=$((SECONDS + 90))
until curl -fsS --max-time 2 "$HUB_URL/health" >/dev/null 2>&1 &&
	curl -sS --max-time 2 -o /dev/null -w '%{http_code}' "$TX_URL" 2>/dev/null | grep -Eq '^(200|409)$'; do
	[ "$SECONDS" -ge "$deadline" ] && fail stack "the sandbox hub and Transmission RPC did not answer within 90s"
	sleep 2
done
ok "stack (Transmission 4.1.3 client on 127.0.0.1:$TX_PORT, seeder on $SEED_PORT, tracker/hub on $HUB_PORT)"

# --- fixture torrents ----------------------------------------------------------

for number in 1 2 3; do
	truncate -s "$FIXTURE_BYTES" "$RUN_DIR/seed-data/ep$number.mkv"
	docker exec "$SEEDER" transmission-create -t "http://sandbox:8573/announce" \
		-o "/data/ep$number.torrent" "/data/ep$number.mkv" >/dev/null ||
		fail fixture "transmission-create failed for ep$number"
	docker exec "$SEEDER" transmission-remote 127.0.0.1:9091 \
		-a "/data/ep$number.torrent" -w /data >/dev/null ||
		fail fixture "the seeder refused ep$number"
done

hash_of() {
	docker exec "$SEEDER" transmission-show "/data/ep$1.torrent" |
		sed -n 's/^ *Hash v1: *//p' | tr -d '\r' | head -n 1
}
H1=$(hash_of 1)
H2=$(hash_of 2)
H3=$(hash_of 3)
for hash in "$H1" "$H2" "$H3"; do
	[[ "$hash" =~ ^[0-9a-fA-F]{40}$ ]] || fail fixture "could not read a torrent infohash (got '$hash')"
done

# Estado, não log: os três torrents do semeador precisam chegar a 100% no RPC.
deadline=$((SECONDS + 90))
until TX_URL="$SEED_URL" python3 "$RPC" list 2>/dev/null | python3 -c '
import json, sys
rows = [json.loads(line) for line in sys.stdin if line.strip()]
sys.exit(0 if len(rows) == 3 and all(row["percent"] >= 1 for row in rows) else 1)'; do
	[ "$SECONDS" -ge "$deadline" ] && fail fixture "the seeder did not reach 100% on all three torrents in 90s"
	sleep 2
done
ok "fixture (3 x 120 MiB torrents, tracker http://sandbox:8573/announce, infohashes $H1 $H2 $H3)"

# --- the client starts ONE and queues the rest ----------------------------------

for number in 1 2 3; do
	docker exec "$CLIENT" transmission-remote 127.0.0.1:9091 \
		-a "/torrents/ep$number.torrent" -w /downloads >/dev/null ||
		fail client "the client refused ep$number"
	sleep 1
done

tx_rows() { TX_URL="$TX_URL" python3 "$RPC" list; }
wait_for_client_queue() {
	local deadline=$((SECONDS + 60))
	while :; do
		local statuses waiting
		statuses=$(TX_URL="$TX_URL" python3 "$RPC" get "$H1" | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])' 2>/dev/null || true)
		waiting=$(TX_URL="$TX_URL" python3 "$RPC" list | python3 -c '
import json, sys
rows = [json.loads(line) for line in sys.stdin if line.strip()]
print(sum(1 for row in rows if row["status"] == 3))' 2>/dev/null || true)
		if [ "$statuses" = "4" ] && [ "$waiting" = "2" ]; then return 0; fi
		[ "$SECONDS" -ge "$deadline" ] && return 1
		sleep 2
	done
}
wait_for_client_queue ||
	fail queue "the client did not settle on one downloading (status 4) and two waiting (status 3): $(tx_rows | tr '\n' ' ')"

# A linha status 4 só vira download *andando* quando um peer responde; a prova
# da UI precisa dela andando para a linha não ser "em espera" por acidente.
deadline=$((SECONDS + 180))
until TX_URL="$TX_URL" python3 "$RPC" get "$H1" |
	python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin)["rate"] > 0 else 1)' 2>/dev/null; do
	[ "$SECONDS" -ge "$deadline" ] &&
		fail peers "ep1 has not received a byte in 180s (peers: $(TX_URL="$TX_URL" python3 "$RPC" get "$H1"))"
	sleep 3
done

# Os peers se acharam pelo tracker do sandbox (estado, não log): o cliente e o
# semeador aparecem no announce de ep1.
python3 - "$TRACKER_PEERS_URL" "$H1" <<'PY' || fail peers "the tracker did not register both peers for ep1"
import json, sys, urllib.request

with urllib.request.urlopen(sys.argv[1], timeout=5) as answer:
    peers = json.load(answer)
if len(peers.get(sys.argv[2].lower(), [])) < 2:
    raise SystemExit(f"tracker knows {peers.get(sys.argv[2].lower())!r} for ep1, expected the client and the seeder")
PY
ok "peers (proxy: ep1 moving; tracker knows the client and the seeder for it)"

BEFORE="$RUN_DIR/tx-before.jsonl"
tx_rows >"$BEFORE"
python3 - "$BEFORE" "$H1" "$H2" "$H3" <<'PY'
import json, sys
rows = {row["hash"]: row for row in (json.loads(line) for line in open(sys.argv[1]) if line.strip())}
h1, h2, h3 = sys.argv[2:5]
print(
    "ok: queue order before jump: ep1 pos %s (status %s), ep2 pos %s (status %s), ep3 pos %s (status %s)"
    % (
        rows[h1]["queuePosition"], rows[h1]["status"],
        rows[h2]["queuePosition"], rows[h2]["status"],
        rows[h3]["queuePosition"], rows[h3]["status"],
    )
)
PY

# --- api from THIS branch -------------------------------------------------------

printf '[e2e] compiling the api from %s\n' "$REPO_ROOT"
(cd "$REPO_ROOT/apps/api" && "$REPO_ROOT/node_modules/.bin/tsc" -p tsconfig.json --rootDir ../..) >"$RUN_DIR/build-api.log" 2>&1 ||
	fail build "the api did not compile: $(tail -5 "$RUN_DIR/build-api.log" | tr '\n' ' ')"
[ -f "$REPO_ROOT/apps/api/dist/apps/api/src/main.js" ] || fail build "apps/api/dist/apps/api/src/main.js is missing"

(cd "$REPO_ROOT/apps/api" &&
	exec env API_PORT="$API_PORT" API_HOST=127.0.0.1 DB_PATH="$API_DB" HUB_URL="$HUB_URL" \
		TRANSMISSION_URL="$TX_URL" WEB_DIST="$RUN_DIR/no-web-bundle" \
		LIBRARY_PATH="$RUN_DIR/library" DOWNLOADS_PATH="$RUN_DIR/client-downloads" \
		TORRENT_WATCHDOG=0 LIBRARY_SCAN_ON_BOOT=0 PLAYER_ENABLED=0 LOG_LEVEL=warn \
		node dist/apps/api/src/main.js >"$RUN_DIR/api.log" 2>&1) &
API_PID=$!

deadline=$((SECONDS + 60))
until curl -fsS --max-time 2 "$API_URL/health" 2>/dev/null | grep -q '"hub":"ok"'; do
	kill -0 "$API_PID" 2>/dev/null ||
		fail api "the api exited during boot: $(tail -5 "$RUN_DIR/api.log" | tr '\n' ' ')"
	[ "$SECONDS" -ge "$deadline" ] && fail api "/health did not report hub ok within 60s: $(tail -5 "$RUN_DIR/api.log" | tr '\n' ' ')"
	sleep 2
done
ok "api (branch build on $API_URL, db $API_DB, hub $HUB_URL)"

# --- fixture series + queue rows -------------------------------------------------

NOW=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
OLD=$(date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%S.000Z)
sqlite3 "$API_DB" >"$RUN_DIR/seed.log" 2>&1 <<SQL || fail seed "could not seed the fixture series: $(tail -3 "$RUN_DIR/seed.log" | tr '\n' ' ')"
.bail on
.timeout 5000
INSERT INTO series (anilist_id, title_romaji, synonyms, format, year, episodes_total, root_folder, monitored, created_at, genres, studios, airing_status, season_index)
VALUES (990001, 'Queue E2E Fixture', '[]', 'TV', 2026, 3, 'Queue E2E Fixture', 1, '$NOW', '[]', '[]', 'RELEASING', 1);
INSERT INTO episodes (series_id, season, number, title, air_date, monitored, has_file)
SELECT id, 1, 1, 'Queue One', '$OLD', 1, 0 FROM series WHERE anilist_id = 990001;
INSERT INTO episodes (series_id, season, number, title, air_date, monitored, has_file)
SELECT id, 1, 2, 'Queue Two', '$OLD', 1, 0 FROM series WHERE anilist_id = 990001;
INSERT INTO episodes (series_id, season, number, title, air_date, monitored, has_file)
SELECT id, 1, 3, 'Queue Three', '$OLD', 1, 0 FROM series WHERE anilist_id = 990001;
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, reasons, fetched_at)
SELECT id, 'e2e', '[E2E] Queue E2E Fixture - S01E01', 'queue-e2e:ep1', lower('$H1'), $FIXTURE_BYTES, 2, '1_2', '{"season":1,"episodes":[1]}', 90, 'accepted', '[]', '$NOW' FROM series WHERE anilist_id = 990001;
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, reasons, fetched_at)
SELECT id, 'e2e', '[E2E] Queue E2E Fixture - S01E02', 'queue-e2e:ep2', lower('$H2'), $FIXTURE_BYTES, 2, '1_2', '{"season":1,"episodes":[2]}', 90, 'accepted', '[]', '$NOW' FROM series WHERE anilist_id = 990001;
INSERT INTO releases (series_id, indexer, title, guid, info_hash, size, seeders, category, parsed, score, verdict, reasons, fetched_at)
SELECT id, 'e2e', '[E2E] Queue E2E Fixture - S01E03', 'queue-e2e:ep3', lower('$H3'), $FIXTURE_BYTES, 2, '1_2', '{"season":1,"episodes":[3]}', 90, 'accepted', '[]', '$NOW' FROM series WHERE anilist_id = 990001;
INSERT INTO queue_items (id, series_id, release_id, season, episodes, info_hash, state, created_at, updated_at, chain_id)
SELECT 'e2e-ep1', s.id, r.id, 1, '[1]', r.info_hash, 'published', '$NOW', '$NOW', 'e2e-ep1' FROM series s JOIN releases r ON r.guid = 'queue-e2e:ep1' WHERE s.anilist_id = 990001;
INSERT INTO queue_items (id, series_id, release_id, season, episodes, info_hash, state, created_at, updated_at, chain_id)
SELECT 'e2e-ep2', s.id, r.id, 1, '[2]', r.info_hash, 'published', '$NOW', '$NOW', 'e2e-ep2' FROM series s JOIN releases r ON r.guid = 'queue-e2e:ep2' WHERE s.anilist_id = 990001;
INSERT INTO queue_items (id, series_id, release_id, season, episodes, info_hash, state, created_at, updated_at, chain_id)
SELECT 'e2e-ep3', s.id, r.id, 1, '[3]', r.info_hash, 'published', '$NOW', '$NOW', 'e2e-ep3' FROM series s JOIN releases r ON r.guid = 'queue-e2e:ep3' WHERE s.anilist_id = 990001;
INSERT INTO queue_item_transitions (queue_item_id, from_state, to_state, event_id, at) VALUES
  ('e2e-ep1', NULL, 'queued', NULL, '$NOW'), ('e2e-ep1', 'queued', 'published', NULL, '$NOW'),
  ('e2e-ep2', NULL, 'queued', NULL, '$NOW'), ('e2e-ep2', 'queued', 'published', NULL, '$NOW'),
  ('e2e-ep3', NULL, 'queued', NULL, '$NOW'), ('e2e-ep3', 'queued', 'published', NULL, '$NOW');
SQL
SERIES_ID=$(sqlite3 "$API_DB" "SELECT id FROM series WHERE anilist_id = 990001;")
[[ "$SERIES_ID" =~ ^[1-9][0-9]*$ ]] || fail seed "the fixture series has no id"

curl -fsS "$API_URL/api/v1/queue" >"$RUN_DIR/queue-before.json" || fail api "GET /api/v1/queue failed"
python3 - "$RUN_DIR/queue-before.json" <<'PY' || fail api "GET /queue does not carry queuePriority/jumpedAt or the three rows"
import json, sys
rows = json.load(open(sys.argv[1]))
by_id = {row["id"]: row for row in rows}
for wanted in ("e2e-ep1", "e2e-ep2", "e2e-ep3"):
    if wanted not in by_id:
        raise SystemExit(f"GET /queue is missing {wanted}: {[row['id'] for row in rows]}")
    row = by_id[wanted]
    if "queuePriority" not in row or "jumpedAt" not in row:
        raise SystemExit(f"{wanted} lacks queuePriority/jumpedAt: {sorted(row)}")
    if row["queuePriority"] != 0 or row["jumpedAt"] is not None:
        raise SystemExit(f"{wanted} is not a never-jumped row: {row['queuePriority']}/{row['jumpedAt']}")
PY

curl -fsS "$API_URL/api/v1/series/$SERIES_ID/episodes?season=1" >"$RUN_DIR/episodes-before.json" ||
	fail api "GET /series/$SERIES_ID/episodes failed"
python3 - "$RUN_DIR/episodes-before.json" <<'PY' || fail api "the three episodes are not downloading with their queue row"
import json, sys
episodes = {row["number"]: row for row in json.load(open(sys.argv[1]))}
for number in (1, 2, 3):
    row = episodes.get(number)
    if row is None or row["status"] != "downloading":
        raise SystemExit(f"episode {number} is {row and row['status']!r}, not downloading")
    if row["download"] is None or "jumpedAt" not in row["download"]:
        raise SystemExit(f"episode {number} has no download.jumpedAt")
PY
ok "api queue (3 rows: queuePriority 0, jumpedAt null; episodes 1-3 status downloading)"

# A amostra relayada é o fato de que a tag depende. O SSE da api embrulha o
# frame do hub como `event: progress` e o payload usa camelCase (infoHash,
# status) — o formato que o navegador consome.
timeout 8 curl -sN "$API_URL/api/v1/queue/stream" >"$RUN_DIR/stream.txt" || true
python3 - "$RUN_DIR/stream.txt" "$H1" "$H2" "$H3" <<'PY' || fail stream "the api did not relay the client's statuses"
import json, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
samples = []
for block in text.split("\n\n"):
    event = None
    data = None
    for line in block.splitlines():
        if line.startswith("event: "):
            event = line[len("event: "):].strip()
        elif line.startswith("data: "):
            data = line[len("data: "):]
    if data is None:
        continue
    try:
        parsed = json.loads(data)
    except ValueError:
        continue
    if event == "progress" and parsed.get("topic") == "download.progress":
        samples.append(parsed)
if len(samples) < 2:
    raise SystemExit(f"expected at least two download.progress frames in 8s, got {len(samples)}")
last = samples[-1]["payload"]
statuses = {torrent["infoHash"].lower(): torrent for torrent in last["torrents"]}
h1, h2, h3 = sys.argv[2:5]
if statuses.get(h1, {}).get("status") != 4:
    raise SystemExit(f"ep1 relayed status {statuses.get(h1, {}).get('status')}, expected 4")
for label, info_hash in (("ep2", h2), ("ep3", h3)):
    row = statuses.get(info_hash, {})
    if row.get("status") != 3 or row.get("leftBytes", 0) <= 0:
        raise SystemExit(f"{label} relayed {row.get('status')}/left {row.get('leftBytes')}, expected status 3 with bytes left")
print(f"ok: stream sample ({len(samples)} frames; ep1 status 4, ep2/ep3 status 3 with bytes left)")
PY

# --- browser: the tag and the verbs, only where they belong ----------------------

run_browser_spec() {
	local url=$1 spec=$2
	shift 2
	(cd "$REPO_ROOT" && env "${SPEC_ENV[@]}" "$@" QUEUE_E2E_WEB_URL="$url" \
		node_modules/.bin/playwright test -c playwright.queue.config.ts "$spec")
}

# O web desta branch no Vite, com proxy para a api desta execução.
(cd "$REPO_ROOT/apps/web" &&
	exec env API_URL="$API_URL" node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$WEB_PORT" --strictPort \
		>"$RUN_DIR/web.log" 2>&1) &
WEB_PID=$!
deadline=$((SECONDS + 90))
until curl -fsS --max-time 2 "http://127.0.0.1:$WEB_PORT" >/dev/null 2>&1; do
	kill -0 "$WEB_PID" 2>/dev/null || fail ui "the branch dev server exited: $(tail -5 "$RUN_DIR/web.log" | tr '\n' ' ')"
	[ "$SECONDS" -ge "$deadline" ] && fail ui "the branch dev server did not answer on http://127.0.0.1:$WEB_PORT"
	sleep 2
done

run_browser_spec "http://127.0.0.1:$WEB_PORT" queue-jump.spec.ts >"$RUN_DIR/ui-current.log" 2>&1 ||
	fail ui "the branch's screen failed the tag/verb assertion: $(tail -20 "$RUN_DIR/ui-current.log" | tr '\n' ' ')"
grep -q '1 passed' "$RUN_DIR/ui-current.log" || fail ui "playwright did not report a passing run: $(tail -5 "$RUN_DIR/ui-current.log")"
ok 'ui (Chromium: "Fila de download" + "Furar fila"/"Remover da fila" on E02/E03; normal controls on the running E01)'

# --- bite: the same spec against the commit before the feature ------------------

printf '[e2e] checking the pre-feature commit %s (the assertion must fail there)\n' "$BASE_SHA"
git -C "$REPO_ROOT" worktree add --detach "$RUN_DIR/legacy" "$BASE_SHA" >"$RUN_DIR/legacy-add.log" 2>&1 ||
	fail bite "could not create the $BASE_SHA worktree: $(tail -3 "$RUN_DIR/legacy-add.log" | tr '\n' ' ')"
for relative in . apps/web apps/api packages/domain packages/indexers packages/event-hub; do
	if [ ! -e "$RUN_DIR/legacy/$relative/node_modules" ] && [ -d "$MAIN_ROOT/$relative/node_modules" ]; then
		ln -s "$MAIN_ROOT/$relative/node_modules" "$RUN_DIR/legacy/$relative/node_modules"
	fi
done
(cd "$RUN_DIR/legacy/apps/web" &&
	exec env API_URL="$API_URL" node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$BITE_PORT" --strictPort \
		>"$RUN_DIR/legacy-web.log" 2>&1) &
BITE_PID=$!
deadline=$((SECONDS + 90))
until curl -fsS --max-time 2 "http://127.0.0.1:$BITE_PORT" >/dev/null 2>&1; do
	kill -0 "$BITE_PID" 2>/dev/null || fail bite "the pre-feature dev server exited: $(tail -5 "$RUN_DIR/legacy-web.log" | tr '\n' ' ')"
	[ "$SECONDS" -ge "$deadline" ] && fail bite "the pre-feature dev server did not answer on http://127.0.0.1:$BITE_PORT"
	sleep 2
done

set +e
(cd "$REPO_ROOT" && env "${SPEC_ENV[@]}" PLAYWRIGHT_JSON_OUTPUT_NAME="$RUN_DIR/ui-bite.json" \
	QUEUE_E2E_WEB_URL="http://127.0.0.1:$BITE_PORT" \
	node_modules/.bin/playwright test -c playwright.queue.config.ts queue-jump.spec.ts \
	--reporter=line,json --timeout=180000) >"$RUN_DIR/ui-bite.log" 2>&1
BITE_CODE=$?
set -e
kill_pid "$BITE_PID"
BITE_PID=

if [ "$BITE_CODE" -eq 0 ]; then
	fail bite "the pre-feature bundle PASSED the tag assertion — the spec does not bite"
fi

# A mordida só vale se o relatório provar a asserção certa: exatamente um teste,
# falho, e a mensagem explícita da tag (o tipo de falha que só existe quando o
# commit não tem a feature). Qualquer erro de execução — timeout, TypeError,
# browser que não abriu, spec que nem rodou — não tem essa mensagem e reprova.
if ! BITE_REASON=$(python3 - "$RUN_DIR/ui-bite.json" <<'PY'
import json, re, sys

try:
    report = json.load(open(sys.argv[1], encoding="utf-8"))
except (OSError, ValueError) as error:
    raise SystemExit(f"the pre-feature run produced no JSON report ({error})")

ANSI = re.compile(r"\x1b\[[0-9;]*m")
EXPECTED = re.compile(r'^Error: episode ([0-9]+) must wear the "Fila de download" tag\b')

attempts = []
def walk(suite):
    for spec in suite.get("specs", []):
        for test in spec["tests"]:
            attempts.append((spec, test))
    for child in suite.get("suites", []):
        walk(child)

for suite in report.get("suites", []):
    walk(suite)

if report.get("errors"):
    first = (report["errors"][0].get("message") or "").splitlines() or ["(no message)"]
    raise SystemExit(f"the pre-feature run reported a harness error: {first[0][:160]}")
if len(attempts) != 1:
    raise SystemExit(
        f"the pre-feature run executed {len(attempts)} tests, expected only queue-jump.spec.ts"
    )

spec, test = attempts[0]
if not (spec.get("file") or "").endswith("queue-jump.spec.ts"):
    raise SystemExit(f"the pre-feature run executed {spec.get('file')!r}, expected queue-jump.spec.ts")
results = test.get("results") or []
if len(results) != 1:
    raise SystemExit(f"the pre-feature spec ran {len(results)} times, expected a single attempt")
result = results[0]
if result.get("status") != "failed":
    raise SystemExit(f"the pre-feature spec ended {result.get('status')!r}, expected 'failed'")

error = ANSI.sub("", (result.get("error") or {}).get("message") or "")
match = EXPECTED.search(error)
if not match:
    first = (error.splitlines() or [result.get("status", "failed")])[0]
    raise SystemExit(f"the pre-feature run failed for another reason: {first[:200]}")
print(error.splitlines()[0].removeprefix("Error: ")[:160])
PY
); then
	fail bite "$BITE_REASON"
fi
ok "bite (same spec against $BASE_SHA failed on the queue tag: $BITE_REASON)"

# --- jump the queue FROM THE UI, and prove the CLIENT honoured it ----------------

run_browser_spec "http://127.0.0.1:$WEB_PORT" queue-jump-click.spec.ts QUEUE_E2E_JUMP_EPISODE=3 \
	>"$RUN_DIR/ui-jump.log" 2>&1 ||
	fail jump "clicking \"Furar fila\" in the UI failed: $(tail -20 "$RUN_DIR/ui-jump.log" | tr '\n' ' ')"
grep -q '1 passed' "$RUN_DIR/ui-jump.log" || fail jump "playwright did not report a passing jump run: $(tail -5 "$RUN_DIR/ui-jump.log")"

AFTER_JUMP="$RUN_DIR/tx-after-jump.jsonl"
tx_rows >"$AFTER_JUMP"
python3 - "$AFTER_JUMP" "$H1" "$H2" "$H3" <<'PY' || fail jump "Transmission did not move ep3 to the front"
import json, sys
rows = {row["hash"]: row for row in (json.loads(line) for line in open(sys.argv[1]) if line.strip())}
h1, h2, h3 = sys.argv[2:5]
print(
    "ok: queue order after jump: ep3 pos %s (status %s), ep2 pos %s (status %s), ep1 pos %s (status %s)"
    % (
        rows[h3]["queuePosition"], rows[h3]["status"],
        rows[h2]["queuePosition"], rows[h2]["status"],
        rows[h1]["queuePosition"], rows[h1]["status"],
    )
)
if rows[h3]["queuePosition"] != 0:
    raise SystemExit(f"ep3 queuePosition is {rows[h3]['queuePosition']}, expected 0")
if not (rows[h2]["queuePosition"] > rows[h3]["queuePosition"]):
    raise SystemExit(f"ep2 queuePosition {rows[h2]['queuePosition']} is not behind ep3")
PY

curl -fsS "$API_URL/api/v1/queue" >"$RUN_DIR/queue-after-jump.json" || fail jump "GET /queue failed after the jump"
python3 - "$RUN_DIR/queue-after-jump.json" "$RUN_DIR/jumped-at" <<'PY' || fail jump "the list does not put the jumped row first"
import json, sys
rows = json.load(open(sys.argv[1]))
if rows[0]["id"] != "e2e-ep3" or rows[0]["queuePriority"] != 1 or not rows[0]["jumpedAt"]:
    raise SystemExit(f"first row is {rows[0]['id']} priority {rows[0]['queuePriority']} jumpedAt {rows[0]['jumpedAt']}")
open(sys.argv[2], "w").write(rows[0]["jumpedAt"])
PY

# Idempotência: o segundo POST não chama o cliente de novo nem mexe no rank.
JUMPED_AT=$(cat "$RUN_DIR/jumped-at")
curl -fsS -X POST "$API_URL/api/v1/queue/e2e-ep3/jump" >"$RUN_DIR/jump-again.json" ||
	fail jump "the idempotent second jump failed"
python3 - "$RUN_DIR/jump-again.json" "$JUMPED_AT" <<'PY' || fail jump "the second jump was not idempotent"
import json, sys
row = json.load(open(sys.argv[1]))
if row.get("jumpedAt") != sys.argv[2] or row.get("queuePriority") != 1:
    raise SystemExit(f"second jump answered jumpedAt={row.get('jumpedAt')} priority={row.get('queuePriority')}, expected {sys.argv[2]}/1")
PY
POS_AFTER_REPEAT=$(TX_URL="$TX_URL" python3 "$RPC" get "$H3" | python3 -c 'import json,sys; print(json.load(sys.stdin)["queuePosition"])')
[ "$POS_AFTER_REPEAT" = "0" ] || fail jump "a repeated jump moved ep3 to $POS_AFTER_REPEAT (expected 0)"
ok "jump (UI click -> ep3 position 0; repeated POST kept jumpedAt $JUMPED_AT and position 0)"

# --- free the slot: the jumped torrent starts, the other keeps waiting ----------

TX_URL="$TX_URL" python3 "$RPC" stop "$H1" >/dev/null ||
	fail resume "the client refused to stop ep1 (freeing the only download slot)"

deadline=$((SECONDS + 60))
while :; do
	TX_URL="$TX_URL" python3 "$RPC" get "$H3" >"$RUN_DIR/tx-ep3-started.json" 2>/dev/null || true
	TX_URL="$TX_URL" python3 "$RPC" get "$H2" >"$RUN_DIR/tx-ep2-waiting.json" 2>/dev/null || true
	STATUS3=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$RUN_DIR/tx-ep3-started.json" 2>/dev/null || true)
	STATUS2=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$RUN_DIR/tx-ep2-waiting.json" 2>/dev/null || true)
	if [ "$STATUS3" = "4" ] && [ "$STATUS2" = "3" ]; then break; fi
	[ "$SECONDS" -ge "$deadline" ] &&
		fail resume "after freeing the slot ep3 is status ${STATUS3:-?} and ep2 status ${STATUS2:-?}, expected 4 and 3"
	sleep 2
done
POS3=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["queuePosition"])' "$RUN_DIR/tx-ep3-started.json")
POS2=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["queuePosition"])' "$RUN_DIR/tx-ep2-waiting.json")
ok "slot freed (jumped ep3 now status 4 at position $POS3; ep2 still waiting status 3 at position $POS2)"

# "Sem tocar no que já está baixando" só vale se houver bytes baixando: espera ep3
# receber um byte e guarda o estado para comparar depois da remoção.
deadline=$((SECONDS + 90))
until TX_URL="$TX_URL" python3 "$RPC" get "$H3" |
	python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin)["rate"] > 0 else 1)' 2>/dev/null; do
	[ "$SECONDS" -ge "$deadline" ] &&
		fail resume "the started ep3 has not received a byte in 90s (peers: $(TX_URL="$TX_URL" python3 "$RPC" get "$H3"))"
	sleep 2
done
TX_URL="$TX_URL" python3 "$RPC" get "$H3" >"$RUN_DIR/tx-ep3-moving.json"
EP3_PERCENT_BEFORE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["percent"])' "$RUN_DIR/tx-ep3-moving.json")
EP3_LEFT_BEFORE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["left"])' "$RUN_DIR/tx-ep3-moving.json")
EP3_PERCENT_LABEL=$(python3 -c 'import json,sys; print(round(float(json.load(open(sys.argv[1]))["percent"]) * 100, 2))' "$RUN_DIR/tx-ep3-moving.json")
ok "ep3 moving (status 4, ${EP3_PERCENT_LABEL}% downloaded, $EP3_LEFT_BEFORE bytes left)"

curl -fsS "$API_URL/api/v1/series/$SERIES_ID/episodes?season=1" >"$RUN_DIR/episodes-after.json" ||
	fail resume "GET /episodes failed after the slot was freed"
python3 - "$RUN_DIR/episodes-after.json" <<'PY' || fail resume "episode 3 does not carry its jump marker"
import json, sys
episodes = {row["number"]: row for row in json.load(open(sys.argv[1]))}
download = episodes[3]["download"]
if not download or not download.get("jumpedAt"):
    raise SystemExit(f"episode 3 download is {download}")
PY

# --- remove from the queue: only that item leaves the client ---------------------

run_browser_spec "http://127.0.0.1:$WEB_PORT" queue-remove.spec.ts QUEUE_E2E_REMOVE=1 \
	>"$RUN_DIR/ui-remove.log" 2>&1 ||
	fail remove "clicking \"Remover da fila\" in the UI failed: $(tail -20 "$RUN_DIR/ui-remove.log" | tr '\n' ' ')"
grep -q '1 passed' "$RUN_DIR/ui-remove.log" || fail remove "playwright did not report a passing remove run: $(tail -5 "$RUN_DIR/ui-remove.log")"

tx_rows >"$RUN_DIR/tx-after-remove.jsonl"
python3 - "$RUN_DIR/tx-after-remove.jsonl" "$H1" "$H2" "$H3" "$EP3_PERCENT_BEFORE" "$EP3_LEFT_BEFORE" <<'PY' || fail remove "removing ep2 disturbed the client state"
import json, sys
rows = {row["hash"]: row for row in (json.loads(line) for line in open(sys.argv[1]) if line.strip())}
h1, h2, h3 = sys.argv[2:5]
before_percent = float(sys.argv[5])
before_left = int(sys.argv[6])
if h2 in rows:
    raise SystemExit(f"ep2 is still in the client after \"Remover da fila\": {rows[h2]}")
if h3 not in rows or rows[h3]["status"] != 4:
    raise SystemExit(f"ep3 is not downloading after the removal: {rows.get(h3)}")
if float(rows[h3]["percent"]) < before_percent or int(rows[h3]["left"]) > before_left:
    raise SystemExit(
        f"ep3 went backwards: {rows[h3]['percent']}/{rows[h3]['left']} against {before_percent}/{before_left}"
    )
if h1 not in rows or rows[h1]["status"] != 0:
    raise SystemExit(f"stopped ep1 was touched by the removal: {rows.get(h1)}")
print(
    "ok: remove from queue (ep2 gone from the client; ep3 still status 4 at %s%% with %s bytes left; stopped ep1 untouched)"
    % (round(float(rows[h3]["percent"]) * 100, 2), rows[h3]["left"])
)
PY

curl -fsS "$API_URL/api/v1/queue" >"$RUN_DIR/queue-after-remove.json" || fail remove "GET /queue failed after the removal"
python3 - "$RUN_DIR/queue-after-remove.json" <<'PY' || fail remove "the removed row is not cancelled in the api"
import json, sys
rows = {row["id"]: row for row in json.load(open(sys.argv[1]))}
row = rows.get("e2e-ep2")
if row is None or row["state"] != "cancelled":
    raise SystemExit(f"e2e-ep2 is {row and row['state']!r}, expected cancelled")
PY
ok "api queue (e2e-ep2 cancelled after the UI removal; e2e-ep1/e2e-ep3 untouched)"
