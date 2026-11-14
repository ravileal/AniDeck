#!/usr/bin/env bash
# ============================================================================
# T36 / frente E — E2E do player: arquivo PARCIAL -> HLS -> subtitle-info
# (ptbr:false) -> POST /translate -> index_vtt_pt.m3u8 -> vtt00000.pt.vtt
# traduzido pelo translator por HTTP (POST /cues, sem Argos dentro do player).
#
# Sobe um stack DESCARTÁVEL em /tmp/t36e (clone do media-stack + prefixo de
# container `t36e-`), baixa um torrent REAL com banda limitada (fica parcial),
# e prova a cadeia acima com as saídas no stdout. Não toca em produção:
# nenhum `docker compose` no /opt/stacks/plex, nenhuma porta 80/443/8095, e
# todo container criado aqui tem o prefixo `t36e-`.
#
# Por que o torrent é montado localmente: nenhum release público de Big Buck
# Bunny/Sintel tem faixa de legenda inglesa SEM faixa em português — todos
# trazem 8..12 legendas incluindo `por`, e aí `subtitle-info` responderia
# ptbr:true (nada a traduzir). O fixture é o MP4 do Big Buck Bunny (CC-BY 3.0,
# Blender Foundation) + a `.en.srt` que vem dentro do torrent público do BBB
# (webtorrent.io), remuxados para MKV: uma faixa `eng` e mais nenhuma. O
# script cria o .torrent desse fixture e o semeia por um segundo Transmission
# na MESMA rede docker do stack; o download do player é BitTorrent de verdade
# (peças verificadas, percentDone crescendo, throttle aplicado).
#
# Por que o .torrent é público (-p NÃO é usado): Transmission 4.1.3 recusa a
# troca de metadados (BEP 9) de um magnet quando o torrent é privado — o
# leecher conecta no seeder e fica em 0.00% para sempre. Medido aqui: com
# `transmission-create -p` o magnet nunca passa de `Have: None`; sem `-p`
# começa a baixar em ~5 s.
#
# Requisitos: docker, python3 no host, imagens `torrent-play-poc-app:latest`
# (player, construída do checkout) e `translator:latest` já construídas, e o repo
# media-stack ao lado.
#
# Usage: bash scripts/e2e-player.sh [--keep]
#   --keep   não apaga /tmp/t36e no fim (deixa logs/fixture para inspeção)
#
# Env: STACK_SRC (default ../media-stack), PLAYER_SRC (default
#      ../torrent-play-poc), T36E_ROOT (default /tmp/t36e),
#      DOWN_LIMIT_KB (default 300)
#
# O compose do media-stack puxa `ghcr.io/ravileal/liveplay:<PLAYER_VERSION>`. O
# harness não builda nem puxa: ele PEGA a imagem local do checkout
# (PLAYER_SOURCE_IMAGE, default torrent-play-poc-app:latest) e a marca com a
# referência que o compose interpola (`PLAYER_IMAGE`:`PLAYER_VERSION`) — assim a
# rodada descartável usa exatamente o código que está no disco, sem depender de
# uma release publicada e sem sombrear a tag de registro fora do /tmp.
#
# Cada passo imprime `ok: <passo>`; a primeira falha imprime
# `E2E: FAIL <passo> (<motivo>)` e sai 1. Sucesso imprime `E2E: PASS`.
# ============================================================================
set -euo pipefail

ORIGINAL_PWD=$PWD
KEEP=0

usage() {
	cat <<'EOF'
Usage: bash scripts/e2e-player.sh [--keep]

  --keep   keep /tmp/t36e (logs, fixture, torrent) for inspection
EOF
}

for argument in "$@"; do
	case "$argument" in
	--keep) KEEP=1 ;;
	-h | --help) usage; exit 0 ;;
	*) printf 'E2E: FAIL args (unknown argument: %s)\n' "$argument" >&2; usage >&2; exit 1 ;;
	esac
done

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)

STACK_SRC=${STACK_SRC:-$REPO_ROOT/../media-stack}
PLAYER_SRC=${PLAYER_SRC:-$REPO_ROOT/../torrent-play-poc}
ROOT=${T36E_ROOT:-/tmp/t36e}
PREFIX=t36e-
PROJECT=t36e
PLAYER_SOURCE_IMAGE=${PLAYER_SOURCE_IMAGE:-torrent-play-poc-app:latest}
# The reference the media-stack compose interpolates (repo:tag). Default is a LOCAL
# repository on purpose: the harness re-tags the checkout image under it, and a local
# alias must never be created under `ghcr.io/…` — that would shadow a published tag and
# make the next `docker pull` of the same version a no-op.
PLAYER_IMAGE=${PLAYER_IMAGE:-liveplay}
PLAYER_VERSION=${PLAYER_VERSION:-0.1.0}
PLAYER_REF="${PLAYER_IMAGE}:${PLAYER_VERSION}"
export PLAYER_IMAGE PLAYER_VERSION
TRANSLATOR_IMAGE=${TRANSLATOR_IMAGE:-translator:latest}
TRANSLATOR_CUES_IMAGE=${TRANSLATOR_CUES_IMAGE:-t36e-translator:cues}
SEEDER_IMAGE=${SEEDER_IMAGE:-lscr.io/linuxserver/transmission:latest}
DOWN_LIMIT_KB=${DOWN_LIMIT_KB:-300}
TRACKER_PORT=16969
PEER_PORT=51413

for v in STACK_SRC PLAYER_SRC; do
	case "${!v}" in
	/*) ;;
	*) printf -v "$v" '%s' "$(cd "$ORIGINAL_PWD" && cd "${!v}" 2>/dev/null && pwd || printf '%s' "${!v}")" ;;
	esac
done

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
step=0
ok() { printf 'ok: %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
next() { step=$((step + 1)); note "[$step] $*"; }

fail() { # fail <passo> <motivo>
	printf 'E2E: FAIL %s (%s)\n' "$1" "$2" >&2
	exit 1
}

need() {
	command -v "$1" >/dev/null 2>&1 || fail preflight "falta o comando '$1' no host"
}

api() { # api <metodo> <caminho> [corpo]
	local method=$1 path=$2 body=${3:-}
	if [ -n "$body" ]; then
		curl -sS --max-time 60 -X "$method" -H "X-Player-Token: $PLAYER_TOKEN" \
			-H 'Content-Type: application/json' --data "$body" "$PLAYER_URL$path"
	else
		curl -sS --max-time 60 -X "$method" -H "X-Player-Token: $PLAYER_TOKEN" "$PLAYER_URL$path"
	fi
}

fetch() { # fetch <url-path> <arquivo-de-saída> -> imprime o status HTTP
	curl -sS --max-time 120 -o "$2" -w '%{http_code}' -H "X-Player-Token: $PLAYER_TOKEN" "$PLAYER_URL$1"
}

json_get() { # json_get <arquivo> <expressão-python-com-d>
	python3 - "$1" <<-PY
	import json, sys
	raw = open(sys.argv[1]).read()
	d = json.loads(raw) if raw.strip() else {}
	print($2)
	PY
}

wait_until() { # wait_until <segundos> <descrição> <comando...>
	local deadline=$((SECONDS + $1)) desc=$2
	shift 2
	while :; do
		if "$@" >/dev/null 2>&1; then return 0; fi
		[ "$SECONDS" -ge "$deadline" ] && return 1
		sleep 2
	done
}

cleanup() {
	local rc=$?
	trap - EXIT INT TERM
	set +e
	# os containers avulsos (tracker/seeder) estão na rede do projeto: saem ANTES
	# do `compose down`, senão o compose não consegue remover a rede e ela fica.
	docker ps -aq --filter "name=^/${PREFIX}" 2>/dev/null | xargs -r docker rm -f >/dev/null 2>&1
	if [ -n "${ROOT:-}" ] && [ -f "$ROOT/.env" ] && [ -d "$ROOT" ]; then
		(cd "$ROOT" && docker compose down -v --remove-orphans >/dev/null 2>&1)
	fi
	docker network rm "${PROJECT}_media_net" >/dev/null 2>&1
	docker volume rm "${PROJECT}_player-hls" >/dev/null 2>&1
	if [ "$KEEP" = "0" ]; then
		purge_root
	else
		printf '\nstack preservado em %s (--keep)\n' "$ROOT"
	fi
	exit "$rc"
}

# O seeder roda transmission-daemon, que cria torrents/resume no config dir: se
# ele rodar como root (default da imagem), o `rm -rf` do host falha com EACCES.
# O purge apaga de dentro de um container (root) para não depender do dono.
purge_root() {
	[ -d "$ROOT" ] || return 0
	docker run --rm -v "$ROOT:/w" --entrypoint sh "$SEEDER_IMAGE" \
		-c 'rm -rf /w/* /w/.[!.]* /w/..?* 2>/dev/null || true' >/dev/null 2>&1
	rm -rf "$ROOT" 2>/dev/null
	[ -d "$ROOT" ] && printf 'AVISO: sobrou %s (apague com docker run --rm -v %s:/w ...)\n' "$ROOT" "$ROOT"
	return 0
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------------------
# 0. preflight
# ---------------------------------------------------------------------------
need docker
need python3
need curl
need ffmpeg
need ffprobe

[ -f "$STACK_SRC/docker-compose.player.yml" ] ||
	fail preflight "media-stack não encontrado em $STACK_SRC (use STACK_SRC=...)"
[ -f "$STACK_SRC/setup.sh" ] || fail preflight "falta $STACK_SRC/setup.sh"

docker image inspect "$PLAYER_SOURCE_IMAGE" >/dev/null 2>&1 ||
	fail preflight "imagem do player ausente: $PLAYER_SOURCE_IMAGE (construa antes; o script não builda)"
docker image inspect "$TRANSLATOR_IMAGE" >/dev/null 2>&1 ||
	fail preflight "imagem do translator ausente: $TRANSLATOR_IMAGE"
docker image inspect "$SEEDER_IMAGE" >/dev/null 2>&1 ||
	fail preflight "imagem do seeder ausente: $SEEDER_IMAGE"

if docker ps --format '{{.Names}}' | grep -qx "${PREFIX}player"; then
	note "containers ${PREFIX}* de uma rodada anterior: serão recriados"
fi

# limpa qualquer sobra da rodada anterior ANTES de clonar (idempotência)
if [ -d "$ROOT" ] && [ -f "$ROOT/.env" ]; then
	(cd "$ROOT" && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
fi
docker ps -aq --filter "name=^/${PREFIX}" 2>/dev/null | xargs -r docker rm -f >/dev/null 2>&1 || true

printf '== T36 · E2E do player (frente E) ==\n'
note "repo        : $REPO_ROOT"
note "media-stack : $STACK_SRC"
note "player      : $PLAYER_SRC -> $PLAYER_SOURCE_IMAGE, servido como $PLAYER_REF"
note "stack       : $ROOT (projeto compose $PROJECT, containers ${PREFIX}*)"
echo

# ---------------------------------------------------------------------------
# 1. clone descartável + setup (mesmo caminho do stack de produção)
# ---------------------------------------------------------------------------
next "clone descartável do media-stack em $ROOT"
purge_root
cp -a "$STACK_SRC" "$ROOT"
rm -f "$ROOT/.env"
mkdir -p "$ROOT/downloads" "$ROOT/animes" "$ROOT/fixture"

next "setup.sh com PLAYER=1 PTBR_SUBS=1 (gera .env e o COMPOSE_FILE do player)"
(cd "$ROOT" && STACK=plex HUB=1 PTBR_SUBS=1 PLAYER=1 MDNS=0 DNS=0 PROXY=0 ANIME=0 \
	NAME_PREFIX="$PREFIX" COMPOSE_PROJECT_NAME="$PROJECT" \
	PLEX_PORT=13240 NGINX_HTTP_PORT=18080 NGINX_ALT_PORT=18081 \
	./setup.sh --no-up --yes >"$ROOT/setup.log" 2>&1) ||
	fail setup "setup.sh falhou (veja $ROOT/setup.log)"
grep -q '^PLAYER_TOKEN=..*' "$ROOT/.env" || fail setup "setup.sh não gerou PLAYER_TOKEN no .env"
PLAYER_TOKEN=$(sed -n 's/^PLAYER_TOKEN=//p' "$ROOT/.env" | head -1)
ok "setup.sh gravou .env, PLAYER_TOKEN (${#PLAYER_TOKEN} chars) e o COMPOSE_FILE com o overlay do player"

# O player lê /downloads enquanto baixa, mas o template do transmission manda o
# parcial para /downloads/incomplete: com incomplete-dir ligado o player só vê o
# arquivo depois de 100%. O setup já emite esse aviso; aqui a decisão é explícita
# (só no clone descartável).
next "transmission do clone: parcial em /downloads + downlimit ${DOWN_LIMIT_KB} kB/s"
python3 - "$ROOT/transmission/config/settings.json" "$DOWN_LIMIT_KB" <<'PY'
import json, sys
path, limit = sys.argv[1], int(sys.argv[2])
cfg = json.load(open(path))
cfg["incomplete-dir-enabled"] = False
cfg["speed-limit-down"] = limit
cfg["speed-limit-down-enabled"] = True
json.dump(cfg, open(path, "w"), indent=2)
print("    incomplete-dir-enabled=False speed-limit-down=%d" % limit)
PY

# ---------------------------------------------------------------------------
# 2. imagens: a referência versionada do player (tag) e translator com /cues
# ---------------------------------------------------------------------------
next "marcar a imagem local do player com a referência que o compose interpola ($PLAYER_REF)"
# O compose do media-stack usa `${PLAYER_IMAGE}:${PLAYER_VERSION}`. O harness não
# puxa nem builda: ele re-marca a imagem local do checkout (PLAYER_SOURCE_IMAGE)
# com essa referência, sempre (a imagem de origem pode ter sido reconstruída
# desde a última rodada). Só existe nesta máquina; não sombreia o registro.
docker tag "$PLAYER_SOURCE_IMAGE" "$PLAYER_REF"
ok "$PLAYER_REF <- $PLAYER_SOURCE_IMAGE"

next "imagem do translator COM POST /cues"
# `translator:latest` no host foi construída antes do /cues existir (o app.py do
# repo já tem a rota; a imagem de 09/11 responde {"error":"route desconhecida"} em
# /cues). A regra do E2E é não reconstruir `translator:latest`, então a MESMA
# Dockerfile é construída numa tag local; o cache deixa isso em ~30 s.
if docker image inspect "$TRANSLATOR_CUES_IMAGE" >/dev/null 2>&1; then
	ok "$TRANSLATOR_CUES_IMAGE já existe (nada é reconstruído)"
else
	(cd "$ROOT" && docker build -f translator/Dockerfile -t "$TRANSLATOR_CUES_IMAGE" . \
		>"$ROOT/translator-build.log" 2>&1) ||
		fail translator-build "docker build falhou (veja $ROOT/translator-build.log)"
	ok "$TRANSLATOR_CUES_IMAGE construída da Dockerfile do repo (cache)"
fi

cat >"$ROOT/docker-compose.t36e-override.yml" <<'YAML'
# Override do clone descartável: usa a tag local do translator (com /cues) sem
# build e sem tocar em `translator:latest`. Não existe no repo.
services:
  translator:
    image: t36e-translator:cues
    build: !reset null
YAML

# ---------------------------------------------------------------------------
# 3. sobe transmission + translator + player (sem nginx, hub, plex, sonarr)
# ---------------------------------------------------------------------------
next "docker compose up -d transmission translator player"
export PLAYER_TRANSMISSION_URL="http://transmission:9091/transmission/rpc"
(cd "$ROOT" && docker compose \
	-f docker-compose.yml \
	-f docker-compose.translator.yml \
	-f docker-compose.player.yml \
	-f docker-compose.t36e-override.yml \
	up -d transmission translator player >"$ROOT/compose-up.log" 2>&1) ||
	fail compose-up "up falhou (veja $ROOT/compose-up.log)"

health() { # health <container> -> status ("healthy"/"starting"/...)
	docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1" 2>/dev/null || echo gone
}
is_healthy() { [ "$(health "$1")" = "healthy" ]; }
transmission_rpc_ok() { docker exec "$1" transmission-remote 127.0.0.1:9091 -l >/dev/null 2>&1; }

for name in "${PREFIX}translator" "${PREFIX}player"; do
	wait_until 180 "$name healthy" is_healthy "$name" ||
		fail compose-up "$name não ficou healthy em 180 s ($(health "$name"))"
done
wait_until 60 "transmission RPC" transmission_rpc_ok "${PREFIX}transmission" ||
	fail compose-up "transmission RPC não respondeu em 60 s"

PLAYER_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${PREFIX}player")
TRANSLATOR_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${PREFIX}translator")
NETWORK="${PROJECT}_media_net"
PLAYER_URL="http://$PLAYER_IP:8080"
ok "stack no ar: player=$PLAYER_IP translator=$TRANSLATOR_IP rede=$NETWORK"

SESSION=$(api GET /api/session)
printf '%s' "$SESSION" >"$ROOT/session.json"
[ "$(json_get "$ROOT/session.json" 'd.get("translator_mode")')" = "http" ] ||
	fail session "player não está em TRANSLATOR_MODE=http: $SESSION"
NOAUTH_CODE=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$PLAYER_URL/api/torrents")
[ "$NOAUTH_CODE" = "401" ] ||
	fail session "player aceitou /api/torrents sem X-Player-Token (HTTP $NOAUTH_CODE, esperado 401)"
ok "GET /api/session -> translator_mode=http; /api/* sem token responde 401"

# ---------------------------------------------------------------------------
# 4. fixture: BBB (CC-BY) + a .en.srt do torrent público, remuxados p/ MKV
# ---------------------------------------------------------------------------
next "fixture MKV: Big Buck Bunny + faixa EN (sem faixa PT)"
SRC_DIR="$PLAYER_SRC/data/downloads/Big Buck Bunny"
SRC_MP4="$ROOT/fixture/bbb-src.mp4"
SRC_SRT="$ROOT/fixture/bbb-src.en.srt"

if [ -f "$SRC_DIR/Big Buck Bunny.mp4" ]; then
	cp "$SRC_DIR/Big Buck Bunny.mp4" "$SRC_MP4"
	ok "vídeo reaproveitado do torrent público do BBB: $SRC_DIR/Big Buck Bunny.mp4"
else
	curl -fsSL --max-time 900 -o "$SRC_MP4" \
		"https://download.blender.org/peach/bigbuckbunny_movies/big_buck_bunny_1080p_h264.mov" ||
		fail fixture "não achei o MP4 local e o download do mirror da Blender falhou"
	ok "vídeo baixado do mirror da Blender Foundation"
fi

if [ -f "$SRC_DIR/Big Buck Bunny.en.srt" ]; then
	cp "$SRC_DIR/Big Buck Bunny.en.srt" "$SRC_SRT"
else
	# mesma faixa que o torrent público do BBB carrega ao lado do MP4
	cat >"$SRC_SRT" <<'SRT'
1 
00:00:02,000 --> 00:00:05,000
Big Buck Bunny
The Movie

1 
00:00:45,000 --> 00:00:59,000
Hello, there...
I'm Big Buck Bunny
SRT
fi

FIXTURE="$ROOT/fixture/bbb-en.mkv"
ffmpeg -y -hide_banner -loglevel error -i "$SRC_MP4" -i "$SRC_SRT" \
	-map 0:v -map 0:a -map 1:s -c copy -c:s srt \
	-metadata:s:s:0 language=eng -metadata:s:s:0 title=English \
	-metadata title="Big Buck Bunny (CC-BY 3.0, Blender Foundation)" \
	"$FIXTURE" || fail fixture "ffmpeg falhou ao remuxar o fixture"

SUBS_JSON=$(ffprobe -v error -select_streams s -show_entries stream=index,codec_name:stream_tags=language -of json "$FIXTURE")
printf '%s' "$SUBS_JSON" >"$ROOT/fixture/subs.json"
SUB_COUNT=$(json_get "$ROOT/fixture/subs.json" 'len(d.get("streams") or [])')
SUB_LANG=$(json_get "$ROOT/fixture/subs.json" '(d.get("streams") or [{}])[0].get("tags",{}).get("language","")')
[ "$SUB_COUNT" = "1" ] && [ "$SUB_LANG" = "eng" ] ||
	fail fixture "fixture com $SUB_COUNT faixa(s) de legenda (lang=$SUB_LANG); esperado 1 eng"
ok "fixture: $(basename "$FIXTURE") $(stat -c %s "$FIXTURE") bytes, 1 faixa de legenda (eng), nenhuma em português"

# ---------------------------------------------------------------------------
# 5. tracker mínimo + .torrent + seeder (mesma rede do stack)
# ---------------------------------------------------------------------------
next "tracker HTTP mínimo e .torrent do fixture"
cat >"$ROOT/tracker.py" <<'PY'
"""Tracker BEP 3 mínimo: só apresenta um peer ao outro (ver comentário do e2e-player.sh)."""
import sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote_to_bytes

PEERS = {}
LOCK = threading.Lock()


def bencode(o):
    if isinstance(o, bool):
        o = int(o)
    if isinstance(o, int):
        return b"i%de" % o
    if isinstance(o, str):
        o = o.encode()
    if isinstance(o, (bytes, bytearray)):
        return b"%d:%s" % (len(o), bytes(o))
    if isinstance(o, list):
        return b"l" + b"".join(bencode(i) for i in o) + b"e"
    if isinstance(o, dict):
        return b"d" + b"".join(bencode(k) + bencode(v) for k, v in sorted(o.items())) + b"e"
    raise TypeError(type(o))


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if "/announce" not in path:
            return self.send_error(404)
        p = {}
        for chunk in query.split("&"):
            k, _, v = chunk.partition("=")
            p[k] = unquote_to_bytes(v)
        ih = p.get("info_hash", b"")
        if len(ih) != 20:
            return self.send_error(400)
        try:
            port = int(p.get("port", b"0"))
        except ValueError:
            return self.send_error(400)
        event = p.get("event", b"").decode()
        ip = self.client_address[0]
        with LOCK:
            table = PEERS.setdefault(ih, {})
            if event == "stopped":
                table.pop(ip, None)
            else:
                table[ip] = port
            peers = [{"ip": k, "port": v} for k, v in table.items() if k != ip]
        body = bencode({"interval": 20, "min interval": 10, "complete": int(bool(peers)),
                        "incomplete": len(peers), "peers": peers})
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1]) if len(sys.argv) > 1 else 16969), H).serve_forever()
PY

docker run -d --name "${PREFIX}tracker" --network "$NETWORK" \
	--entrypoint python3 -v "$ROOT/tracker.py:/tracker.py:ro" \
	"$TRANSLATOR_CUES_IMAGE" /tracker.py "$TRACKER_PORT" >/dev/null
tracker_up() {
	docker exec "${PREFIX}tracker" python3 -c \
		"import urllib.request;urllib.request.urlopen('http://127.0.0.1:${TRACKER_PORT}/announce?info_hash=%s&port=1' % ('a'*20), timeout=3).read()" >/dev/null 2>&1
}
wait_until 30 "tracker" tracker_up || fail tracker "tracker não respondeu em 30 s"

docker run --rm -w /data --entrypoint transmission-create -v "$ROOT/fixture:/data" \
	"$SEEDER_IMAGE" \
	-t "http://${PREFIX}tracker:${TRACKER_PORT}/announce" -o bbb-en.torrent bbb-en.mkv >/dev/null ||
	fail torrent "transmission-create falhou"
TORRENT_SHOW=$(docker run --rm --entrypoint transmission-show -v "$ROOT/fixture:/data" \
	"$SEEDER_IMAGE" /data/bbb-en.torrent)
INFO_HASH=$(printf '%s\n' "$TORRENT_SHOW" | sed -n 's/^ *Hash v1: *//p' | head -1)
[ -n "$INFO_HASH" ] || fail torrent "não achei o infohash em transmission-show"
printf '%s' "$TORRENT_SHOW" >"$ROOT/fixture/torrent-show.txt"
ok "torrent público (sem -p) $INFO_HASH, $(dirname "$FIXTURE")/bbb-en.mkv"

next "seeder: segundo Transmission na rede do stack, arquivo completo"
# --entrypoint transmission-daemon (e não o init do linuxserver) porque o init do
# s6 reescreve /config/settings.json a cada start, e aí download-dir volta para
# /downloads/complete e o arquivo do fixture nunca é encontrado.
# --user id -u:id -g: o daemon grava torrents/resume no /config; rodando como
# root esses arquivos ficariam impossíveis de apagar pelo usuário do host.
mkdir -p "$ROOT/seeder-config"
docker run -d --name "${PREFIX}seeder" --network "$NETWORK" \
	--user "$(id -u):$(id -g)" \
	-v "$ROOT/fixture:/downloads" -v "$ROOT/seeder-config:/config" \
	--entrypoint transmission-daemon "$SEEDER_IMAGE" \
	-g /config -w /downloads -P "$PEER_PORT" -r 0.0.0.0 -T -O -Y -f >/dev/null
wait_until 60 "seeder RPC" transmission_rpc_ok "${PREFIX}seeder" ||
	fail seeder "transmission do seeder não respondeu em 60 s"
docker exec "${PREFIX}seeder" transmission-remote 127.0.0.1:9091 -a /downloads/bbb-en.torrent >/dev/null
docker exec "${PREFIX}seeder" transmission-remote 127.0.0.1:9091 -t 1 --verify >/dev/null 2>&1 || true
seeder_complete() { docker exec "${PREFIX}seeder" transmission-remote 127.0.0.1:9091 -l 2>/dev/null | grep -q ' 100%'; }
wait_until 120 "seeder 100%" seeder_complete ||
	fail seeder "o seeder não chegou a 100% em 120 s ($(docker exec "${PREFIX}seeder" transmission-remote 127.0.0.1:9091 -l 2>&1 | sed -n 2p))"
ok "seeder em 100% ($(docker exec "${PREFIX}seeder" transmission-remote 127.0.0.1:9091 -l | sed -n 2p | awk '{print $3, $4}'))"

# ---------------------------------------------------------------------------
# 6. o player adiciona o magnet e baixa com banda limitada
# ---------------------------------------------------------------------------
next "POST /api/torrents com o magnet + downlimit ${DOWN_LIMIT_KB} kB/s"
MAGNET="magnet:?xt=urn:btih:${INFO_HASH}&dn=bbb-en.mkv&tr=http%3A%2F%2F${PREFIX}tracker%3A${TRACKER_PORT}%2Fannounce"
printf '%s' "$(python3 -c 'import json,sys;print(json.dumps({"magnet":sys.argv[1]}))' "$MAGNET")" >"$ROOT/magnet.json"
api POST /api/torrents "$(cat "$ROOT/magnet.json")" >"$ROOT/post.json"
POSTED_HASH=$(json_get "$ROOT/post.json" 'd.get("hash","")')
[ "$POSTED_HASH" = "$INFO_HASH" ] || fail add-torrent "player devolveu hash '$POSTED_HASH' (esperado $INFO_HASH)"
docker exec "${PREFIX}transmission" transmission-remote 127.0.0.1:9091 --downlimit "$DOWN_LIMIT_KB" >/dev/null
ok "magnet aceito: $POSTED_HASH (downlimit ${DOWN_LIMIT_KB} kB/s aplicado)"

torrents_json() { api GET /api/torrents >"$ROOT/torrents.json"; }
pct() { json_get "$ROOT/torrents.json" '(d["torrents"][0]["percentDone"] if d.get("torrents") else 0)'; }
files() { json_get "$ROOT/torrents.json" '(len(d["torrents"][0].get("files") or []) if d.get("torrents") else 0)'; }

has_metadata() {
	curl -sS --max-time 15 -H "X-Player-Token: $PLAYER_TOKEN" "$PLAYER_URL/api/torrents" |
		python3 -c 'import json,sys;d=json.load(sys.stdin).get("torrents") or [];sys.exit(0 if d and (d[0].get("files") or []) else 1)' 2>/dev/null
}
has_subtitle_track() {
	curl -sS --max-time 20 -H "X-Player-Token: $PLAYER_TOKEN" \
		"$PLAYER_URL/api/torrents/$INFO_HASH/0/subtitle-info" >"$ROOT/subtitle-info.json" 2>/dev/null || return 1
	python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));sys.exit(0 if d.get("tracks") else 1)' "$ROOT/subtitle-info.json" 2>/dev/null
}
playlist_ready() {
	curl -sS --max-time 15 -H "X-Player-Token: $PLAYER_TOKEN" \
		"$PLAYER_URL/hls/$INFO_HASH/0/index.m3u8" 2>/dev/null | grep -q '^#EXTINF'
}
pt_playlist_ready() {
	curl -sS --max-time 15 -H "X-Player-Token: $PLAYER_TOKEN" \
		"$PLAYER_URL/hls/$INFO_HASH/0/index_vtt_pt.m3u8" 2>/dev/null | grep -q 'vtt00000.pt.vtt'
}
translator_saw_cues() {
	docker logs "${PREFIX}translator" 2>&1 | grep -q 'POST /cues HTTP/1.1" 200'
}

# metadados (BEP 9) + primeiras peças: sem arquivo o subtitle-info responde 404
wait_until 120 "metadados do magnet" has_metadata ||
	fail magnet "metadados do magnet não chegaram em 120 s ($(api GET /api/torrents | head -c 200))"
torrents_json
ok "metadados recebidos: $(files) arquivo(s), percentDone=$(pct)"

# O probe de legenda do player (ffprobe no arquivo parcial) só é confiável depois
# que o header do MKV está de fato no disco: rodando cedo demais ele pode fechar
# com "nenhuma faixa" e ESSE resultado fica em cache (uma lista vazia é cacheada
# como sucesso). O download é sequencial, então 2% já cobre header + primeiros
# clusters.
downloaded_enough() {
	curl -sS --max-time 15 -H "X-Player-Token: $PLAYER_TOKEN" "$PLAYER_URL/api/torrents" |
		python3 -c 'import json,sys;d=json.load(sys.stdin).get("torrents") or []
t=d[0] if d else {}
sys.exit(0 if float(t.get("percentDone") or 0) >= 0.02 else 1)' 2>/dev/null
}
wait_until 240 "2% baixados" downloaded_enough ||
	fail magnet "o arquivo não chegou a 2% em 240 s ($(api GET /api/torrents | head -c 200))"
torrents_json
ok "arquivo parcial em $(python3 -c "print('%.2f%%' % (float('$(pct)')*100))") (download em curso)"

if ! wait_until 180 "subtitle-info com faixa" has_subtitle_track; then
	# Um probe que fechou cedo (header ainda incompleto) deixa `tracks: []` em
	# cache no processo do player; o restart é o único jeito de re-provar.
	note "sem faixa ainda ($(cat "$ROOT/subtitle-info.json" 2>/dev/null)); reiniciando o player para descartar o probe em cache"
	docker restart "${PREFIX}player" >/dev/null
	wait_until 120 "player healthy" is_healthy "${PREFIX}player" ||
		fail subtitle-info "player não voltou healthy depois do restart"
	PLAYER_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${PREFIX}player")
	PLAYER_URL="http://$PLAYER_IP:8080"
	wait_until 120 "subtitle-info com faixa" has_subtitle_track ||
		fail subtitle-info "subtitle-info não listou faixa depois do restart ($(cat "$ROOT/subtitle-info.json" 2>/dev/null))"
fi
ok "subtitle-info: $(cat "$ROOT/subtitle-info.json")"

[ "$(json_get "$ROOT/subtitle-info.json" 'd.get("ptbr")')" = "False" ] ||
	fail subtitle-info "ptbr deveria ser false: $(cat "$ROOT/subtitle-info.json")"
[ "$(json_get "$ROOT/subtitle-info.json" 'd.get("source")')" = "embedded" ] ||
	fail subtitle-info "source deveria ser embedded: $(cat "$ROOT/subtitle-info.json")"
[ "$(json_get "$ROOT/subtitle-info.json" 'any(t.get("lang")=="eng" and t.get("text") for t in d.get("tracks") or [])')" = "True" ] ||
	fail subtitle-info "nenhuma faixa eng de texto: $(cat "$ROOT/subtitle-info.json")"
ok "ptbr=false com faixa eng/embedded — é o estado que a tradução ao vivo precisa"

# ---------------------------------------------------------------------------
# 7. HLS do arquivo PARCIAL
# ---------------------------------------------------------------------------
next "GET /hls/{hash}/0/index.m3u8 do arquivo parcial"
PLAYLIST="$ROOT/index.m3u8"
wait_until 120 "playlist com segmento" playlist_ready ||
	fail hls "playlist sem #EXTINF em 120 s"
fetch "/hls/$INFO_HASH/0/index.m3u8" "$PLAYLIST" >"$ROOT/playlist.code"
SEG=$(grep -v '^#' "$PLAYLIST" | tr -d '\r' | grep -v '^[[:space:]]*$' | head -1)
[ -n "$SEG" ] || fail hls "playlist sem segmento"
SEG_CODE=$(fetch "/hls/$INFO_HASH/0/$SEG" "$ROOT/$SEG")
SEG_SIZE=$(stat -c %s "$ROOT/$SEG" 2>/dev/null || echo 0)
[ "$SEG_CODE" = "200" ] && [ "$SEG_SIZE" -gt 0 ] || fail hls "segmento $SEG: HTTP $SEG_CODE, $SEG_SIZE bytes"
SEGS=$(grep -c '^#EXTINF' "$PLAYLIST" || true)
ok "playlist: $SEGS segmento(s); $SEG = HTTP $SEG_CODE, $SEG_SIZE bytes (fMP4 do parcial)"

# ---------------------------------------------------------------------------
# 8. POST /translate e a rendição PT
# ---------------------------------------------------------------------------
next "POST /api/torrents/{hash}/0/translate"
api POST "/api/torrents/$INFO_HASH/0/translate" >"$ROOT/translate.json"
[ "$(json_get "$ROOT/translate.json" 'd.get("enabled")')" = "True" ] ||
	fail translate "translate não habilitou: $(cat "$ROOT/translate.json")"
[ "$(json_get "$ROOT/translate.json" 'd.get("playlist")')" = "index_vtt_pt.m3u8" ] ||
	fail translate "playlist inesperada: $(cat "$ROOT/translate.json")"
ok "translate: $(cat "$ROOT/translate.json")"

fetch "/hls/$INFO_HASH/0/master.m3u8" "$ROOT/master.m3u8" >/dev/null
grep -q 'NAME="Português (auto)".*URI="index_vtt_pt.m3u8"' "$ROOT/master.m3u8" ||
	fail translate "master.m3u8 sem a rendição PT: $(cat "$ROOT/master.m3u8")"
ok "master.m3u8 anuncia $(grep -c 'TYPE=SUBTITLES' "$ROOT/master.m3u8") rendições, incluindo 'Português (auto)'"

next "index_vtt_pt.m3u8 + vtt00000.pt.vtt (texto em português)"
wait_until 120 "playlist PT com segmento" pt_playlist_ready ||
	fail vtt "index_vtt_pt.m3u8 sem vtt00000.pt.vtt em 120 s"
fetch "/hls/$INFO_HASH/0/index_vtt_pt.m3u8" "$ROOT/index_vtt_pt.m3u8" >/dev/null
PT_CODE=$(fetch "/hls/$INFO_HASH/0/vtt00000.pt.vtt" "$ROOT/vtt00000.pt.vtt")
EN_CODE=$(fetch "/hls/$INFO_HASH/0/vtt00000.vtt" "$ROOT/vtt00000.vtt")
[ "$PT_CODE" = "200" ] || fail vtt "vtt00000.pt.vtt -> HTTP $PT_CODE"
PT_TEXT=$(python3 - "$ROOT/vtt00000.pt.vtt" <<'PY'
import sys
lines = [l.strip() for l in open(sys.argv[1], encoding="utf-8").read().splitlines()]
print(" | ".join(l for l in lines if l and l != "WEBVTT" and "-->" not in l))
PY
)
EN_TEXT=$(python3 - "$ROOT/vtt00000.vtt" <<'PY'
import sys
lines = [l.strip() for l in open(sys.argv[1], encoding="utf-8").read().splitlines()]
print(" | ".join(l for l in lines if l and l != "WEBVTT" and "-->" not in l))
PY
)
[ -n "$PT_TEXT" ] || fail vtt "vtt00000.pt.vtt sem texto de cue"
[ "$PT_TEXT" != "$EN_TEXT" ] || fail vtt "cue PT idêntica à EN ('$PT_TEXT'): o translator não traduziu"
ok "cue PT: $PT_TEXT"
ok "cue EN: $EN_TEXT"

# o player não tem modelo: quem traduziu foi o translator, por POST /cues
wait_until 30 "POST /cues no translator" translator_saw_cues ||
	fail translator-http "o translator não registrou POST /cues 200 (player não chamou o /cues?)"
CUES_LINE=$(docker logs "${PREFIX}translator" 2>&1 | grep 'POST /cues' | tail -1)
ok "translator: $CUES_LINE"

# ---------------------------------------------------------------------------
# 9. percentDone no instante da prova (tem de ser < 1.0)
# ---------------------------------------------------------------------------
next "percentDone no momento em que a cue PT saiu"
torrents_json
python3 - "$ROOT/torrents.json" >"$ROOT/proof.json" <<'PY'
import json, sys
t = json.load(open(sys.argv[1]))["torrents"][0]
print(json.dumps({k: t[k] for k in ("hash", "name", "percentDone", "sizeWhenDone",
                                   "leftUntilDone", "peersConnected", "rateDownload",
                                   "sequentialDownload")}, indent=2))
PY
PD=$(json_get "$ROOT/proof.json" 'd["percentDone"]')
[ "$(python3 -c "import sys;sys.exit(0 if float(sys.argv[1]) < 1.0 else 1)" "$PD" && echo yes || echo no)" = "yes" ] ||
	fail partial "percentDone=$PD: o download terminou antes da prova (não é parcial)"
ok "percentDone=$PD ($(python3 -c "print('%.2f%%' % (float('$PD')*100))") de $(json_get "$ROOT/proof.json" 'd["sizeWhenDone"]') bytes) — ainda baixando, $(json_get "$ROOT/proof.json" 'd["peersConnected"]') peer(s)"

# ---------------------------------------------------------------------------
# relatório
# ---------------------------------------------------------------------------
echo
printf 'RESUMO\n'
printf '  magnet        : %s\n' "$MAGNET"
printf '  torrent       : %s (%s bytes, %s)\n' "$(json_get "$ROOT/proof.json" 'd["name"]')" \
	"$(json_get "$ROOT/proof.json" 'd["sizeWhenDone"]')" "$INFO_HASH"
printf '  subtitle-info : %s\n' "$(cat "$ROOT/subtitle-info.json")"
printf '  HLS           : %s segmento(s); %s %s bytes\n' "$SEGS" "$SEG" "$SEG_SIZE"
printf '  translate     : %s\n' "$(cat "$ROOT/translate.json")"
printf '  playlist PT   : %s\n' "$(tr '\n' ' ' <"$ROOT/index_vtt_pt.m3u8")"
printf '  cue EN        : %s\n' "$EN_TEXT"
printf '  cue PT        : %s\n' "$PT_TEXT"
printf '  rate/seq      : %s kB/s, sequentialDownload=%s\n' \
	"$(python3 -c "print(round($(json_get "$ROOT/proof.json" 'd["rateDownload"]')/1024))")" \
	"$(json_get "$ROOT/proof.json" 'd["sequentialDownload"]')"
printf '  percentDone   : %s\n' "$PD"
echo
printf 'E2E: PASS\n'
