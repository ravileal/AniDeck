# 58 — AniDeck publica logs estruturados da API no hub

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Feedback do operador: colocou um EP para baixar e a tela `/logs` não mostrou logs. O AniDeck
ainda só escreve os `Logger` do Nest no stdout do container; o hub (`service=anideck`) só tinha
o log de smoke do deploy. Pelo contrato `docs/LOGS.md` (fase 2), o AniDeck deve publicar logs de
aplicação estruturados no nerv sem manter buffer/console como fonte de verdade.

## Escopo

- **Bridge de logger no `apps/api`:** criar `HubLogEmitter` + `HubLogsLogger` (Nest
  `LoggerService`/`ConsoleLogger` estendido) e ligar no `main.ts` com `bufferLogs: true` +
  `useLogger` + `flushLogs`, preservando o stdout atual dos `Logger` do Nest.
- **Emissão estruturada best-effort:** cada log vira registro
  `{ts: ISO, service:"anideck", module, level, message, attrs?}` e é enviado ao hub em lote
  (`POST ${HUB_URL}/logs` com header `x-log-token: HUB_LOGS_TOKEN`), assíncrono, sem bloquear
  o request nem derrubar a API em hub fora/erro/timeout. Fila em memória transitória limitada
  (não é fonte de verdade; aplicar backpressure/drop limitado), batching, timeout curto e
  `flush()` controlável para testes/shutdown. Token vazio desliga a emissão sem erro.
- **Mapeamento de módulo/nível:** `info` (`log`/`info`), `warn`, `error` (`error`/`fatal`),
  `debug` (`debug`/`verbose`); módulos canônicos derivados do contexto de forma pura,
  incluindo pelo menos `GrabService`/`Queue*`/`Download*`/`Torrent*` → `downloader`,
  `Importer*`/`Library*` → `importer`, `Release*`/`Airing*`/scoring → `tracker`,
  `Player*`/`Playback*`/subtitle → `player`, `Bootstrap`/rotas/health → `system`, `Hub*` →
  `hub`. Filtrar ruído de bootstrap do framework (RoutesResolver/RouterExplorer/InstanceLoader
  etc.) para não inundar o hub com centenas de linhas de mapeamento de rotas; manter logs de
  aplicação como `GrabService: queued download ...`.
- **Contrato/segurança:** token nunca em URL/argv/log/mensagem; hub já redige segredos, mas
  não incluir token no body; mensagens muito longas truncadas para caber no limite do hub
  (16 KiB); falha de envio é engolida/limitada, sem recursão de log.
- **Docs/testes:** documentar o comportamento em `docs/contracts.md` (ou doc de runtime) e
  `README.md`/`docs/architecture.md` conforme necessário; testes unitários do emitter
  (batch, header `x-log-token`, token vazio, falha/timeout não rejeita, fila limitada, flush) e
  do logger (mapeamento de nível/módulo, `GrabService` → `downloader`, filtro de ruído,
  chamada ao ConsoleLogger preservada); `TODO.md` e este spec com medições reais.
- **Base da branch:** criar a branch a partir de `fix/tv-nav-settings-entry` (`d1800a84`) para
  o próximo deploy manter a engrenagem global já publicada; sem push/merge/deploy neste
  despacho (o gestor integra/implanta).

## Owner paths
- `apps/api/src/logs/hub-log-emitter.ts`, `apps/api/src/logs/hub-logs.logger.ts`,
  testes em `apps/api/src/logs/*.spec.ts` ou `apps/api/test/logs*`
- `apps/api/src/main.ts` (wiring `bufferLogs`/`useLogger`/`flushLogs`)
- `docs/contracts.md`, `README.md`, `docs/architecture.md` se aplicável, `TODO.md`, este spec
- BAN-LIST: não tocar no proxy/rotas `/api/v1/logs*` existentes sem necessidade, front,
  `/opt/stacks`, segredos, `~/projects/nervature`, push/merge/deploy.

## Provas de aceite
- [x] Log de `GrabService`/fila (`queued download ...`) gera registro `service=anideck`,
      `module=downloader`, `level=info` enviado ao hub com `x-log-token`.
- [x] `logger.log/warn/error/debug` mapeiam níveis e módulos corretamente; stdout do Nest
      continua funcionando; ruído de rotas do framework fica fora do hub.
- [x] Hub fora/HTTP 500/timeout não lança exceção para o logger nem quebra a API; token vazio
      não faz fetch.
- [x] Fila limita memória/entrada, batching/resposta 202 e `flush()` esvazia pendências.
- [x] Suíte focada API verde, `tsc --noEmit`/lint/quality/format limpos, `git diff --check`
      EXIT=0; números reais registrados no `TODO.md`/spec.


## Resultado (medido)

- `HubLogEmitter` (`apps/api/src/logs/hub-log-emitter.ts`): `emit()` estruturado
  `{ts,service:"anideck",module,level,message,attrs?}`; batching de 50, fila limitada 500
  (descarta os mais antigos, `droppedCount`), intervalo 1 s com timer `unref`, timeout 2 s via
  `AbortSignal.timeout`, mensagem truncada em 16 KiB UTF-8, token removido de mensagem/attrs e nunca
  no URL/body; `flush()` drena lotes e resolve mesmo em transporte/HTTP 500/timeout; token vazio
  desliga sem `fetch`.
- `HubLogsLogger` (`apps/api/src/logs/hub-logs.logger.ts`): estende `ConsoleLogger` e preserva
  stdout/stderr; níveis `log`/`info`→`info`, `warn`→`warn`, `error`/`fatal`→`error`,
  `debug`/`verbose`→`debug`; módulos puros (`GrabService`/`Queue*`/`Download*`/`Torrent*`→`downloader`,
  `Import*`/`Library*`→`importer`, `Release*`/`Airing*`/`Scoring*`/`Series*`→`tracker`,
  `Player*`/`Playback*`/`Subtitle*`/`Watch*`→`player`, `Hub*`→`hub`, `Bootstrap`/`Health*`/rotas/
  fallback→`system`); ruído de bootstrap (`RoutesResolver`, `RouterExplorer`, `InstanceLoader`,
  `NestFactory`, `NestApplication`, `Injector`, etc.) fica só no stdout; exceção do sink não quebra
  o logger.
- Wiring `apps/api/src/main.ts`: `NestFactory.create(..., { ...rawBodyOptions, bufferLogs: true })`,
  `new HubLogEmitter(...)`, `app.useLogger(new HubLogsLogger(...))`, `app.flushLogs()`, flush no
  `beforeExit`.
- Provas: `vitest run --root apps/api src/logs` → 3 arquivos / 18 testes verdes (novos: emitter 6,
  logger 10; incluindo HTTP hub local real com `POST /logs`, header `x-log-token`, body 202 e stdout);
  `tsc --noEmit -p apps/api/tsconfig.json --rootDir ..` ok; eslint focado ok; `pnpm -s quality` →
  `QUALITY: PASS` (baseline atualizado com `--update --force` para `main.ts` + novos arquivos);
  `pnpm -s format:check` ok; `git diff --check` EXIT=0. `docs/contracts.md`, `README.md`,
  `docs/architecture.md` e `TODO.md` atualizados; `/api/v1/logs*`/front não alterados.
