# T36 — Player integrado (liveplay) no anime-tracker

Status: proposta para aprovação. Nada implementado ainda.

## Objetivo

Assistir um episódio **enquanto ele baixa**, dentro do anime-tracker, com legenda PT-BR decidida no play:

1. Se o episódio **já tem** legenda PT-BR (faixa embutida ou tradução já feita) → serve essa legenda.
2. Se **não tem** e o usuário **dá play** → traduz **ao vivo** (Argos en→pt-BR no próprio player) e, em
   paralelo, enfileira a tradução permanente no translator do stack.
3. Se **não tem** e o usuário **não dá play** → nada muda: tradução em background como hoje
   (`media.imported` → translator → faixa PT-BR injetada no MKV → `subtitle.status`).

Projeto do player: `~/projects/torrent-play-poc` (o "liveplay"): Python stdlib + ffmpeg + Argos/
CTranslate2, HLS do arquivo parcial, Legendas WebVTT e tradução live já existentes (`CONTRACT.md`).

## Não-objetivos

- Trocar o Plex/Jellyfin como player de biblioteca. O player é para **episódio em download** e para o
  "assistir agora" dentro do anime-tracker.
- Transcoder novo: o player já faz remux/transcode com `HLS_VIDEO_TRANSCODE=auto`.
- Mexer em `/opt/stacks/plex` (produção) durante a implementação.

## Arquitetura

```mermaid
flowchart LR
  subgraph AT[anime-tracker]
    WEB[web: botao Assistir]
    API[api: /playback]
    HUBE[(queue_item_translations)]
  end
  subgraph STACK[media-stack]
    TR[transmission]
    PL[player/liveplay]
    TRAD[translator]
    NGX[nginx ingress]
  end
  WEB -->|GET playback| API
  API -->|ffprobe/legendas| PL
  API --> HUBE
  API -->|stream_url + session| WEB
  WEB -->|iframe HLS| NGX --> PL
  PL -->|RPC + arquivo| TR
  TRAD -->|injeta faixa PT-BR| TR
  TRAD -->|subtitle.status| API
```

Decisão de legenda no `GET /playback`:
1. `player /subtitle-info` diz que existe faixa PT-BR → `state=ptbr`, serve a faixa embutida.
2. `queue_item_translations` do row diz `done` → `state=ptbr`.
3. senão → `state=live` (o player liga `SUB_TRANSLATE` só para essa sessão) **e** a api publica o
   pedido de tradução permanente (mesmo caminho do `media.imported`).

## Contratos congelados (workstream 0, antes dos paralelos)

### Endpoints da api
- `GET /api/v1/episodes/:id/playback` → `200`
  `{enabled, mode:"live"|"file", hash, file_index, title, hls_url, subtitle:{state:"ptbr"|"live"|"none", source:"embedded"|"translated"|"none"}}`
- `GET /api/v1/queue/:id/playback` → mesma forma, para item ainda baixando (usa `info_hash` + índice
  do arquivo escolhido no narrowing).
- `503` `{error:"player_disabled"}` quando `PLAYER_ENABLED=0`.

### Env
- media-stack: `PLAYER=0|1`, `PLAYER_PORT` (8099), `PLAYER_URL` (público, via ingress),
  `PLAYER_INTERNAL_URL=http://player:8080`, `PLAYER_TOKEN`, e `PLAYER_TRANSLATE=auto|off`.
  Com `PLAYER=1` o setup também força `rename-partial-files=false` e `incomplete-dir-enabled=false`
  no Transmission (o player precisa do nome final na pasta final).
- anime-tracker api: `PLAYER_ENABLED`, `PLAYER_INTERNAL_URL`, `PLAYER_URL`, `PLAYER_TOKEN`.
- liveplay: `PLAYER_TOKEN` (obrigatório quando `PLAYER_MODE=stack`; ausente = modo standalone atual),
  `ALLOWED_ORIGINS`, `SUB_TRANSLATE`, `PUBLIC_URL`. **Sem nenhuma delas o comportamento atual não muda.**

### liveplay (novos endpoints, aditivos)
- `GET /api/session?token=…` → valida o token e devolve `{ok, sub_translate, allowed_origins}`.
- `GET /api/torrents/{hash}/{index}/subtitle-info` → `{tracks:[{index,lang,title,text:true|false}],
  ptbr:true|false, source:"embedded"|"none"}` (mesma probe do segmenter).
- `POST /api/torrents/{hash}/{index}/translate` → liga a tradução live para (hash,index) e devolve
  `{enabled:true, playlist:"index_vtt_pt.m3u8"}`.

## Workstreams (paralelos, arquivos disjuntos)

| # | Frente | Dono dos arquivos | Entrega | Aceitação |
|---|---|---|---|---|
| 0 | Contrato | `docs/tasks/t36-player-integration.md`, `docs/contracts.md` | contratos acima escritos | revisão do usuário |
| A | liveplay | repo `torrent-play-poc`: `app/main.py`, `app/translate.py`, `CONTRACT.md`, `test/` | token/sessão, `subtitle-info`, `translate`, envs opcionais | `test/smoke.sh` + curl nos 3 endpoints; standalone intacto |
| B | api | `apps/api/src/player/**`, `app.module.ts`, `config/config.ts`, `docs/contracts.md` | `/playback` (2 rotas), decisão de legenda, testes | vitest do módulo + `gate.sh` |
| C | web | `apps/web/src/pages/**`, `api/types.ts`, `routes.tsx` | botão Assistir, modal com player, selo "PT-BR"/"ao vivo", estado desabilitado | vitest + validação em browser |
| D | infra | media-stack: `docker-compose.player.yml`, `setup.sh`, `.env.example`, `README.md`, nginx/mDNS | serviço `player` opt-in, mounts, rota, flags | clones limpos `PLAYER=0/1`, `docker compose config`, nginx `-t` |
| E | E2E | `scripts/e2e-player.sh`, doc de evidência | prova ponta a ponta | script verde 2× |

### Dependências e ordem de merge
`0` → (`A`, `D` em paralelo) → (`B`, `C` em paralelo) → `E`. `B` depende do contrato do `A`
(endpoints do player) e do `D` (envs); `C` depende do `B` (formato do `/playback`).

### Paralelismo físico
- Um `git worktree` por frente, branch `feat/live-player/<frente>`, todas com base em `feat/live-player`.
- Regra: cada agente só commita nos arquivos da sua frente; qualquer necessidade fora dela vira
  pedido no `docs/tasks/t36-player-integration.md` (seção "pedidos"), não edição cruzada.
- Merge: squash por frente na `feat/live-player`, gate (`pnpm -s test` + `scripts/gate.sh`) após cada
  merge; `e2e-player.sh` roda só no fim, na branch consolidada.

## Riscos e decisões abertas

1. **Nome do serviço**: `player` no compose, imagem construída do repo `torrent-play-poc`. Renomear o
   repo para `liveplay` depois é opcional e não bloqueia.
2. **Legenda PT-BR "ter"**: hoje o translator injeta a faixa no MKV depois do import; o player
   enxerga como faixa embutida. Episódio em download nunca tem faixa PT-BR → sempre `live`.
3. **Argos duplicado**: DECIDIDO — o player **não** carrega o modelo. Ele chama o translator por
   HTTP (`TRANSLATOR_MODE=http`, `TRANSLATOR_URL=http://translator:8080`), que ganha um endpoint
   `POST /cues` (texto → texto, sem arquivo) reaproveitando o mesmo modelo. `TRANSLATOR_MODE=local`
   continua existindo para o POC standalone. Consequência: `PLAYER=1` exige `PTBR_SUBS=1` (translator
   no stack); sem ele o player sobe em modo legenda original.
4. **Custo de CPU**: transcodificar HEVC em tempo real consome ~1 core enquanto o ep roda; é o mesmo
   comportamento já medido no POC.
5. **Segurança**: player não expõe nada sem `PLAYER_TOKEN`; ingress único (nginx) e nada de porta
   direta publicada além da do serviço no stack interno.
