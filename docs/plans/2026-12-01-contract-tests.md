# Plano — testes de contrato do anime-tracker dentro do media-stack

**Objetivo:** transformar cada fronteira do sistema (api↔web, api↔player, api↔hub, api↔serviços externos, api↔stack) de "documentada em prosa e testada de um lado só" em **contrato executável**, começando pelos três bugs reais que os inventários encontraram rodando código de produção.

**Branch:** `feat/contract-tests` (uma lane por fase; trabalho não vai direto na `main`).

**Base medida:** `main` em `342ce6d`, gate 5/5, 866 arquivos medidos, 0 duplicação, 0 ciclos.

---

## 1. Inventário medido (o que existe hoje)

| Superfície | Tamanho real | Cobertura hoje | Buraco |
|---|---|---|---|
| api ↔ web (HTTP) | 52 rotas, 61 DTOs, 50 espelhos no web | `contract-drift` em modo relatório (72 achados, **6 reais**); ~24 rotas com supertest | nenhuma verificação entre o que a api **envia** e o que o web **parseia** |
| api ↔ player | 9 chamadas da api, 20+ rotas no player | `check-player-contract.sh` lê **só** `/api/health` | `PLAYER_CONTRACT_MIN=1` nunca falha; nenhum shape de endpoint; 403 vira "player caiu" |
| api ↔ hub | 13 tópicos (10 com consumidor real) | cada lado testa o envelope que ele mesmo escreveu | nada compara api ↔ hub ↔ executor; `hash` vs `info_hash` documentado errado |
| Serviços externos | Nyaa RSS+browse+view, TokyoTosho, AniList, Transmission | fixtures congeladas de 3 de 6 superfícies | nenhum teste falha quando o upstream muda; `probe-indexers.sh` imprime `infohash=0` e dá PASS |
| Runtime/stack | 28 migrações, 12 tabelas, 27 env vars, 6 serviços | migrações reais + repositórios rodam em DB temporário | naming da biblioteca, env de deploy e healthchecks não têm contrato |

---

## 2. Fase 0 — os bugs que o inventário encontrou (corrigir antes de medir)

Cada item abaixo é um defeito **vivo**, não uma hipótese. Todos já têm o mecanismo identificado com arquivo e linha.

| # | Defeito | Efeito para o usuário | Onde |
|---|---|---|---|
| 0.1 | `swapReason()` não conhece `healthy`, `complete`, `stopped` | modal de histórico de swap mostra erro 502 `invalid_payload` em vez da cadeia | `apps/web/src/api/swaps/parse.ts:27-33,87-93` |
| 0.2 | api **omite** `progress` e `status:'translating'`; web testa `!== null` | hover imprime `… · undefined%` | `apps/web/src/api/queue.ts:249-273` |
| 0.3 | `QueueItemDto.removedEpisodes` sempre enviado, não declarado no web | linha com arquivo excluído continua parecendo importação completa | `apps/web/src/api/types/queue.ts:152-188` |
| 0.4 | `SeriesDTO` do web omite 4 campos sempre enviados | camada de TV contorna com `as unknown` e re-lê o wire | `apps/web/src/api/types/series.ts:10-53`, `tv/normalize.ts:76-87` |
| 0.5 | `subsLabel()` sem fallback | token novo do parser (`x265`, `ptbr+hardsub`) rende chip vazio | `apps/web/src/api/releases.ts:72-85` |
| 0.6 | player responde 403 `outside_library`; api mapeia tudo ≠404/503 para `player_unreachable` | montagem de biblioteca errada aparece como "player fora do ar" (502) | `apps/api/src/player/player.client.ts:123-129` |
| 0.7 | `PLAYER_CONTRACT_MIN` nunca é definido | player que sobe para contrato 2 removendo metade das rotas **passa** no gate | `scripts/check-player-contract.sh`, `infra/sandbox/.env` |
| 0.8 | import `in-place` (padrão em produção) grava o nome do torrent | Plex/Jellyfin não indexam: `[Erai-raws] Mono - 01 (...).mkv` sem `SxxExx`; lote em subpasta | `apps/api/src/importer/importer.service.ts:98`, `map.plan.ts:106` |

### Tarefas da fase 0

#### T0.1 — swap history aceita todo veredito de saúde

**Arquivos:** criar `apps/web/src/api/swaps/parse.test.ts`; alterar `apps/web/src/api/swaps/parse.ts`.

**Passo 1:** mover para o arquivo novo as asserções de `queue.test.ts:314-345` e adicionar os casos que faltam:
```ts
it.each(['healthy', 'complete', 'stopped', 'no_peers', 'idle', 'missing', 'no_candidate', 'manual'])(
  'aceita verdict %s sem lançar',
  (verdict) => {
    const parsed = parseQueueHistory(historyWith({ health: { verdict } }));
    expect(parsed.items[0]?.health?.verdict).not.toBeNull();
  },
);
```
**Passo 2:** rodar `cd apps/web && npx vitest run src/api/swaps/parse.test.ts` → **FAIL** em `healthy`.
**Passo 3:** em `parse.ts`, `swapReason` devolve `null` para valor desconhecido (não `throw`) e `parseQueueHistory` preserva o objeto `health` cru em `healthRaw` para telemetria.
**Passo 4:** rodar de novo → PASS.
**Passo 5:** `git commit -m "fix(web): accept every torrent-health verdict in the swap history"`.

#### T0.2 — `progress` ausente não vira texto

**Arquivos:** `apps/web/src/api/queue.ts:249-273`, `apps/web/src/api/queue.test.ts:127-138`.

**Passo 1:** mudar o fixture de `progress: null` para **omitir a chave** (é o que a api faz) e adicionar caso do `status:'translating'`.
**Passo 2:** rodar `npx vitest run src/api/queue.test.ts` → **FAIL** (`undefined%`).
**Passo 3:** trocar `progress !== null` por `typeof progress === 'number'`; remover a branch `translating` (não existe no contrato) e registrar em `docs/contracts.md` que a api nunca envia esse status.
**Passo 4:** PASS. **Passo 5:** commit `fix(web): never render a translation progress the api does not send`.

#### T0.3 — declarar e usar `removedEpisodes`

**Arquivos:** `apps/web/src/api/types/queue.ts`, `apps/web/src/pages/queue-screen/queueRowState.ts`, spec do row.

**Passo 1:** teste do row: `removedEpisodes: [2,3]` → estado `files_removed` com etiqueta própria.
**Passo 2:** FAIL. **Passo 3:** adicionar o campo ao tipo e o estado derivado (a api já envia; `docs/contracts.md:468-479` já promete).
**Passo 4:** PASS. **Passo 5:** commit `feat(web): show the removed-files state the api already reports`.

#### T0.4 — completar `SeriesDTO` (e parar de crescer o contorno)

**Arquivos:** `apps/web/src/api/types/series.ts`, `apps/web/src/api/types/contract.test-d.ts` (novo).

**Passo 1:** `expectTypeOf<SeriesDTO>().toMatchTypeOf<{ bannerImage: string | null; genres: string[]; studios: string[]; averageScore: number | null }>()`.
**Passo 2:** `npx vitest --typecheck run src/api/types` → **FAIL**.
**Passo 3:** adicionar os 4 campos opcionais no espelho; onde o TV já lê por `as unknown`, apontar para o tipo (um arquivo por commit).
**Passo 4:** PASS. **Passo 5:** commit `feat(web): mirror the series fields the api always sends`.

#### T0.5 — chip de release com fallback

**Arquivos:** `apps/web/src/api/releases.ts`, `apps/web/src/api/releases.test.ts`.
Token desconhecido → chip com o token capitalizado, nunca `''`. Teste falha antes, passa depois. Commit `fix(web): never render an empty release chip`.

#### T0.6 — 403 do player não é "player caiu"

**Arquivos:** `apps/api/src/player/player.client.ts`, `player.probes.ts`, specs; lado do player já tem o 403 em `test_local_library.py`.

**Passo 1:** teste no api: `jsonResponse({ status: 403, body: { error: 'outside_library' } })` → espera `PlayerRefusedError` e `reason: 'player_refused'`; hoje recebe `player_unreachable`.
**Passo 2:** FAIL. **Passo 3:** mapear 403 (e 409 do translate) para refused, preservando `error` e `path` numa nota (`player_refused:outside_library`).
**Passo 4:** PASS. **Passo 5:** commit `fix(api): report a refused library path instead of an outage`.

#### T0.7 — o handshake do player precisa poder falhar

**Arquivos:** `scripts/check-player-contract.sh`, `infra/sandbox/.env`/`docker-compose.yml`, `apps/api/src/player/contract.ts` (novo, constante `PLAYER_CONTRACT_REQUIRED = 1`).

**Passo 1:** novo `scripts/check-player-contract.test.sh` com modo `--stub <arquivo.json>`: alimenta `{version,contract}` e prova 4 casos (contrato abaixo do mínimo → exit 1; igual → 0; sem resposta → 2; corpo não-objeto → 1).
**Passo 2:** rodar → **FAIL** (script não tem `--stub`).
**Passo 3:** implementar o modo, exportar `PLAYER_CONTRACT_MIN=${PLAYER_CONTRACT_MIN:-1}` no compose e documentar a constante na api.
**Passo 4:** PASS. **Passo 5:** commit `feat(gate): make the player contract check able to fail`.

#### T0.8 — decisão pendente: naming in-place (o risco mais caro do sistema)

**Não implementar sem decisão.** Escrever primeiro o teste que documenta a incompatibilidade (`apps/api/test/importer/library-name.spec.ts`): para 6 nomes reais × romaji real, o caminho persistido em modo `inPlace` **não** contém `SxxExx` → o teste falha e diz por quê.

Opções, com trade-off honesto:
- **A. Renomear no `place`** — resolve Plex e Jellyfin; **quebra o seed** (o torrent aponta para o nome original). Inaceitável para quem semeia.
- **B. `.plexmatch` por série** — barato, resolve Plex, **não resolve Jellyfin**.
- **C. Fazenda de links (hardlink/symlink) em diretório "media"** com nomes canônicos, apontado pelo Plex/Jellyfin, mantendo o arquivo original intacto para seed. **Recomendado:** é o único que preserva os dois lados, e o repo já sabe criar hardlink (`importer/map.plan.ts`).
- **D. Declarar in-place como "Jellyfin-only"** e documentar — sem código, sem ilusão.

**Sensor:** `npx vitest run test/importer/library-name.spec.ts` (falha hoje, passa quando a opção escolhida entrar). **Sem commit até a decisão.**

---

## 3. Fase 1 — fixtures compartilhadas (o contrato passa a ter dono)

Princípio: **um artefato, duas asserções**. Um JSON escrito à mão e verificado por um lado só não é contrato — é opinião.

**Estrutura alvo:**
```
contracts/
  http/queue-item.v1.json        ← golden body de GET /queue (api escreve, web consome)
  http/sse-frames.v1.json        ← ready/snapshot/queue/progress/lag/hub
  player/torrents.v1.json        ← GET /api/torrents
  player/subtitle-info.v1.json   ← GET /api/torrents/{h}/{i}/subtitle-info
  player/errors.v1.json          ← status+body de cada erro do player
  hub/run-response.v1.json       ← POST /run
  hub/stream-frame.v1.json       ← GET /stream
  hub/topics/*.v1.schema.json    ← 12 payloads de evento
  external/manifest.json         ← fingerprint de forma dos serviços externos
```

| Tarefa | O que trava | Sensores |
|---|---|---|
| T1.1 golden do `GET /queue` | classe inteira "api envia, web omite" | `apps/api/test/contract/queue-item-shape.spec.ts` grava/confere; `apps/web/src/api/contract/fixtures.test.ts` consome |
| T1.2 frames SSE | evento renomeado apaga a tela da fila com as duas suítes verdes | `queue.stream.controller.spec.ts` + `queueStream.test.ts` |
| T1.3 player: `torrents` + `subtitle-info` + player-side `test/test_contract.py` | `files[].index` vs posição, `percentDone`, `default_index`, `translate` | api (parser) + player (handler com `object.__new__(Handler)`, padrão de `test_health_version.py`) |
| T1.4 hub: envelope `/run`, frame do stream, topologia | `timed_out` renomeado; subscriber fora do `events.json` retentando para sempre; `hash` vs `info_hash` | `contracts/hub/**` + spec que cruza `infra/sandbox/events.json` com a tabela de rotas do Nest |
| T1.5 externos: censo de campos + capturas de página | parser que para de ler `nyaa:infoHash` sem ninguém notar | `packages/indexers/test/*.spec.ts` estendidos; `fixtures/pages/*.html` novos |
| T1.6 Transmission gravado | `length`/`bytesCompleted`/`fileStats` renomeados → tudo zero e "não selecionado" | `fixtures/transmission/torrent-get.json` + spec |
| T1.7 frescor das capturas | upstream mudou e ninguém viu | `scripts/snapshot-contracts.sh` + `contracts/external/manifest.json` + cron semanal no CI |

**Regra de ouro para todas:** se a fixture foi escrita por quem consome, ela não prova nada. Quem grava é o **produtor** (api/player/hub), quem consome é o **outro lado**, e o CI roda os dois.

---

## 4. Fase 2 — contratos de runtime e stack (offline, no gate)

| Tarefa | Arquivo novo | Trava |
|---|---|---|
| T2.1 envelope de erro | `apps/api/test/contract/error-envelope.spec.ts` | `contracts.md:39` está errado hoje: ~40 sites respondem `{error}` sem `statusCode`/`message` |
| T2.2 matriz de status | `apps/api/test/contract/status-codes.spec.ts` | 200 vs 202 em `watch`/`pause`/`grab` quebra as branches do TV |
| T2.3 rotas sem teste | `apps/api/test/contract/queue-actions.spec.ts` | `pause`, `resume`, `refresh`, `files` GET/POST, `DELETE file` não têm nenhum teste HTTP |
| T2.4 env de deploy | `apps/api/test/config/deployment-env.spec.ts` | `ANIME_INPLACE` chega na transmission e não na api; `PLAYER_ENABLED` ausente em produção |
| T2.5 schema × tipos de linha | `apps/api/test/db/schema-contract.spec.ts` | migração e `rows/*.ts` divergirem sem ninguém notar (`pragma table_info` × interface) |
| T2.6 cache estático | `apps/api/test/static.spec.ts` (estender) | `index.html` sem `no-cache` = usuário preso no bundle velho |
| T2.7 envelope dos subscribers | `apps/api/test/contract/subscribers.spec.ts` | HMAC/`X-Event-Hub-Event` quebrado → hub retenta para sempre |

---

## 5. Fase 3 — virar catraca (medir não é gate)

- **T3.1** baseline no `contract-drift` (`contracts-drift-baseline.json`) + `--strict` no `scripts/gate.sh`: falha só em achado **novo**. Os 61 cosméticos pagam aluguel sem bloquear.
- **T3.2** step `pnpm contracts` no gate cobrindo T1.4/T2.4/T2.5 (estáticos, sem docker).
- **T3.3** job **stack smoke** separado (compose de pé): `scripts/e2e-sandbox.sh` ganha a perna `ANIME_INPLACE=1`, `PLAYER_CONTRACT_STRICT=1` e a checagem "DB e Jellyfin concordam no número de episódios".
- **T3.4** cron semanal `snapshot-contracts` (8 requisições, sem credencial) que abre PR quando a forma de um serviço externo mudar.

---

## 6. Ordem, paralelismo e arquivos compartilhados

```
Fase 0 (7 lanes paralelas, arquivos disjuntos)  →  merge  →  gate verde
Fase 1 (6 lanes; cada uma dona do seu contracts/<x>)  →  merge  →  gate verde
Fase 2 (4 lanes; especs novos)  →  merge  →  gate verde
Fase 3 (1 lane; scripts/gate.sh + CI)
```

**Arquivos compartilhados (executar em série, nunca em paralelo):** `scripts/gate.sh`, `package.json`, `pnpm-lock.yaml`, `quality-baseline.json`, `.github/workflows/ci.yml`, `apps/api/src/app.module.ts`.

**Fase 0 exige série em dois pontos:** T0.1 e T0.2 tocam `apps/web/src/api/queue*`; T0.3 e T0.4 tocam `apps/web/src/api/types/**`.

---

## 7. Riscos e sensores

| Risco | Sensor | Quando aparece |
|---|---|---|
| fixture escrita pelo consumidor (contrato de mentira) | revisão: o arquivo tem que ser gerado por teste do produtor | ao aprovar a PR da fase 1 |
| `--strict` ligado cedo demais | `pnpm -s quality && node scripts/gate.sh` | fase 3, primeira execução |
| teste de contrato virar flake sob carga | rodar isolado antes de acusar (`test/series/relations.spec.ts` já é flake conhecido) | qualquer gate |
| naming in-place quebrar o seed | teste de `library-name.spec.ts` + E2E nas duas pernas | T0.8, antes de escolher a opção |
| contrato do player subir sem bump | `check-player-contract.test.sh` com `--stub` | T0.7 |

---

## 8. O que NÃO vamos testar (e por quê)

- **Conteúdo de feed** (títulos, seeders, total de itens): muda de hora em hora; travar isso deixa a suíte vermelha por motivo que ninguém deve agir.
- **Cobertura percentual**: já subiu para 1.541 testes na api; exigir percentual ensina a testar getter.
- **Mutation testing**: sinal ótimo, tempo incompatível com rodar antes do push.
- **`Ca/Ce` do dependency-cruiser como gate**: premia o arquivo muito usado (exatamente o contraexemplo).
- **Budget de latência de endpoint**: vira flake sob carga, como os testes que já teimam aqui.
- **`selectFiles`/`torrent-set`**: sem chamador de produção; manter o teste de envelope que já existe, não crescer.
- **Fatos do AniList por título** (ex.: "13 episódios, id 101573"): é trabalho de probe ao vivo, não de gate.

---

## 9. Progresso

- [x] Fase 0 — T0.1 swap verdicts (`src/api/swaps/parse.test.ts` verde)
- [x] Fase 0 — T0.2 translation progress (fixture sem a chave; contrato registra que a api não envia `translating`)
- [x] Fase 0 — T0.3 removedEpisodes (`queueRowState.test.ts` cobre o estado `files_removed`)
- [x] Fase 0 — T0.4 SeriesDTO completo (`api/types/contract.test-d.ts`)
- [x] Fase 0 — T0.5 chip fallback (`releaseLabels.ts` com rótulo para token desconhecido)
- [x] Fase 0 — T0.6 403 refused (`player_refused`, não `player_unreachable`)
- [x] Fase 0 — T0.7 contract check com `--stub` (`scripts/check-player-contract.test.mjs` — o plano dizia `.test.sh`)
- [x] Fase 0 — T0.8 **decisão** tomada: opção C, media view (`importer/media-link.ts` + `test/importer/library-name.spec.ts`)
- [x] Fase 1 — T1.1…T1.7 (artefatos em `contracts/`, produtor e consumidor tabelados em `contracts/README.md`)
- [x] Fase 2 — T2.1…T2.7
- [ ] Fase 3 — T3.1…T3.4 (só T3.4 entrou: `--check` semanal no CI; baseline/`--strict` no gate, o step `pnpm contracts` e as pernas do stack smoke continuam abertos)

---

## 10. Estado em 2026-12-01

Fases 0–2 estão na `main` (`4cd1b51`). Os commits, na ordem:

| Commit | Tarefa | Entrega |
|---|---|---|
| `67f6ea9` | T0.6 | 403 do player vira `player_refused`, com `error` e `path` preservados |
| `39e1494` | T0.8 | media view (`MEDIA_LINKS_DIR`) e o teste que caracteriza os nomes que o Plex não lê |
| `c016f55` | T0.7 | `check-player-contract.sh --stub` + `PLAYER_CONTRACT_MIN` exportado no compose |
| `128c078` | T0.3 | `removedEpisodes` declarado e o estado `files_removed` derivado |
| `a786f70` | T0.1 | todo veredito de saúde aceito no histórico de swap |
| `a7b968f` | T0.2 | `progress` ausente não vira `undefined%` |
| `d2a826f` | T0.4 | quatro campos do `SeriesDTO` espelhados no web |
| `1a143e3` | T0.5 | chip de release nunca vazio |
| `6b3dc36` | T1.3 | dois payloads do player pinados nos dois lados |
| `753df7d` | T1.1 | `queue-item.v1.json` escrito pela api, lido pelo web |
| `23715a0` | T1.2 | `sse-frames.v1.json` com as seis famílias de frame |
| `347e085` | T1.4 | envelope do `/run`, frames do stream e topologia de eventos |
| `1b4b8c4` | T1.6 | `torrent-get` gravado em vez de escrito à mão |
| `515c84f` | T1.5 | campos que os parsers leem, fixados por fixture |
| `7ba8b09` | T1.7 | `external/manifest.json` + `--check` no CI semanal |
| `16b4efa` | T2.5 | `pragma table_info` × interfaces de linha |
| `e64bc6c` | T2.1/T2.2 | envelope de erro (três famílias) e status de cada rota |
| `526501c` | T2.3 | as seis rotas de ação da fila |
| `f725c12` | T2.4 | env de deploy: compose do sandbox, do stack e o que o código lê |
| `4cd1b51` | T2.6/T2.7 | política de cache do bundle e envelope dos subscribers |

**Duas ressalvas honestas.** O naming canônico in-place continua inerte em produção: o código da
media view existe, mas nenhum deployment seta `MEDIA_LINKS_DIR`, então uma biblioteca in-place segue
seedável e não indexável pelo Plex/Jellyfin até alguém ligar a variável. E `PLAYER_ENABLED` nunca é
setado em produção: o overlay declara o serviço `player`, a api mantém o default `0` e toda rota de
playback responde `503 player_disabled` com o player de pé. As duas não são suposições — são pinos em
`KNOWN_SPLITS` no `deployment-env.spec.ts`, que falham se o split desaparecer sem a correção entrar
junto.

Fica aberta a fase 3: o baseline do `contract-drift` com `--strict` no gate, o step `pnpm contracts`
e as pernas de stack smoke do `e2e-sandbox.sh` (`ANIME_INPLACE=1`, `PLAYER_CONTRACT_STRICT=1`). E uma
lacuna de escopo: o `player/errors.v1.json` que a §3 previa como artefato não existe — os erros do
player (403 `outside_library`, 409 do translate) são pinados no spec do api
(`apps/api/src/player/player.client.spec.ts`), não numa fixture que o próprio player gere, então esse
lado continua verificado por um só.
