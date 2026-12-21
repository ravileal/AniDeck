# 56 — Logs do Sistema no AniDeck (API proxy + tela TV)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Contrato de produto: `~/projects/nervature/docs/LOGS.md`. O AniDeck é visão contextual
somente leitura de `service=anideck`; o hub nerv é o dono único (sem buffer/console local
como fonte, sem Docker API, sem acesso direto do browser ao hub). Contrato do hub:
`~/projects/nervature/spec/43-logs-centralizados.md` (endpoints `/logs`, `/logs/stream`,
`/logs/export`, `/health` com `uptime_s`, headers `x-log-token` / `x-mesh-token`).

## Config/API (NestJS)

- Config nova `HUB_LOGS_TOKEN` (token escopado de serviço `anideck`; nunca expor em `/config`,
  log, URL ou erro). Adicionar `hubLogsToken` em `AppConfig`/`loadConfig` (pode ser opcional
  se necessário para literais de teste, mas `loadConfig` sempre preenche). Default vazio.
- Novo módulo `apps/api/src/logs/` com `LogsClient` único (fetch ao `HUB_URL`) e controller.
  O cliente envia `x-log-token`; toda chamada força `service=anideck` e ignora `service` do
  browser. Token ausente => `503 {"error":"logs_unavailable","message":"..."}`; erro de
  transporte/timeout => `503 {"error":"logs_unavailable"}`; upstream 401/403 =>
  `502 {"error":"logs_upstream_auth"}`; 400 do hub => 400 com `error` sanitizado; demais
  não-2xx => `502 {"error":"logs_upstream_error"}`. Nunca ecoar token/upstream URL/body cru.
- Rotas:
  - `GET /api/v1/logs` — query `level,module,q,limit,cursor,order,since,until,trace_id,container`
    (repassar só permitidos; `service` sempre anideck). Resposta espelha hub:
    `{logs, next_cursor, total, order, modules}`. `logs[]`: `{id, ts, received_at, service,
    module, level, message, trace_id, container, attrs}`.
  - `GET /api/v1/logs/export` — mesmos filtros; devolve `text/plain; charset=utf-8`,
    `Content-Disposition: attachment; filename="anideck-logs.log"`, `Cache-Control: no-store`.
    É a fonte de "Copiar Logs" e "Exportar arquivo .log" (nunca scrape do DOM).
  - `GET /api/v1/logs/stream` — proxy SSE do hub (`text/event-stream`, `no-cache`,
    `X-Accel-Buffering: no`), filtros + `after`/`Last-Event-ID`; repassa chunks; aborta o
    upstream e encerra quando o cliente fecha; erros antes dos headers viram 503 JSON.
  - `GET /api/v1/logs/status` — probe curto (timeout ~1500 ms) de `GET ${HUB_URL}/health`;
    resposta `200 {"live": boolean, "uptime_s": number|null, "version": string|null,
    "checked_at": ISO}`; hub down => `live:false` (não é 5xx).
- Atualizar `docs/contracts.md` (tabela de runtime env `HUB_LOGS_TOKEN` e rotas novas),
  `README.md`/`docs/runbook.md`/`docs/architecture.md` onde couber, `TODO.md`, este spec.
  Rodar os checks de contrato do repo (`scripts/contract-drift.mjs`, conformance, lint,
  typecheck) e ajustar baselines só se a mudança for legítima e documentada.

## Tela TV `/logs` (React, dentro do shell TV)

- Rota nova `/logs` em `apps/web/src/routes.tsx`: `<TvShellPage><TvLogsPage /></TvShellPage>`
  (mantém a barra superior TV existente `Biblioteca · Lançamentos · Buscar`; em `/logs` nenhum
  destino fica marcado como atual). `TvTopNav` continua igual nas rotas existentes.
- Tela alvo da foto (1080p, fundo escuro estrelado, layout settings):
  - sidebar de configurações à esquerda com item `Logs do Sistema` selecionado/ativo;
  - cabeçalho `Logs do Sistema`; pill verde `Em tempo real • Ativo` (com ponto) quando o
    stream está conectado; estados `Conectando…`, `Reconectando…`, `Offline` nos demais;
  - `Uptime 04h 12m` formatado de `uptime_s` (`Xh YYm`, zero-padded 2 dígitos; `—` quando
    desconhecido);
  - ações `Copiar Logs`, `Exportar arquivo .log`, `Limpar console`;
  - filtros de nível em abas: `Todos`, `INFO`, `WARN`, `ERROR`, `DEBUG` (selecionável,
    `aria-pressed`/estado visível);
  - select de módulo com opção `Todos os módulos` + módulos vindos de `modules` da API
    (nunca hardcode de módulos; exibir nome do módulo em maiúsculas na linha, enviar valor
    cru);
  - campo de busca placeholder `Buscar nos logs...` (debounce curto, uma chamada por término,
    sem chamada duplicada);
  - lista monoespaçada com linhas `[HH:MM:SS] [MODULE] LEVEL mensagem` (timestamp local
    `pt-BR`/24h, módulo e nível em maiúsculas, cores por nível; `SUCCESS` quando
    `level=info` e `attrs.outcome='success'`, senão `INFO`; `DEBUG/WARN/ERROR`);
  - rodapé `Total: 1.842 eventos • Auto-scroll ativo` (total formatado pt-BR com milhar;
    `Auto-scroll pausado` quando desligado) + checkbox `Auto-scroll` marcado por padrão.
- Comportamento:
  - carga inicial `GET /api/v1/logs` com filtros + `GET /api/v1/logs/status`; stream
    `EventSource('/api/v1/logs/stream?...&after=<último id>')`; frames `ready`/`log`/`error`
    atualizam conexão e lista; filtros mudam query/reconectam stream e recarregam do zero;
    resposta fora de ordem/abortada é ignorada (proteção contra corrida/stale);
  - estados de UI: carregando, sucesso, vazio (com mensagem clara), erro com botão
    `Tentar novamente`, stream reconectando/offline; dados degradados (campos nulos/ausentes,
    `attrs` inválido, resposta sem `logs`) não quebram;
  - `Copiar Logs`: busca `GET /api/v1/logs/export` com os filtros atuais e grava o texto em
    `navigator.clipboard.writeText`; feedback acessível (`aria-live`) `Logs copiados!` ou erro;
    botão ocupa/busy e ignora clique duplicado;
  - `Exportar arquivo .log`: busca `/api/v1/logs/export`, baixa blob com nome
    `anideck-logs.log` (object URL + âncora), sem scrape; ignora clique duplicado;
  - `Limpar console`: limpa SOMENTE a tabela local (vazio com aviso), continua o stream para
    novos logs, NÃO faz DELETE/POST ao servidor; recarregar/filtro traz o histórico do hub
    intacto; teste prova ausência de chamada mutante;
  - `Auto-scroll`: quando marcado, rola o container para o fim ao adicionar linhas; quando
    desmarcado não rola e o rodapé muda para pausado;
  - acessibilidade: título da página, região/lista `role="log"` com `aria-live="polite"`,
    labels explícitos, foco visível, botões/abas operáveis por teclado, contraste dos tokens.
- Layout/CSS: novo `apps/web/src/tv/tvLogs.css` importado pela página; tokens em
  `theme.css` (níveis, status, estrelas/fundo) sem hex solto novo fora de token onde possível;
  grade estável em 1280/1440/1920 (sem overflow horizontal), scroll interno da lista, UI
  consistente com tokens/componentes TV existentes. Não quebrar geometria das rotas atuais.

## Testes obrigatórios
- API (vitest/supertest ou fake hub HTTP real): todas as rotas, escopo forçado, headers,
  token ausente/erro/upstream, status up/down, export headers/body, SSE chunks + propagação
  de erro/fechamento. Cobrir ANTES/DURANTE/DEPOIS das transições (ex.: status up→down,
  stream conectado→fechado).
- Front: testes de componente (`@testing-library/react`, FakeEventSource) cobrindo o
  checklist de 16 itens de AGENTS-DEVELOPMENT (props/render, variantes, ausência, interação,
  proteção repetição, estado interno, transição antes/durante/depois, ciclo assíncrono
  loading/sucesso/vazio/erro/retry + fora de ordem, dados degradados, acessibilidade,
  estilo observável/classes/aria, layout real via Playwright, fronteira de erro, contrato
  com backend fixture, formatação pt-BR, determinismo). Cada item não aplicável declarado no
  spec/TODO com motivo.
- Layout real: medir em Chromium (Playwright) a tela `/logs` em 1280×800, 1440×900,
  1920×1080: sem overflow horizontal, sidebar/header/filtros/lista/rodapé presentes,
  fonte monoespaçada >= 12px, auto-scroll funcional, print/screenshot dos estados
  live/vazio/erro em `docs/evidence/` quando possível. Não alterar tolerâncias do baseline
  existente; se adicionar `/logs` ao contrato visual, re-registrar baseline explicitamente e
  anexar diff/print.
- Rodar `node scripts/gate.sh` (ou passos equivalentes + gate) e registrar números reais;
  atualizar `TODO.md`/spec com medições; `format:check`/`lint`/`typecheck` limpos.
- Commit local com caminhos explícitos na branch `feat/tv-logs-ui`; sem push/merge/deploy.

## Owner paths
- `apps/api/src/config/config.ts` (+ env docs/testes de config), `apps/api/src/logs/*` (novo),
  `apps/api/src/app.module.ts`
- `apps/web/src/routes.tsx`, `apps/web/src/tv/TvLogsPage.tsx` (ou pasta `tv/logs/*`),
  `apps/web/src/tv/tvLogs.css`, `apps/web/src/tv/components/TvTopNav.tsx` (se necessário),
  `apps/web/src/tv/tvNav.css`/`tv.css`, `apps/web/src/theme.css`, `apps/web/src/api/*`
- testes API/web, `docs/contracts.md`, docs vivas, `tests/visual/*`/`docs/evidence/*`
- BAN-LIST: não tocar `/opt/stacks`, segredos, `~/projects/nervature` (outro repo),
  `/tmp` para artefatos grandes, deploy/push/merge.

## Resultado (branch `feat/tv-logs-ui`)

### Implementação

- Config/API: `hubLogsToken` em `AppConfig`/`CONFIG_DEFAULTS`/`loadConfig` (default vazio; `HUB_LOGS_TOKEN`
  nunca sai em `/config`), sandbox compose encaminha `HUB_LOGS_TOKEN: ${HUB_LOGS_TOKEN:-}` e
  `.env.example` documenta `HUB_LOGS_TOKEN=` vazio (produção usa `SAFE_ABSENCE` até o stack setar).
  Módulo `apps/api/src/logs/`: `logs.types.ts`, `logs.errors.ts` (erros sanitizados), `logs.query.ts`
  (filtros allow-list + `service=anideck` forçado), `logs.client.ts` (um cliente HTTP, timeout 8 s,
  status 1500 ms), `logs.controller.ts` (`/api/v1/logs`, `/logs/export`, `/logs/stream`, `/logs/status`),
  `logs.module.ts` no `AppModule`.
- Web: rota `/logs` em `routes.tsx` dentro de `TvShellPage`; `TvTopNav` mantém o marcador atual nas rotas
  existentes e não marca nenhum destino em `/logs`; `TvLogsPage` + `logs/logsModel.ts` (leitura/formatação
  degradada), `logs/useLogsFeed.ts` (debounce 260 ms, abort/stale guard, GET + status + SSE), `logs/useLogsActions.ts`
  (copiar/exportar via `/logs/export`, travando clique duplo), `logs/LogsErrorBoundary.tsx`, `tvLogs.css`,
  tokens `--tv-logs-*` em `theme.css`/`design-tokens.json` (removidos na rodada visual do spec 57; agora só paleta existente + `color-mix`, arte `logs-backdrop.svg`; `check-tokens` → `TOKENS_OK`).
- Docs vivas: `docs/contracts.md` (tabela env, `HUB_LOGS_TOKEN`, 4 rotas), `README.md`, `docs/runbook.md`,
  `docs/architecture.md`; fixture compartilhada em `apps/web/src/tv/logs/__fixtures__/logs-page.json`.

### Checklist de testes (16 itens — AGENTS-DEVELOPMENT)

| # | Item | Prova |
|---|---|---|
| 1 | Renderização por props | `TvLogsPage.test.tsx` "renders the fixture contract…" (sidebar, h1, pill, uptime, ações, abas, select, busca, linhas, rodapé) |
| 2 | Cobertura de variantes | `TvLogsPage.test.tsx` conexão `Conectando…`/`Reconectando…`/`Offline`/`Em tempo real • Ativo`, uptime conhecido/`—`, níveis INFO/WARN/ERROR/DEBUG/SUCCESS, vazio/erro/limpo |
| 3 | Ausência | "does not hardcode modules…" (sem opções fixas, sem pill live, sem `Biblioteca` na tela), `TvLogsRoute.test.tsx` (`data-current=false` nos destinos), teste de limpar (linhas antigas ausentes) e ausência de método mutante |
| 4 | Interação | filtros de nível/módulo/busca, copiar (`clipboard.writeText`), exportar (`Blob` + `download=anideck-logs.log`), limpar, auto-scroll |
| 5 | Proteção contra repetição | duplo clique em Copiar/Exportar → 1 chamada a `/api/v1/logs/export` e 1 `writeText`; busca `ep`→`episodio` → 1 chamada com `q=episodio` |
| 6 | Estado interno de UI | `aria-pressed` das abas, select/checkbox controlados, `aria-busy` durante cópia/exportação, mensagem de console limpo |
| 7 | Transição de estado | loading→erro→retry loading→sucesso com asserções positivas/negativas; conexão connecting→live→reconnecting e offline; limpar mantém stream aberto e novo log chega |
| 8 | Ciclo assíncrono | loading, sucesso, vazio (`Nenhum log encontrado.`), erro + `Tentar novamente`, resposta fora de ordem ignorada (req antiga resolve depois da nova) |
| 9 | Dados degradados | resposta sem `logs`, campos nulos, `attrs` inválido, status `{}`, frame SSE inválido; `logsModel.test.ts` normalizadores |
| 10 | Acessibilidade | `role=log` + `aria-live=polite` + `tabIndex=0`, `aria-labelledby`, labels de select/busca/auto-scroll, `aria-current=page`, `role=status`/`aria-live` do feedback, foco visível no CSS (`:focus-visible`) |
| 11 | Estilo observável | classes/data-level/state/active/busy, tokens existentes + `color-mix` (spec 57 removeu `--tv-logs-*`), CSS sem hex solto; **movimento reduzido não se aplica** (a tela não declara animação/transição própria) |
| 12 | Layout real | `tests/visual/logs.spec.ts` em Chromium (ver abaixo); jsdom não tem layout e não é usado como prova |
| 13 | Fronteira de erro | `LogsErrorBoundary` com componente que lança: fallback `Não foi possível exibir os logs.` + `Tentar novamente`, irmão permanece renderizado |
| 14 | Contrato com backend | fixture `logs-page.json` (shape do hub) atravessa normalização e pinta linhas/abas/select/rodapé; `logsStream.test.ts` cobre frames reais |
| 15 | Conteúdo e formato | `logsModel.test.ts`: timestamp local 24h, módulo maiúsculo, `SUCCESS` via `attrs.outcome`, `Uptime 04h 12m`/`—`, `Total: 1.842`, `Logs copiados!` |
| 16 | Determinismo | montagem repetida 3× com mesma resposta pinta as mesmas linhas; normalizadores repetidos N× iguais; timers reais no debounce |

### Medições (reais)

- `apps/api` focados (6 arquivos): 57 testes verdes — `test/logs.spec.ts` (10: escopo forçado/allow-list, token ausente, 401/403/400/500/transporte, export headers/body, status up→down→up + hang ~1.5 s, SSE chunks/headers/cleanup) + `src/logs/logs.client.spec.ts` (2 timeout) + config/deployment/status-codes (45).
- `apps/web` novos: 33 testes verdes em `TvLogsPage.test.tsx`, `TvLogsRoute.test.tsx`, `logsModel.test.ts`, `logsStream.test.ts` (suite web completa no gate: 101 arquivos / 1492 testes verdes).
- Chromium (`tests/visual/logs.spec.ts`): 1280×800, 1440×900, 1920×1080 e 3840×2160 sem overflow horizontal (`overflowX=0`), 5/5 landmarks visíveis, fonte mono 14 px (>=12), `navCurrent=0`, lista rolável; auto-scroll rola ao chegar log e para de rolar ao desmarcar; `tests/visual/logs.spec.ts`: 9 passed + 3 skipped (prints só no 1920), baseline `/tv`: 4 passed (4/4); prints `docs/evidence/logs-{live,empty,error}-1920x1080.png`, `logs-live-1280x800.png` e `logs-live-1440x900.png`.
- Gate (`node scripts/gate.sh`): `GATE: PASS`, 8/10 steps green (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test); skips: player-contract (player down) e visual (`VISUAL` não setado). `node scripts/contract-drift.mjs --strict`: 60 api routes, 0 new drift; `check-tokens`: `TOKENS_OK`; `git diff --check`: EXIT=0. `quality-baseline.json` atualizado com `--update --force` para registrar o crescimento legítimo dos 5 arquivos com comentários originais restaurados e os novos arquivos da feature (justificado no commit).
- Observação: a suíte `pnpm visual` completa ainda executa specs legados das rotas desktop removidas (`library.spec.ts`, `anilist.spec.ts`, `queue.spec.ts`, …) que falham/timeout por seletores de desktop ausentes no front TV-only; não foi tocada por esta frente. A prova relevante (`/logs` + baseline `/tv`) passou nos 4 viewports.


## Correções do reviewer (base `b78ae62c`)

- Wiring: `infra/sandbox/docker-compose.yml` (api) recebe `HUB_LOGS_TOKEN: ${HUB_LOGS_TOKEN:-}` e
  `infra/sandbox/.env.example` documenta `HUB_LOGS_TOKEN=` vazio; `deployment-env.spec.ts` prova o
  repasse e o valor vazio; docs contract/runbook atualizadas.
- Contador/stream: `logsFeedReducer` só anexa id novo e só então incrementa `total`; `openLogsStream`
  fecha o source falho e reconecta com `after=<maior id recebido>` (ou cursor do `ready` quando não há
  `after` inicial), ignorando eventos do source antigo. Testes provam duplicata sem mudar lista/total e
  reconexão `after=1007` sem inflar (listas 7→8, total 1.843→1.844 no caso novo).
- Menores: erro da UI em pt-BR via `logsErrorMessage` (sem mensagem inglesa da API), teste de falha de
  exportação (sem blob/anchor), copy/export enviam `order=asc` igual à lista, CSS com vidro real e backdrop SVG na rodada 57 (substituiu o starfield CSS e os tokens custom) e prints regenerados.
- Escopo: comentários originais restaurados em `app.module.ts`, `config.ts`, `routes.tsx`,
  `TvTopNav.tsx`, `types.ts`; só o necessário da feature permanece.
- Medições finais: API focada 6 arquivos / 57 testes; web focado 4 arquivos / 33 testes; Playwright
  `/logs` 9 passed + 3 skipped e `/tv` 4 passed; gate `GATE: PASS` (8/10 green; skips player down e
  `VISUAL`); web completo no gate 101 arquivos / 1492 testes; `git diff --check` EXIT=0.
- Ajuste final pós-reviewer: comentário de reconnect em `apps/web/src/api/logsStream.ts` compactado para 143 linhas (baseline 144); `pnpm -s quality` PASS; `logsStream` 5 testes verdes; `node scripts/gate.sh` → `GATE: PASS` (web 101 arquivos / 1492 testes).


## Rodada visual (spec 57) — atualização
- `--tv-logs-*` removidos de `theme.css`/`design-tokens.json`/CSS; painéis de vidro reais
  (`backdrop-filter: blur`), fundo `apps/web/public/brand/logs-backdrop.svg`, top nav `/logs` com
  `Voltar`/`Configurações` log-only; DOM/contratos preservados (linhas em spans com `textContent`
  contínuo, labels sr-only, aria/foco/auto-scroll/cópia/limpeza local).
- Medições: web focado 4 arquivos / 36 testes; Playwright logs 9 passed + 3 skipped; `/tv` 4 passed;
  gate `GATE: PASS` (web 101/1495; 8/10 green; skips player down e VISUAL). Prints regenerados
  (`docs/evidence/logs-{live,empty,error}-1920x1080.png`, `logs-live-{1280x800,1440x900}.png`).
- Nota nomeada: `test-no-hardcoded-colors` legado segue vermelho em `tv.css`/`tvSeries.css` não tocados
  (64 literais pré-existentes); frente sem literal novo.

## Produção (anime2)
- Hub `nervature:1.1.0-logs.1` (run `985`) e AniDeck integrado em `develop` (`a165b7b0`, run `999`).
- `anime2-anideck` saudável; `/api/v1/logs/status` `live:true`; logs de boot (`system`, `importer`,
  `downloader`, `hub`) visíveis no hub com escopo `service=anideck`; botão `Copiar Logs` validado em
  Chromium real sobre HTTP/LAN com fallback (`spec/59-copy-clipboard-fallback.md`).
