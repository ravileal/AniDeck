Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 47 — `download.files-selected` carrega `season` no extend de pack

## Problema (medido por leitura da fiação, 2026-12-13)

O extend de grab vivo publica `download.files-selected` só com `{download_id, info_hash, episodes}` (`apps/api/src/queue/grab.extend.ts:68-76`). O executor (`transmission-select-files.sh` + lib `episode-files.sh`) já lê um `season` opcional e só casa `S<dd>E<ee>` da temporada pedida quando ele vem; sem season, `S02E01` satisfaz um pedido de episódio 1 da season 1 (e vice-versa). O tipo `DownloadEpisodesSelectedPayload` (`apps/api/src/queue/dto/grab.events.ts`) e o schema `contracts/hub/topics/download.files-selected.v1.schema.json` também não têm o campo.

## Contrato da mudança

1. `extendActiveGrab` publica `season: existing.season` no payload de `download.files-selected` (modo episodes). O endpoint manual por índices (`POST /queue/:id/files`, modo `files`) não muda.
2. `DownloadEpisodesSelectedPayload` ganha `season?: number` (opcional — compatível com publishers antigos).
3. O schema JSON do tópico aceita `season` inteiro ≥ 1 (seguir o estilo das constraints vizinhas do schema).

Nada muda no `download.queued` (contrato e `narrow_to_episodes` intactos) nem no executor.

## Owner paths (só estes)

- `apps/api/src/queue/grab.extend.ts`
- `apps/api/src/queue/dto/grab.events.ts`
- `contracts/hub/topics/download.files-selected.v1.schema.json`
- Specs do extend/grab que pinam o payload publicado (localizar via suíte existente)

## Ban-list (não tocar)

- `apps/api/src/queue/grab.payload.ts` e o payload de `download.queued`
- `queue.files.service.ts` (modo manual por índices)
- `packages/**`, executor/media-stack, importer

## Critério de aceite (antes/depois, asserção dupla)

- **P1:** extend sobre item com `season: 2` publica `download.files-selected` com `season: 2` no payload capturado (asserção positiva no campo; negativa: `episodes` continua só com os novos, sem os já conhecidos).
- **P2:** payload sem `season` continua válido no schema (compat retroativa pinada em teste, se houver harness de schema; senão, caso de unidade do tipo/payload).
- **P3:** suítes focadas de grab/extend verdes e `nx test api` verde ao final (gestor roda o gate).

## Prova exigida no retorno

Arquivos tocados + contagens exatas das specs focadas (antes/depois se mudar teste existente) e qualquer desvio encontrado (ex.: schema com `additionalProperties: false` exigindo ajuste extra).
