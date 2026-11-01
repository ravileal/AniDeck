#!/usr/bin/env bash
# sandbox-jellyfin.sh — provisioning do Jellyfin do sandbox (task T13.3).
#
# O sandbox precisa do MESMO par que producao usa: o Jellyfin lendo a biblioteca e o command
# `jellyfin-refresh` avisando-o a cada import. O Jellyfin nao le o filesystem nem aceita um
# refresh anonimo, entao tres coisas tem de existir antes do primeiro E2E: um usuario admin, a
# biblioteca "Animes" apontando para /animes e uma API key. Este script faz as tres pela API,
# sem tela, e publica a key no infra/sandbox/.env — que e' de onde o hub a repassa ao executor
# (`--executor-env JELLYFIN_API_KEY`).
#
#   ./scripts/sandbox-jellyfin.sh            # provisiona (idempotente: 2a rodada diz "nothing to do")
#   ./scripts/sandbox-jellyfin.sh --status   # so' consulta, nao escreve em .env
#
# Env (com defaults do .env): JELLYFIN_BIND, JELLYFIN_PORT, SANDBOX_JELLYFIN_ADMIN_USER,
# SANDBOX_JELLYFIN_ADMIN_PASS. Roda no host com python3 da stdlib (nada instalado).
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
SANDBOX_DIR="$REPO_ROOT/infra/sandbox"
COMPOSE_FILE="$SANDBOX_DIR/docker-compose.yml"
ENV_FILE="$SANDBOX_DIR/.env"
KEY_APP="sandbox-refresh"
MODE="provision"

case "${1:-}" in
--status | status) MODE="status" ;;
-h | --help | help)
	sed -n '2,18p' "$0"
	exit 0
	;;
"") ;;
*)
	printf '[sandbox-jellyfin] ERROR: unknown argument %s\n' "$1" >&2
	exit 2
	;;
esac

log() { printf '[sandbox-jellyfin] %s\n' "$*"; }
die() { printf '[sandbox-jellyfin] ERROR: %s\n' "$*" >&2; exit 1; }

[ -f "$COMPOSE_FILE" ] || die "missing $COMPOSE_FILE"
[ -f "$ENV_FILE" ] || die "missing $ENV_FILE (run scripts/sandbox-up.sh first)"

# Read one key from .env without sourcing it (the file is config, not a script).
env_get() {
	local key="$1" fallback="$2" value
	value=$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1)
	printf '%s' "${value:-$fallback}"
}

JELLYFIN_BIND=$(env_get JELLYFIN_BIND 127.0.0.1)
JELLYFIN_PORT=$(env_get JELLYFIN_PORT 8496)
ADMIN_USER=$(env_get SANDBOX_JELLYFIN_ADMIN_USER admin)
ADMIN_PASS=$(env_get SANDBOX_JELLYFIN_ADMIN_PASS sandbox-jellyfin)
CURRENT_KEY=$(env_get JELLYFIN_API_KEY "")

# 127.0.0.1 is what a loopback bind publishes; 0.0.0.0 is reachable on loopback too.
PROBE_HOST="$JELLYFIN_BIND"
[ "$PROBE_HOST" = "0.0.0.0" ] && PROBE_HOST=127.0.0.1
BASE="http://${PROBE_HOST}:${JELLYFIN_PORT}"

log "waiting for Jellyfin on $BASE"
deadline=$((SECONDS + 180))
until curl -fsS --max-time 4 "$BASE/System/Info/Public" >/dev/null 2>&1; do
	if [ "$SECONDS" -ge "$deadline" ]; then
		docker logs --tail 30 anime-sandbox-jellyfin >&2 2>/dev/null || true
		die "Jellyfin did not answer on $BASE within 180s (first boot is slow: image init + db)"
	fi
	sleep 3
done

KEY=$(
	JELLYFIN_BASE="$BASE" JF_ADMIN_USER="$ADMIN_USER" JF_ADMIN_PASS="$ADMIN_PASS" \
		JF_KEY_APP="$KEY_APP" JF_STATUS_ONLY="$([ "$MODE" = status ] && echo 1 || echo 0)" \
		python3 - <<'PY'
"""Provisiona o Jellyfin do sandbox pela API e imprime `JELLYFIN_API_KEY=<key>` por ultimo.

Idempotente por construcao: cada passo consulta o estado antes de criar. O wizard pendente e'
o unico caso que cria o admin — se ja existe, o login com a senha do .env e' a prova de que a
provision anterior foi a mesma.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ["JELLYFIN_BASE"].rstrip("/")
USER = os.environ["JF_ADMIN_USER"]
PASSWORD = os.environ["JF_ADMIN_PASS"]
KEY_APP = os.environ["JF_KEY_APP"]
STATUS_ONLY = os.environ.get("JF_STATUS_ONLY") == "1"
AUTH = ('MediaBrowser Client="anime-tracker-sandbox", Device="sandbox-jellyfin", '
        'DeviceId="anime-tracker-sandbox", Version="1.0"')
changed: list[str] = []


def api(method, path, body=None, token="", timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json", "Authorization": AUTH}
    if token:
        headers["Authorization"] = f'{AUTH}, Token="{token}"'
    req = urllib.request.Request(f"{BASE}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()[:200]
    except Exception as error:  # noqa: BLE001 - connection refused while starting
        return 0, str(error)


# 1) wizard (first boot only): locale + admin + complete
status, _ = api("GET", "/Startup/User")
if status == 200:
    if STATUS_ONLY:
        print("  wizard PENDING — run without --status to provision")
        sys.exit(0)
    api("POST", "/Startup/Configuration",
        {"UICulture": "pt-BR", "MetadataCountryCode": "BR",
         "PreferredMetadataLanguage": "pt"})
    created, detail = api("POST", "/Startup/User", {"Name": USER, "Password": PASSWORD})
    if created not in (200, 204):
        print(f"  FAIL create admin: HTTP {created} {detail}")
        sys.exit(1)
    api("POST", "/Startup/Complete")
    changed.append(f"admin '{USER}' created (wizard completed, locale pt-BR)")
    print(f"  admin '{USER}' criado")
else:
    print("  wizard ja completado (admin existe)")

# 2) login with the password from .env — proves this key belongs to THIS user
token = ""
for _ in range(10):
    status, body = api("POST", "/Users/AuthenticateByName", {"Username": USER, "Pw": PASSWORD})
    if status in (200, 201) and isinstance(body, dict) and body.get("AccessToken"):
        token = body["AccessToken"]
        break
    time.sleep(2)
if not token:
    print(f"  FAIL login de '{USER}' — a senha do .env nao bate com a do Jellyfin "
          f"(HTTP {status})")
    sys.exit(1)
print("  admin autenticado")

# 3) library "Animes" (TV Shows) -> /animes
status, libraries = api("GET", "/Library/VirtualFolders", token=token)
names = [row.get("Name") for row in libraries] if isinstance(libraries, list) else []
if "Animes" in names:
    print("  biblioteca 'Animes' ja existe")
elif STATUS_ONLY:
    print("  biblioteca 'Animes' AUSENTE — run without --status to provision")
else:
    created, detail = api(
        "POST",
        "/Library/VirtualFolders?name=Animes&collectionType=tvshows"
        "&refreshLibrary=true&paths=/animes",
        {"LibraryOptions": {}}, token=token)
    if created not in (200, 204):
        print(f"  FAIL create library: HTTP {created} {detail}")
        sys.exit(1)
    changed.append("library 'Animes' (tvshows) -> /animes created")
    print("  biblioteca 'Animes' criada (TV Shows, /animes)")

# 4) API key the `jellyfin-refresh` command uses (create once, reuse afterwards)
def find_key() -> str:
    status, keys = api("GET", "/Auth/Keys", token=token)
    if isinstance(keys, dict):
        for item in keys.get("Items", []):
            if item.get("AppName") == KEY_APP and item.get("AccessToken"):
                return item["AccessToken"]
    return ""


key = find_key()
if key:
    print(f"  API key '{KEY_APP}' ja existe")
elif STATUS_ONLY:
    print(f"  API key '{KEY_APP}' AUSENTE — run without --status to provision")
else:
    api("POST", f"/Auth/Keys?app={KEY_APP}", token=token)
    key = find_key()
    if not key:
        print(f"  FAIL API key '{KEY_APP}' — GET /Auth/Keys devolveu vazio depois do create")
        sys.exit(1)
    changed.append(f"API key '{KEY_APP}' created")
    print(f"  API key '{KEY_APP}' criada")

if STATUS_ONLY:
    print("  (status only: .env untouched)")
    sys.exit(0)

if not changed:
    print("  nothing to do — stack already provisioned")
print(f"JELLYFIN_API_KEY={key}")
PY
)

printf '%s\n' "$KEY" | sed 's/^/  /'

# `--status` never writes: the provisioning block above already printed what is missing.
if [ "$MODE" = "status" ]; then
	log "status only: nothing written"
	exit 0
fi

NEW_KEY=$(printf '%s\n' "$KEY" | sed -n 's/^JELLYFIN_API_KEY=//p')
[ -n "$NEW_KEY" ] || {
	log "the API key could not be read from the provisioning output"
	exit 1
}

if [ "$NEW_KEY" = "$CURRENT_KEY" ]; then
	log "JELLYFIN_API_KEY in .env is already the live one — hub untouched"
else
	if grep -q '^JELLYFIN_API_KEY=' "$ENV_FILE"; then
		sed -i "s|^JELLYFIN_API_KEY=.*|JELLYFIN_API_KEY=${NEW_KEY}|" "$ENV_FILE"
	else
		printf '\nJELLYFIN_API_KEY=%s\n' "$NEW_KEY" >>"$ENV_FILE"
	fi
	log "JELLYFIN_API_KEY written to infra/sandbox/.env — recreating the hub so the executor inherits it"
	# Only the hub: it is the container that forwards the env to the disposable executor.
	docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d --no-deps hub >/dev/null ||
		die "the hub could not be recreated with the new JELLYFIN_API_KEY"
fi

log "Jellyfin ready: $BASE (admin '$ADMIN_USER', library 'Animes' -> /animes)"
