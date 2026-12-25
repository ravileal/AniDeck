# Translation Control Plane (AniDeck + translator executor + hub maestro) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mover estado, fila, semáforo, retry/backoff e publicação de `subtitle.status` para o AniDeck; deixar o translator como executor técnico sob demanda (acordado pelo hub, parado após ~5 min ocioso); e fazer o `/cues` ao vivo do player passar pelo AniDeck com prioridade sobre o batch.

**Architecture:** O AniDeck é o control plane: tabela `translation_jobs` + lease DB-backed (`translation_lease`), scheduler com um único timer `unref` (mesmo padrão do `OutboxService`), um job batch por vez entre réplicas, backoff por tipo de desfecho e publicação de `subtitle.status`. O hub/nerv é o maestro do ciclo de vida: `ephemeral_services` com `idle_after_seconds=300`, gate HTTP que acorda o container e reaper que o para. O translator vira executor sem fila própria: recebe `POST /jobs` (202), executa com `translate-episode.sh` (seleção/QA/espaço/rascunho/órfãos mantidos), devolve o resultado por callback autenticado ao AniDeck e atende `POST /cues` com prioridade sobre o batch. O player aponta o `TRANSLATOR_URL` para o AniDeck (`/api/v1/translator`), que acorda o translator via hub e encaminha o `/cues`. Nada de tradução/player em flavor sem AniDeck.

**Tech Stack:** TypeScript, NestJS 11, Vitest, SQLite/Knex, React 18 (rótulos existentes), Python 3.11 stdlib (`http.server`, `threading`, `sqlite3` só para testes legados removidos), shell/ffmpeg, Rust (nervature ephemeral manager), Docker Compose, JSON Schema, hub pipelines.

**Specs:**
- `docs/superpowers/specs/2026-12-25-background-episode-translation-design.md` (base aprovada; seções 1–6 continuam valendo, exceto onde este plano move a fila/estado para o AniDeck).
- `~/projects/specs/media-stack/translation.md` TR-07/08/09/10 (atualizar no mesmo branch).
- `~/projects/specs/anideck/` domínio de playback/fila (atualizar contrato de `subtitle.status` e `/cues`).

## Global Constraints

- Worktrees separadas, uma por repo/lane; nunca commitar em `main`:
  - AniDeck: `~/projects/.worktrees/anideck-translation-control`, branch `feat/translation-control-plane`.
  - media-stack: `~/projects/.worktrees/media-stack-translator-executor`, branch `feat/translator-executor`.
  - nervature: `~/projects/.worktrees/nervature-ephemeral-translator`, branch `feat/ephemeral-translator-idle`.
- Toda task começa com a linha literal: `Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de comecar.` Teste primeiro (RED medido), implementação, GREEN e commit com caminhos explícitos.
- Um escritor por worktree. Não tocar `liveplay-item4`/`liveplay-item5`, stack Plex, `BACKLOG.md`/`nginx/nginx.conf` pré-existentes do media-stack.
- Não mudar `player-ui`/liveplay: o player só muda de endereço por env; o contrato `/cues` continua o mesmo.
- Sem sidecar `.srt`/`.vtt`: a faixa PT-BR continua embutida no MKV.
- Tradução/player somente com AniDeck: flavors sem `ANIME=1` não renderizam translator nem tradução live; o setup falha fechado se `PTBR_SUBS=1`/`PLAYER=1` sem `ANIME=1`.
- Nenhum segredo em argv, URL, log ou artefato. `TRANSLATION_JOB_TOKEN` viaja só em header (`X-Translation-Token`) e env do container; nunca logar.
- Deploy/publicação só pela pipeline do hub (`anideck-release`, `translator-release`; nervature pela pipeline própria). Proibido `docker build`/`docker compose up` manual em produção.
- Nunca podar `hub-executor:trace-95538a3` nem `hub-executor:local`.
- Gate obrigatório antes de concluir: AniDeck `node scripts/gate.sh` → `GATE: PASS`; media-stack `bash scripts/gate-translator.sh`; nervature `cargo test`; smoke do perfil `translator` no pipeline.
- Docs vivos atualizados no mesmo branch: AniDeck `README.md`, `docs/architecture.md`, `docs/contracts.md`, `docs/runbook.md`, `AGENTS.md`; media-stack README/runbook; specs em `~/projects/specs/`.

## Review Focus

- O lease/semáforo precisa impedir dois jobs batch ao mesmo tempo mesmo com duas réplicas do AniDeck: aquisição e claim na mesma transação; lease expirado (`5 min`) volta o job para `queued` com backoff transitório, nunca deixa `running` eterno.
- `no_space` não pode consumir `attempts` nem virar `failure`; backoff `15m → 1h → 6h → 12h` (repete 12h). Falha transitória (`qa_systemic`, `timeout`, `mux_failed`, `unexpected`) tem no máximo 3 tentativas com `1m` e `10m`; `skipped` (`has_pt`, `no_translatable_subtitle`, `original_replaced`) e `done` são terminais para o mesmo fingerprint.
- Callback com `lease_token` antigo (lease expirado e job já reenfileirado) deve ser aceito com 200 e ignorado (`accepted:false`), nunca sobrescrever o job novo.
- O heartbeat do job precisa manter o translator acordado durante jobs longos (o reaper do hub para após 5 min sem acesso) e renovar o lease; ao terminar, para o heartbeat para o translator dormir em ~5 min.
- Live `/cues` não entra na fila batch: se o translator está parado, o AniDeck acorda e encaminha; se o batch está traduzindo, o lock de modelo do translator dá prioridade ao próximo cue live. Erros do translator (`400/413/502/503`) passam intactos para o player.
- Fingerprint `(size, mtime_ns)` é calculado no AniDeck (que monta `/animes`); arquivo ausente ou ilegível não cria job e não derruba import/playback.
- Nenhum caminho novo pode publicar `media.imported` para pedir tradução (o subscriber `translator` sai da topologia); `subtitle.status` passa a ser publicado pelo AniDeck e gravado localmente no callback.
- `TRANSLATOR_URL` do AniDeck em produção aponta para o gate do hub (`http://hub:8091`); o wake explícito (`POST /ephemeral/services/translator/wake`) é tentado antes do POST e um `404` (hub sem ephemeral, ex.: sandbox antigo) segue direto para o translator.

---

## Task 1: AniDeck — migração `translation_jobs` + `translation_lease` e repositório

**Files:**
- Create: `apps/api/src/db/migrations/20261225000001_translation_jobs.ts`
- Modify: `apps/api/src/db/migrations/index.ts`
- Modify: `apps/api/src/db/types.ts`
- Modify: `apps/api/src/db/ports.ts`
- Create: `apps/api/src/db/repositories/translation-jobs.repository.ts`
- Create: `apps/api/src/db/repositories/translation-jobs.repository.spec.ts`
- Modify: `apps/api/src/db/nest.providers.ts`
- Modify: `apps/api/test/db/migrations.spec.ts`

**Interfaces:**
- Consumes: `DatabaseContext`, convenções de migração/repositório existentes.
- Produces:
  - `TranslationJobStatus = 'queued' | 'running' | 'done' | 'skipped' | 'deferred' | 'failed'`
  - `TranslationJob` (`id`, `path`, `fingerprint`, `status`, `reason`, `attempts`, `deferCount`, `priority`, `nextAttemptAt`, `leaseToken`, `leaseExpiresAt`, `lastError`, `createdAt`, `updatedAt`)
  - `TranslationLease` (`name`, `owner`, `expiresAt`)
  - `TranslationJobResult` (`status`, `reason`, `attempts?`, `deferCount?`, `nextAttemptAt?`, `lastError?`)
  - `TranslationJobsRepository` com:
    - `enqueue(input: EnqueueTranslationJob): Promise<{ job: TranslationJob; created: boolean; reset: boolean }>`
    - `requestAgain(path: string, fingerprint: string, at: string): Promise<TranslationJob | null>`
    - `claimDue(owner: string, now: string, leaseTtlMs: number): Promise<ClaimedTranslationJob | null>`
    - `renewLease(name: string, owner: string, expiresAt: string): Promise<boolean>`
    - `releaseLease(name: string, owner: string): Promise<void>`
    - `complete(jobId: string, leaseToken: string, update: TranslationJobResult): Promise<TranslationJob | null>`
    - `recoverExpired(now: string, decide: (job: TranslationJob) => TranslationJobResult): Promise<TranslationJob[]>`
    - `findById(id: string): Promise<TranslationJob | null>`
    - `findByPath(path: string): Promise<TranslationJob | null>`
    - `nextDueAt(): Promise<string | null>`

- [ ] **Step 0: Read `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro e abrir a worktree/branch.**

- [ ] **Step 1: Escrever os testes falhos**

Em `migrations.spec.ts`, adicionar `'translation_jobs'` e `'translation_lease'` em `PLAN_TABLES` e um teste de `down()` que confirma que as duas tabelas somem.

Em `translation-jobs.repository.spec.ts` (usando `createTempDatabase`):

```ts
it('enqueues once per path, resets on fingerprint change and ignores terminal duplicates', async () => {
  const first = await repo.enqueue({ id: 'j1', path: '/animes/x.mkv', fingerprint: '10:100', at: '2026-12-25T10:00:00.000Z' });
  expect(first.created).toBe(true);
  const duplicate = await repo.enqueue({ id: 'j2', path: '/animes/x.mkv', fingerprint: '10:100', at: '2026-12-25T10:01:00.000Z' });
  expect(duplicate.created).toBe(false);
  const claimed = await repo.claimDue('owner-1', '2026-12-25T10:01:00.000Z', 300_000);
  await repo.complete('j1', claimed!.leaseToken, { status: 'done', reason: null });
  // terminal + mesmo fingerprint: não reenfileira
  const terminal = await repo.enqueue({ id: 'j3', path: '/animes/x.mkv', fingerprint: '10:100', at: '2026-12-25T10:02:00.000Z' });
  expect(terminal.created).toBe(false);
  expect(terminal.reset).toBe(false);
  // fingerprint novo: reseta para queued
  const changed = await repo.enqueue({ id: 'j4', path: '/animes/x.mkv', fingerprint: '20:200', at: '2026-12-25T10:03:00.000Z' });
  expect(changed.reset).toBe(true);
  expect(changed.job.status).toBe('queued');
  expect(changed.job.fingerprint).toBe('20:200');
});

it('claims one due job under a single lease and returns null while the lease is live', async () => {
  await repo.enqueue({ id: 'a', path: '/animes/a.mkv', fingerprint: '1:1', at: '2026-12-25T10:00:00.000Z' });
  await repo.enqueue({ id: 'b', path: '/animes/b.mkv', fingerprint: '1:1', at: '2026-12-25T10:00:00.000Z' });
  const first = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
  expect(first?.job.id).toBe('a');
  expect(await repo.claimDue('owner-2', '2026-12-25T10:00:01.000Z', 300_000)).toBeNull();
});

it('recovers an expired lease and rejects a stale callback token', async () => {
  await repo.enqueue({ id: 'a', path: '/animes/a.mkv', fingerprint: '1:1', at: '2026-12-25T10:00:00.000Z' });
  const claimed = await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
  expect(await repo.complete('a', 'stale-token', { status: 'done', reason: null })).toBeNull();
  expect(await repo.complete('a', claimed!.leaseToken, { status: 'done', reason: null })).not.toBeNull();
  await repo.enqueue({ id: 'b', path: '/animes/b.mkv', fingerprint: '1:1', at: '2026-12-25T10:00:00.000Z' });
  await repo.claimDue('owner-1', '2026-12-25T10:00:00.000Z', 300_000);
  const recovered = await repo.recoverExpired('2026-12-25T10:06:00.000Z', (job) => ({
    status: 'deferred', reason: 'retry_wait', attempts: job.attempts + 1,
    nextAttemptAt: '2026-12-25T10:07:00.000Z', lastError: 'lease_expired',
  }));
  expect(recovered.map((job) => job.id)).toEqual(['b']);
  expect((await repo.findById('b'))?.status).toBe('deferred');
});
```

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run test/db/migrations.spec.ts src/db/repositories/translation-jobs.repository.spec.ts`
Expected: FAIL — tabela/repositório não existem.

- [ ] **Step 3: Implementar migração e repositório**

Migração (up):
```sql
create table translation_jobs (
  id text primary key,
  path text not null,
  fingerprint text not null,
  status text not null check (status in ('queued','running','done','skipped','deferred','failed')),
  reason text,
  attempts integer not null default 0,
  defer_count integer not null default 0,
  priority integer not null default 0,
  next_attempt_at text not null,
  lease_token text,
  lease_expires_at text,
  last_error text,
  created_at text not null,
  updated_at text not null
);
create unique index translation_jobs_path_unique on translation_jobs(path);
create index translation_jobs_due on translation_jobs(status, next_attempt_at, priority desc);

create table translation_lease (
  name text primary key,
  owner text not null,
  expires_at text not null
);
```
`down()` dropa índices e tabelas na ordem inversa.

Regras do repositório:
- `enqueue`: dentro de uma transação, procura por `path`. Não existe → insere `queued`, `next_attempt_at=at`, `priority=0`, `created=reset=true`. Existe com mesmo `fingerprint`: `queued`/`running`/`deferred` → sobe `priority` em 1 (não duplica); `done`/`skipped` → ignora; `failed` → reagenda para `at`, `attempts=0`, `priority+1`, `status='queued'`. Existe com fingerprint diferente → reseta `status='queued'`, `attempts=0`, `defer_count=0`, `priority=0`, `next_attempt_at=at`, limpa lease/reason/last_error (`reset=true`).
- `claimDue`: transação; adquire o lease `name='translator'` se ausente ou `expires_at <= now` (`insert ... on conflict do update`); seleciona o job `queued` com `next_attempt_at <= now` ordenado por `priority desc, next_attempt_at asc, created_at asc, path asc`; atualiza para `running`, `lease_token=randomUUID()`, `lease_expires_at=now+ttl`, `updated_at=now`; retorna `{job, leaseToken}`.
- `complete`: `update ... where id=? and status='running' and lease_token=?`; só então libera o lease. Callback velho retorna `null`.
- `recoverExpired`: em transação, seleciona jobs `running` com `lease_expires_at <= now`, aplica `decide(job)` e grava o resultado, libera o lease expirado e devolve os jobs recuperados (o scheduler usa `nextAfterOutcome` com `failure/unexpected` para decidir).
- `nextDueAt`: menor `next_attempt_at` entre `queued`, e menor `lease_expires_at` entre `running`; `null` quando não há trabalho.

Registrar `TRANSLATION_JOBS_REPOSITORY` em `nest.providers.ts`.

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run test/db/migrations.spec.ts src/db/repositories/translation-jobs.repository.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/db/migrations/20261225000001_translation_jobs.ts apps/api/src/db/migrations/index.ts apps/api/src/db/types.ts apps/api/src/db/ports.ts apps/api/src/db/repositories/translation-jobs.repository.ts apps/api/src/db/repositories/translation-jobs.repository.spec.ts apps/api/src/db/nest.providers.ts apps/api/test/db/migrations.spec.ts
git commit -m "add translation jobs and lease tables"
```

---

## Task 2: AniDeck — política pura de job (fingerprint, backoff, terminais, prioridade)

**Files:**
- Create: `apps/api/src/translation/translation.policy.ts`
- Create: `apps/api/src/translation/translation.policy.spec.ts`

**Interfaces:**
- Consumes: nada (funções puras).
- Produces:
  - `export type TranslatorOutcomeStatus = 'ok' | 'skipped' | 'deferred' | 'failure'`
  - `export interface TranslatorOutcome { status: TranslatorOutcomeStatus; reason?: string | null; seconds?: number | null; tvdbId?: number | null }`
  - `export interface JobTransition { status: TranslationJobStatus; reason: string | null; attempts: number; deferCount: number; nextAttemptAt: string; terminal: boolean }`
  - `export const SPACE_BACKOFF_MS: readonly number[] = [900_000, 3_600_000, 21_600_000, 43_200_000]`
  - `export const RETRY_BACKOFF_MS: readonly number[] = [60_000, 600_000]`
  - `export const MAX_ATTEMPTS = 3`
  - `export const TERMINAL_SKIP_REASONS = ['has_pt', 'no_translatable_subtitle', 'original_replaced'] as const`
  - `export const fingerprintOf = (stat: { size: number; mtimeMs: number }): string => \`${stat.size}:${Math.trunc(stat.mtimeMs * 1_000_000)}\``
  - `export const nextAfterOutcome = (job: { attempts: number; deferCount: number }, outcome: TranslatorOutcome, nowMs: number): JobTransition`
  - `export const shouldAcceptPlaybackRequest = (job: TranslationJob | null, fingerprint: string): 'enqueue' | 'prioritize' | 'ignore'`

- [ ] **Step 1: Escrever os testes falhos**

```ts
describe('nextAfterOutcome', () => {
  const now = Date.parse('2026-12-25T12:00:00.000Z');
  it('keeps no_space out of attempts and uses 15m -> 1h -> 6h -> 12h', () => {
    expect(nextAfterOutcome({ attempts: 0, deferCount: 0 }, { status: 'deferred', reason: 'no_space' }, now))
      .toMatchObject({ status: 'deferred', attempts: 0, deferCount: 1, nextAttemptAt: '2026-12-25T12:15:00.000Z', terminal: false });
    expect(nextAfterOutcome({ attempts: 0, deferCount: 3 }, { status: 'deferred', reason: 'no_space' }, now))
      .toMatchObject({ deferCount: 4, nextAttemptAt: '2026-12-26T00:00:00.000Z' });
  });
  it('retries transient failures with 1m and 10m, then fails on the third', () => {
    expect(nextAfterOutcome({ attempts: 0, deferCount: 0 }, { status: 'failure', reason: 'qa_systemic' }, now))
      .toMatchObject({ status: 'deferred', reason: 'retry_wait', attempts: 1, nextAttemptAt: '2026-12-25T12:01:00.000Z' });
    expect(nextAfterOutcome({ attempts: 1, deferCount: 0 }, { status: 'failure', reason: 'timeout' }, now))
      .toMatchObject({ status: 'deferred', reason: 'retry_wait', attempts: 2, nextAttemptAt: '2026-12-25T12:10:00.000Z' });
    expect(nextAfterOutcome({ attempts: 2, deferCount: 0 }, { status: 'failure', reason: 'mux_failed' }, now))
      .toMatchObject({ status: 'failed', reason: 'mux_failed', attempts: 3, terminal: true });
  });
  it('maps ok and skipped to terminal states', () => {
    expect(nextAfterOutcome({ attempts: 1, deferCount: 2 }, { status: 'ok', reason: 'fallback_lines=1/10' }, now))
      .toMatchObject({ status: 'done', reason: 'fallback_lines=1/10', terminal: true });
    expect(nextAfterOutcome({ attempts: 0, deferCount: 0 }, { status: 'skipped', reason: 'no_translatable_subtitle' }, now))
      .toMatchObject({ status: 'skipped', reason: 'no_translatable_subtitle', terminal: true });
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run src/translation/translation.policy.spec.ts`
Expected: FAIL — módulo não existe.

- [ ] **Step 3: Implementar a política**

Regras:
- `ok` → `done`, `reason` vazio vira `null`, terminal.
- `skipped` → `skipped`, `reason` preservado, terminal (inclusive `original_replaced`).
- `deferred` com `reason='no_space'` → incrementa `deferCount`, escolhe `SPACE_BACKOFF_MS[min(deferCount, 3)]`, mantém `attempts`.
- `failure` (ou `deferred` com outro motivo, tratado como transitório) → incrementa `attempts`; se `attempts < 3` → `deferred`, `reason='retry_wait'`, atraso `RETRY_BACKOFF_MS[attempts-1]`; se `attempts >= 3` → `failed`, `reason` original (`qa_systemic|timeout|mux_failed|unexpected`), terminal.
- `fingerprintOf` usa `mtimeMs * 1e6` truncado (nanossegundos equivalentes no Node).
- `shouldAcceptPlaybackRequest`: sem job → `enqueue`; mesmo fingerprint em `queued|running|deferred` → `prioritize`; `failed` → `prioritize` (reagenda, zera attempts); `done|skipped` mesmo fingerprint → `ignore`; fingerprint diferente → `enqueue` (reset).

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run src/translation/translation.policy.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/translation/translation.policy.ts apps/api/src/translation/translation.policy.spec.ts
git commit -m "add translation job policy"
```

---

## Task 3: AniDeck — job service e enfileiramento no import e no playback

**Files:**
- Create: `apps/api/src/translation/translation.service.ts`
- Create: `apps/api/src/translation/translation.service.spec.ts`
- Create: `apps/api/src/translation/translation.module.ts`
- Modify: `apps/api/src/player/player.translation.ts`
- Modify: `apps/api/src/player/player.module.ts`
- Modify: `apps/api/src/player/player.port.ts`
- Modify: `apps/api/src/player/player.subtitle-decision.ts`
- Modify: `apps/api/src/app.module.ts`
- Modify: `apps/api/src/queue/queue.events.ts` (gancho pós-import)
- Test: `apps/api/src/player/player.translation.spec.ts`
- Test: `apps/api/src/player/player.service.spec.ts`

**Interfaces:**
- Consumes: `TranslationJobsRepository` (Task 1), `translation.policy.ts` (Task 2).
- Produces:
  - `TranslationService`:
    - `enqueueForFile(input: { path: string; seriesId?: number; episode?: number; source: 'import' | 'playback' }): Promise<TranslationJob | null>`
    - `requestForPlayback(request: TranslationRequest): Promise<boolean>`
    - `wake(): Promise<void>`
  - `TranslationRequest` perde o uso de `media.imported`; mantém `downloadId`, `seriesId`, `season`, `episode`, `path`, `title`, `revision` (a chave de idempotência passa a ser o `path` + fingerprint no banco; `revision` continua no contrato de playback para docs/testes).
  - `QueueTranslationDispatcher` (novo nome da implementação de `TranslationDispatcherPort`) chama `TranslationService.requestForPlayback`.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

Em `translation.service.spec.ts`, com repositório fake/real temporário e `stat` injetado (`fs.stat` fake):

```ts
it('enqueues an imported library file with its fingerprint', async () => {
  const job = await service.enqueueForFile({ path: '/animes/Show/ep01.mkv', source: 'import' });
  expect(job?.status).toBe('queued');
  expect(job?.fingerprint).toBe('1234:1700000000000000000');
});

it('does not throw when the library file is missing', async () => {
  stat.mockRejectedValueOnce(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
  await expect(service.enqueueForFile({ path: '/animes/gone.mkv', source: 'import' })).resolves.toBeNull();
});

it('playback request prioritizes an existing job instead of publishing media.imported', async () => {
  const publish = vi.fn();
  const dispatcher = new QueueTranslationDispatcher(service);
  await expect(dispatcher.request(request)).resolves.toBe(true);
  expect(publish).not.toHaveBeenCalled();
  expect(service.wake).toHaveBeenCalled();
});
```

Ajustar `player.translation.spec.ts` e `player.service.spec.ts`: o dispatcher não publica mais `media.imported`; os testes de playback verificam que o pedido permanente chama `TranslationService.requestForPlayback` (fake) e que o `reason` continua `translation_request_failed` quando retorna `false`.

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run src/translation/translation.service.spec.ts src/player/player.translation.spec.ts src/player/player.service.spec.ts`
Expected: FAIL — serviço não existe; dispatcher ainda publica `media.imported`.

- [ ] **Step 3: Implementar**

- `TranslationService.enqueueForFile`: `stat(path)`; ENOENT/ilegível → `null` (log debug, nunca lança); monta `fingerprintOf`; chama `repo.enqueue` (ou `requestAgain` conforme `shouldAcceptPlaybackRequest`); agenda `scheduler.wake()` (injetado opcionalmente para quebrar ciclo — ver Task 4; usar interface `TranslationWakePort` com `wake(): Promise<void>`); retorna o job.
- `requestForPlayback`: valida `path` não vazio e absoluto; `enqueueForFile({ path, source: 'playback' })`; `true` se job aceito/priorizado; `false` se stat falhou ou repositório lançou. Log sem token.
- `QueueTranslationDispatcher implements TranslationDispatcherPort` delega para `TranslationService.requestForPlayback`; remove `EVENT_PUBLISHER` do arquivo e o comentário de `media.imported`.
- Gancho no import: em `QueueEventService` (ou no ponto onde `media.imported` é publicado após sucesso do import), chamar `translation.enqueueForFile({ path, source: 'import' })` em best effort (`try/catch` loga e segue); o import nunca falha por causa da tradução. Injetar `TranslationService` opcional (`@Optional()`) para não quebrar construções de teste existentes.
- `player.port.ts`: atualizar o comentário de `TranslationRequest` (não é mais `media.imported`).
- `TranslationModule` exporta `TranslationService`, `TranslationJobsRepository` e registra providers; importar no `AppModule`.

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run src/translation/translation.service.spec.ts src/player/player.translation.spec.ts src/player/player.service.spec.ts src/queue/queue.events.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/translation apps/api/src/player/player.translation.ts apps/api/src/player/player.module.ts apps/api/src/player/player.port.ts apps/api/src/player/player.subtitle-decision.ts apps/api/src/app.module.ts apps/api/src/queue/queue.events.ts apps/api/src/player/player.translation.spec.ts apps/api/src/player/player.service.spec.ts
git commit -m "enqueue translation jobs from import and playback"
```

---

## Task 4: AniDeck — executor client, scheduler com lease, heartbeat, callback e `subtitle.status`

**Files:**
- Create: `apps/api/src/translation/translator-executor.client.ts`
- Create: `apps/api/src/translation/translator-executor.client.spec.ts`
- Create: `apps/api/src/translation/translation.scheduler.ts`
- Create: `apps/api/src/translation/translation.scheduler.spec.ts`
- Create: `apps/api/src/translation/translation.controller.ts`
- Create: `apps/api/src/translation/translation.controller.spec.ts`
- Modify: `apps/api/src/config/config.ts` (novos knobs)
- Modify: `apps/api/src/translation/translation.module.ts`
- Test: `apps/api/test/config.spec.ts` (ou `config/deployment-env.spec.ts`)

**Interfaces:**
- Consumes: Tasks 1–3; `APP_CONFIG`, `EventPublisherPort`, `QueueEventService.recordSubtitleStatus`.
- Produces:
  - `TranslatorExecutorClient`:
    - `wake(): Promise<'woken' | 'not_managed'>` — `POST {hubUrl}/ephemeral/services/translator/wake` (timeout 70 s); `200` → `woken`; `404` → `not_managed`; outro/erro → lança `TranslatorUnavailableError`.
    - `submit(job: { jobId: string; leaseToken: string; path: string; fingerprint: string }): Promise<'accepted' | 'busy'>` — `POST {translatorUrl}/jobs` com header `X-Translation-Token`? Não: o token do job vai no header para o translator? O translator recebe o token por env; o AniDeck não precisa enviar token no submit. O callback usa o token compartilhado. `202` → `accepted`; `409` → `busy`; outro/erro → lança.
    - `health(): Promise<boolean>` — `GET {translatorUrl}/health` (timeout 5 s), usado pelo heartbeat.
    - `cues(body: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }>` — encaminha para `{translatorUrl}/cues` (Task 5).
  - `TranslationScheduler` (implements `OnApplicationBootstrap`, `OnModuleDestroy`, `TranslationWakePort`):
    - timer único `unref`, `drainChain`, `inFlight` single-flight, `clock` injetável (`TranslationClock` igual ao `OutboxClock`).
    - `wake()`, `whenIdle()`, `tick()` (usado em teste com relógio determinístico).
  - `TranslationController`:
    - `POST /api/v1/events/translation-job` — callback do translator; header `X-Translation-Token`; body `{ job_id, lease_token, status, reason?, seconds?, tvdb_id? }`; 401 token inválido; 200 `{ ok: true, accepted: boolean }`.
    - (Task 5 adiciona `/api/v1/translator/cues` no mesmo controller.)
  - Config:
    - `TRANSLATION_JOB_TOKEN` (default `''`; callback responde 503 se vazio? não: 401 sempre se não configurado)
    - `TRANSLATION_LEASE_TTL_MS` default `300000`
    - `TRANSLATION_HEARTBEAT_MS` default `60000`
    - `TRANSLATION_EPHEMERAL_NAME` default `translator`
    - `TRANSLATOR_URL` continua existindo; em prod aponta para o gate do hub.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

`translator-executor.client.spec.ts`:
- wake 200 → `woken`; wake 404 → `not_managed`; wake 502 → lança.
- submit 202 → `accepted`; 409 → `busy`; 500 → lança.
- health 200 → true; timeout → false.
- conferir que o header `X-Translation-Token` não aparece em URL/log (o submit não carrega token; o callback é testado no controller).

`translation.scheduler.spec.ts` (relógio fake, repositório real temporário, client fake):
- enfileira job devido → `tick()` → job `running`, `client.wake` chamado antes de `submit`, `submit` recebe `jobId/leaseToken/path/fingerprint`; publica `subtitle.status` `translating` com `{status:'translating', file:path, reason:''}`.
- `submit` retorna `busy` → lease liberado, job volta `queued` com `next_attempt_at = now + 30s`, `attempts` inalterado.
- `wake`/`submit` lança → lease liberado, `attempts+1`, `deferred/retry_wait` 1m; terceira falha → `failed` e publica `failure`.
- callback `ok` com lease correto → job `done`, lease liberado, `QueueEventService.recordSubtitleStatus` chamado e `EventPublisher.publish('subtitle.status', payload)` chamado com `{event:'translation', source:'anideck', status:'ok', file, path, reason, seconds, tvdb_id}`.
- callback `deferred/no_space` → job `deferred`, `defer_count+1`, `attempts` inalterado, `next_attempt_at` 15m; publica `subtitle.status` `deferred`.
- callback com lease velho → 200 `accepted:false`, job inalterado, nada publicado.
- lease expirado (`now > lease_expires_at`) → `recoverExpired` antes do claim, job `deferred/retry_wait`, `attempts+1`.
- heartbeat: job `running` com relógio avançando 60 s → `renewLease` chamado e `client.health` chamado; após callback, nenhum heartbeat novo.

`translation.controller.spec.ts`:
- sem header/ token errado → 401.
- token certo e lease válido → 200 `{ok:true, accepted:true}`.
- token certo e job desconhecido/lease inválido → 200 `{ok:true, accepted:false}`.
- token nunca aparece em log (spy no logger).

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run src/translation/translator-executor.client.spec.ts src/translation/translation.scheduler.spec.ts src/translation/translation.controller.spec.ts`
Expected: FAIL — classes não existem.

- [ ] **Step 3: Implementar**

`TranslatorExecutorClient`:
- `wake`: usa `fetchWithTrace`; `AbortSignal.timeout(70_000)`; 404 → `not_managed`; 200 → `woken`; qualquer outro status ou erro de rede → `TranslatorUnavailableError` (mensagem sem token).
- `submit`: `POST ${translatorUrl}/jobs` com JSON `{ job_id, lease_token, path, fingerprint }`; timeout 10 s; 202/409 tratados; erro lança.
- `health`: `GET ${translatorUrl}/health`; 200 e `status==='ok'` → true; qualquer falha → false (nunca lança).

`TranslationScheduler`:
- `onApplicationBootstrap`: `await this.tick(); await this.scheduleNext();` (erros logados, nunca derrubam o boot).
- `tick()` (serializado em `drainChain`):
  1. `now = new Date(clock.now()).toISOString()`; `recoverExpired(now, nextAt)` (lease expirado conta como falha transitória; se `attempts+1 >= 3` → `failed/unexpected`, senão `deferred/retry_wait` 1m/10m).
  2. Se não há job local em `inFlight`: `claimDue(owner, now, leaseTtlMs)`; se nulo, termina.
  3. `await executor.wake()` (404 segue); `await executor.submit(...)`.
  4. `accepted`: registra `runningJob = {jobId, leaseToken}`, inicia heartbeat (`setTimeout` unref encadeado a cada `heartbeatMs`: `renewLease(name, owner, now+leaseTtlMs)` e `executor.health()`; erro de health só loga), publica `subtitle.status` `translating`, retorna (callback fecha o job). `busy`: `releaseLease` + `reschedule(jobId, now+30_000)`; `wake`/`submit` lança: `releaseLease` + transição transitória (`nextAfterOutcome` com `status:'failure', reason:'unexpected'`) e publica `deferred` ou `failure` conforme a transição.
- Callback handler (`complete`): `repo.complete(job_id, lease_token, ...)`; se `null` → `{accepted:false}`; senão para heartbeat se for o job ativo, aplica `nextAfterOutcome` (para `ok/skipped/deferred/failure`), grava estado/reason/attempts/defer/nextAttempt, publica `subtitle.status` (status mapeado: `done`→`ok`, `skipped`→`skipped`, `deferred`→`deferred`, `failed`→`failure`; reason conforme transição) e chama `recordSubtitleStatus({ status, file: path, path, reason, seconds, tvdb_id })` em best effort; `wake()`.
- `scheduleNext`: limpa timer; consulta `nextDueAt`; se null não agenda; senão `setTimeout(unref)` para `max(0, due-now)`; `onModuleDestroy` limpa timer/heartbeat e marca `closed`.
- `whenIdle()` para testes: aguarda `drainChain` e timers manuais.
- Publicação: helper `publishStatus(job, status, reason, seconds?, tvdbId?)` usa `EventPublisherPort.publish('subtitle.status', payload)`; falha do hub loga e não desfaz o estado local.

`TranslationController`:
- `@Post('api/v1/events/translation-job')` com `@Headers('x-translation-token')`; comparação `timingSafeEqual` quando configurado (string vazia → sempre 401); valida body (`job_id`, `lease_token`, `status` em `ok|skipped|deferred|failure`); 200 com `{ok:true, accepted}`.
- Sem token em log.

Config: adicionar leitura/validação em `config.ts` e defaults; atualizar `deployment-env.spec.ts` para os novos nomes (sem valores secretos).

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run src/translation src/config`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/translation apps/api/src/config apps/api/test/config
git commit -m "add translation scheduler lease heartbeat and callback"
```

---

## Task 5: AniDeck — `POST /api/v1/translator/cues` (live via AniDeck, prioridade sobre batch)

**Files:**
- Modify: `apps/api/src/translation/translation.controller.ts`
- Modify: `apps/api/src/translation/translator-executor.client.ts`
- Modify: `apps/api/src/translation/translation.scheduler.ts`
- Test: `apps/api/src/translation/translation.controller.spec.ts`
- Test: `apps/api/src/translation/translator-executor.client.spec.ts`

**Interfaces:**
- Consumes: `TranslatorExecutorClient.cues`, `TranslationScheduler` (para adiar dispatch batch? ver regra).
- Produces:
  - `POST /api/v1/translator/cues` — body `{ cues: [{ id, start, end, text }] }`; resposta e status codes idênticos ao contrato do translator (`200 {cues, model}`, `400`, `413`, `502`, `503`); headers CORS iguais aos do translator (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Allow-Methods: POST, OPTIONS`); `OPTIONS /api/v1/translator/cues` → 204.
  - `TranslationScheduler.noteLiveCue(atMs)` — registra última atividade live; o scheduler não inicia novo job batch enquanto `now - lastLiveCueAt < 2_000 ms` (evita disputar o modelo com o player); `nextDueAt` considera `lastLiveCueAt + 2_000`.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

`translation.controller.spec.ts`:
- `POST /api/v1/translator/cues` com cues válidos → cliente `cues` chamado com o mesmo body e timeout 30 s; resposta 200 repassada; `scheduler.noteLiveCue` chamado.
- cliente retorna 503 `{error:'model_not_loaded'}` → resposta 503 com mesmo body.
- cliente retorna 413/400/502 → status e body repassados intactos.
- cliente lança (translator fora/`wake` falhou) → 503 `{error:'model_not_loaded'}` (o player mantém a legenda original; nunca 500).
- `OPTIONS` → 204 com headers CORS.
- corpo sem `cues` → 400 antes de chamar o cliente.

`translator-executor.client.spec.ts`:
- `cues` chama `{translatorUrl}/cues`; em erro de rede lança `TranslatorUnavailableError` (o controller converte em 503).

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run src/translation/translation.controller.spec.ts src/translation/translator-executor.client.spec.ts`
Expected: FAIL — rota inexistente.

- [ ] **Step 3: Implementar**

- Controller: rota `@Post('api/v1/translator/cues')` e `@Options(...)`; usa `@Req()` para ler body bruto? Mais simples: `@Body() body: unknown` (Nest já parseia JSON; corpo > 4 MiB deve ser rejeitado com 413 antes de alocar — verificar se o limite global do Nest permite; se não, ler `req` com limite ou aceitar o 413 do translator repassado). Para preservar `413` por tamanho, encaminhar o corpo já parseado e deixar o translator validar `cues`/tamanho; se o body do Nest rejeitar por tamanho, responder 413 `{error:'corpo grande demais'}`.
- Antes de encaminhar: `await scheduler.noteLiveCue(Date.now())` (que chama `executor.wake()` em best effort, sem lançar); depois `executor.cues(body, 30_000)`; mapear `TranslatorUnavailableError` para `503 {error:'model_not_loaded'}`.
- `TranslatorExecutorClient.cues`: `fetchWithTrace(`${translatorUrl}/cues`, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })`; lê JSON (tolerante a não-JSON); devolve `{status, body}`; erro de rede lança `TranslatorUnavailableError`.
- `TranslationScheduler.noteLiveCue(atMs)`: atualiza `lastLiveCueAt`; chama `wake()` em best effort; `drainDue` e `scheduleNext` respeitam a janela de 2 s (se um job batch já está `running`, não interrompe; o translator resolve a prioridade no lock de modelo — Task 8).
- Atualizar `player` env no compose (Task 9) para `TRANSLATOR_URL=http://anideck:8481/api/v1/translator`.

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run src/translation`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/translation
git commit -m "route live translation cues through AniDeck"
```

---

## Task 6: AniDeck — contrato, docs e ajustes de playback/UI

**Files:**
- Modify: `contracts/hub/topics/subtitle.status.v1.schema.json` (descrição/`reason` documentados; campos aditivos se necessário)
- Modify: `docs/contracts.md` (seção de playback, runtime configuration, `subtitle.status`, `/api/v1/translator/cues`, callback)
- Modify: `docs/architecture.md`, `docs/runbook.md`, `README.md`, `AGENTS.md`
- Modify: `apps/web` somente se algum helper de rótulo precisar de ajuste (não adicionar componente novo)
- Test: `apps/api/test/contract/*.spec.ts`, `apps/web` specs existentes

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces: contrato documentado: AniDeck é produtor de `subtitle.status`; `media.imported` não pede mais tradução; `POST /api/v1/translator/cues` é a rota do player; `TRANSLATION_JOB_TOKEN`, `TRANSLATOR_URL` (gate), `TRANSLATION_LEASE_TTL_MS`, `TRANSLATION_HEARTBEAT_MS`, `TRANSLATION_EPHEMERAL_NAME`.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever/ajustar testes de contrato falhos**

- Em `apps/api/test/contract/subscribers.spec.ts`/`hub-topology.spec.ts`: garantir que `subtitle.status` não tem subscriber `api-subtitle-status` apontando para o próprio AniDeck (ou que o contrato documentado não exige isso), e que `media.imported` não lista o translator como subscriber em `infra/sandbox/events.json` (ajustar sandbox na Task 9; o teste pode referenciar o arquivo do sandbox).
- Em `apps/api/test/config/deployment-env.spec.ts`: novos envs listados e validados.
- Teste de contrato de `subtitle.status` schema: `deferred` e reasons `no_space|retry_wait` aceitos; payload publicado pelo AniDeck tem `event:'translation'`, `source:'anideck'`, `status`, `file`, `path`, `reason`, `seconds`, `tvdb_id`.

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run test/contract test/config/deployment-env.spec.ts`
Expected: FAIL nos pontos ainda não atualizados.

- [ ] **Step 3: Atualizar contrato/docs**

- `docs/contracts.md`: substituir a descrição de que o translator publica `subtitle.status`; documentar o callback `POST /api/v1/events/translation-job` (header `X-Translation-Token`, body, 200 `accepted`), a fila/estado no AniDeck (`translation_jobs`), backoff, lease/semáforo, `translating` publicado no dispatch, e `POST /api/v1/translator/cues` como proxy do player.
- `docs/architecture.md`: fluxo em cinco passos do control plane (import/play → job → scheduler/lease → hub wake/gate → translator executor → callback → status/playback).
- `docs/runbook.md`: comandos de observação (SQLite `translation_jobs`, `GET /ephemeral/services` no hub, wake/sleep, logs), recuperação de lease, deploy pelas pipelines.
- `README.md`/`AGENTS.md`: invariantes atualizados (sem `media.imported` para tradução; `TRANSLATOR_URL` aponta para o gate; `/cues` via AniDeck).
- `contracts/hub/topics/subtitle.status.v1.schema.json`: manter compatibilidade; documentar `reason` `no_space|retry_wait|has_pt|no_translatable_subtitle|original_replaced|qa_systemic|timeout|mux_failed|unexpected` e `fallback_lines=N/M`; status `ok|skipped|deferred|failure|translating`.

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run test/contract test/config`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add contracts docs README.md AGENTS.md apps/api/test
git commit -m "document translation control plane contract"
```

---

## Task 7: media-stack — translator como executor sem fila própria (`/jobs` + callback)

**Files:**
- Modify: `translator/app.py`
- Modify: `translator/Dockerfile` (se necessário para `ANIDECK_CALLBACK_URL`/token env, sem estado SQLite)
- Delete/Replace: `translator/test-queue.py` → `translator/test-executor.py`
- Modify: `translator/test-qa-fallback.py`, `translator/test-cues.py` (ajustar imports/constantes se moverem)
- Modify: `translator/test-compose-config.sh` (Task 9 junto com compose)

**Interfaces:**
- Consumes: `translate-episode.sh` e `subtitle_source.py` existentes; `Outcome`/mapeamento rc→status existente em `app.py`.
- Produces:
  - `GET /health` → `200 {"status":"ok","busy":false}` (mantém `status=ok` exigido pelo deploy).
  - `POST /jobs` — body `{job_id, lease_token, path, fingerprint}`; 202 `{accepted:true, job_id}`; 409 `{error:'busy'}` se já há job batch ativo; 400 JSON/path inválido. Executa em thread; um único job batch por vez.
  - Callback para `ANIDECK_CALLBACK_URL` (default `http://anideck:8481/api/v1/events/translation-job`) com header `X-Translation-Token: $TRANSLATION_JOB_TOKEN` e body `{job_id, lease_token, status, reason, seconds, tvdb_id}`; retry 5 tentativas (2 s, 5 s, 10 s, 20 s, 30 s) em erro de rede/5xx; nunca loga token.
  - Removidos: `POST /events`, `GET/POST /translate`, fila SQLite (`jobs`), `processo_worker`, `recupera_boot`, `enfileira`, `reivindica`, `finaliza`, `executa_proximo_job`, `publica_status` (publicação passa ao AniDeck).
  - Mantidos: `POST /cues` (contrato atual), limpeza de órfãos no boot e antes de cada job, preflight de espaço, rascunho `/work`, timeout 1800 s, mapeamento de rc do script para outcome (`ok`, `skipped has_pt|no_translatable_subtitle|original_replaced`, `deferred no_space`, `failure qa_systemic|timeout|mux_failed|unexpected`).
  - Sinais: handler de SIGTERM/SIGINT encaminha para o subprocesso do script (para o `trap` limpar temporários) e não inicia novo job.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

`translator/test-executor.py` (python3 unittest/pytest style conforme os testes atuais):
- `POST /jobs` com path relativo → 400; JSON inválido → 400.
- `POST /jobs` com job válido (script fake via `TRANSLATE_SCRIPT` que toca um arquivo e sai 0) → 202; callback fake recebe `{job_id, lease_token, status:'ok', ...}` e header `X-Translation-Token` correto; `/health` volta `busy:false`.
- segundo `POST /jobs` enquanto o primeiro está em execução (script fake bloqueia em um arquivo de lock) → 409; após terminar, novo job → 202.
- script sai 5 (`NO_SPACE`) → callback `status:'deferred', reason:'no_space'`; sai 6 → `failure/qa_systemic`; sai 7 → `failure/mux_failed`; timeout → `failure/timeout`; arquivo ausente → `skipped/no_translatable_subtitle`; faixa PT existente → `skipped/has_pt` (reusar fixtures/helpers existentes).
- callback falha nas 2 primeiras tentativas (fake server 500) e responde 200 na terceira → o executor não derruba o job nem repete a tradução.
- `POST /events` e `/translate` respondem 404.
- boot limpa `.translate.tmp.mkv`/`.translate.src.srt` órfãos com mais de 6 h e rascunhos com mais de 24 h (reusar teste existente adaptado).
- token não aparece em `log()` (capturar stdout/stderr).

- [ ] **Step 2: Rodar e ver falhar**

`cd /home/ravi/projects/.worktrees/media-stack-translator-executor && python3 -m pytest translator/test-executor.py -q` (ou `python3 translator/test-executor.py` conforme estilo atual).
Expected: FAIL — `/jobs` não existe e endpoints antigos ainda respondem.

- [ ] **Step 3: Implementar**

- Refatorar `app.py`: manter helpers de tradução/QA/limpeza/preflight; trocar a fila SQLite por `ExecutorState` em memória (`lock`, `busy`, `job_id`, `lease_token`, `started_at`); `POST /jobs` valida e dispara `threading.Thread(target=executa_job, ...)`; `executa_job` chama `precheca_arquivo`/`traduzir`, monta `Outcome`, envia callback com retry e libera `busy` no `finally`.
- `executa_job` confere fingerprint atual antes de começar? Opcional: se o arquivo sumiu → `skipped original_replaced`; o AniDeck já valida fingerprint no enqueue; o script já trata `original_replaced`.
- Callback: `urllib.request` com timeout 10 s, header `X-Translation-Token`; nunca loga header/token; body JSON com `ensure_ascii=False`.
- Remover variáveis `HUB_URL`/`HUB_PRODUCER`/`TRANSLATOR_STATE_DB` do código; ler `ANIDECK_CALLBACK_URL`, `TRANSLATION_JOB_TOKEN`, `TRANSLATOR_SCRATCH_DIR`, `TRANSLATE_SCRIPT`, `TRANSLATOR_TIMEOUT`.
- `GET /health` responde `{"status":"ok","busy":bool}` (sem `queue`).
- Atualizar testes existentes que importavam funções removidas (ex.: `test-qa-fallback.py`/`test-cues.py`) para importar apenas o que permanece; manter cobertura de QA e cues.

- [ ] **Step 4: Rodar e ver passar**

`python3 translator/test-executor.py && python3 translator/test-cues.py && python3 translator/test-qa-fallback.py && python3 translator/test-subtitle-source.py`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add translator/app.py translator/Dockerfile translator/test-executor.py translator/test-queue.py translator/test-qa-fallback.py translator/test-cues.py
git commit -m "turn translator into stateless job executor"
```

---

## Task 8: media-stack — prioridade de `/cues` ao vivo sobre o batch no lock do modelo

**Files:**
- Modify: `translator/app.py`
- Create: `translator/test-priority.py`
- Modify: `translator/test-cues.py` (se o lock mudar assinatura)

**Interfaces:**
- Consumes: `traduz_cues`, `traduz_texto`, `TRADUZ` (motor Argos) e o handler `/cues` da Task 7.
- Produces:
  - `PrioridadeModelo` (Condition) com `acquire_live()`, `acquire_batch()`, `release()`; o batch adquire/release **por cue** (ou por lote curto) e cede a vez quando há live esperando; o live adquire por request.
  - `traduz_texto(..., prioridade=...)`/`traduz_cues` usam o lock; o handler `/cues` adquire `acquire_live`; o worker batch usa `acquire_batch` por cue.
  - `/cues` continua respondendo mesmo com batch em andamento (não bloqueia atrás do job inteiro).

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

`translator/test-priority.py`:
- Fake model com `Event`/`Barrier`: inicia batch com 3 cues; na primeira cue, sinaliza que está traduzindo e bloqueia; dispara `/cues` (live) em thread; libera a primeira cue; assert que o live completa **antes** da segunda cue do batch (ordem registrada pelo fake model: `batch-cue1`, `live`, `batch-cue2`, ...).
- Dois lives simultâneos + batch: batch não adquire entre eles enquanto houver live esperando.
- Sem batch: live não espera (adquire direto).
- Timeout/erro do live libera o lock (batch continua depois).

- [ ] **Step 2: Rodar e ver falhar**

`python3 translator/test-priority.py`
Expected: FAIL — não existe prioridade; live fica atrás do batch (ou deadlock/concorrência sem lock).

- [ ] **Step 3: Implementar**

```python
class PrioridadeModelo:
    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._batch = False
        self._live_waiting = 0
    def acquire_live(self) -> None:
        with self._cond:
            self._live_waiting += 1
            try:
                while self._batch:
                    self._cond.wait()
            finally:
                self._live_waiting -= 1
    def acquire_batch(self) -> None:
        with self._cond:
            while self._batch or self._live_waiting > 0:
                self._cond.wait()
            self._batch = True
    def release(self) -> None:
        with self._cond:
            self._batch = False
            self._cond.notify_all()
```
- `traduz_texto` aceita `lock: PrioridadeModelo | None` e `modo: 'live'|'batch'`; no batch, cada cue chama `acquire_batch`/`release` ao redor de `traduz_argos`; no live, `acquire_live` por request (ou por cue, mantendo a ordem).
- No `Handler._cues`, usar o lock global `PRIORIDADE`; no worker batch, usar `modo='batch'`.
- Testes existentes de cues continuam passando sem mudança de contrato HTTP.

- [ ] **Step 4: Rodar e ver passar**

`python3 translator/test-priority.py && python3 translator/test-cues.py && python3 translator/test-executor.py`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add translator/app.py translator/test-priority.py translator/test-cues.py
git commit -m "prioritize live cues over batch translation"
```

---

## Task 9: media-stack — compose/render/events/setup (AniDeck-only, translator efêmero, player via AniDeck)

**Files:**
- Modify: `docker-compose.translator.yml`
- Modify: `docker-compose.player.yml`
- Modify: `docker-compose.anime.yml`
- Modify: `scripts/events.json`
- Modify: `scripts/events-render.py`
- Modify: `setup.sh`
- Modify: `translator/test-compose-config.sh`
- Modify: `executor/tests/translator-contract.test.sh` (se aplicável)
- Modify: `infra/sandbox` equivalente no AniDeck (Task 12)

**Interfaces:**
- Consumes: Tasks 5, 7, 8.
- Produces:
  - `docker-compose.translator.yml`: sem `translator_state:/state`; mantém `translator_work:/work`; env `TRANSLATOR_SCRATCH_DIR=/work`, `ANIDECK_CALLBACK_URL=${ANIDECK_CALLBACK_URL:-http://anideck:8481/api/v1/events/translation-job}`, `TRANSLATION_JOB_TOKEN=${TRANSLATION_JOB_TOKEN:-}`, `SONARR_URL`, `SONARR_API_KEY`, `TZ`; remove `HUB_URL`, `HUB_PRODUCER`, `TRANSLATOR_STATE_DB`; `restart: "no"` (hub para/inicia; `compose up` não deve religar em loop); mantém `image: ${TRANSLATOR_IMAGE:-translator:local}`, `pull_policy: missing`, alias `translator`, `networks: media_net`.
  - `docker-compose.player.yml`: remove `depends_on: translator`; `TRANSLATOR_URL=${PLAYER_TRANSLATOR_URL:-http://anideck:8481/api/v1/translator}`; comentário atualizado (live passa pelo AniDeck; 503 mantém legenda original).
  - `docker-compose.anime.yml`: adiciona `TRANSLATOR_URL: ${ANIDEK_TRANSLATOR_URL:-http://hub:8091}`, `TRANSLATION_JOB_TOKEN: ${TRANSLATION_JOB_TOKEN:-}`, `TRANSLATION_EPHEMERAL_NAME: ${TRANSLATION_EPHEMERAL_NAME:-translator}`; comentários sobre gate/ephemeral.
  - `scripts/events.json`: remove subscriber `translator` de `media.imported`; remove producer `translator`; atualiza descrição de `subtitle.status` (produtor AniDeck; sem subscriber `api-subtitle-status` no flavor anime? remover o subscriber do bloco base e deixar tópico para observabilidade); adiciona bloco opt-in `translator` com `ephemeral_services` (ou campos para render).
  - `events-render.py`: quando o serviço `translator` está presente no flavor (`--with translator`/`PTBR_SUBS=1`), injeta `ephemeral_services` com `{name:'translator', namespace:<namespace>, containers:[<container resolvido>], target_url:'http://translator:8080', gate_port:8091, idle_after_seconds:300, wake_timeout_ms:60000, health_path:'/health'}`; quando ausente, omite a seção. Argumentos `--translator-container <nome>` e `--translator-gate-port <porta>` (default 8091). Sem segredo no JSON.
  - `setup.sh`: valida `ANIME=1` obrigatório quando `PTBR_SUBS=1` ou `PLAYER=1`; inclui `docker-compose.translator.yml` somente com `ANIME=1` e `PTBR_SUBS=1`; gera `TRANSLATION_JOB_TOKEN` no `.env` (como `PLAYER_TOKEN`) quando o translator está habilitado; exporta `TRANSLATION_JOB_TOKEN`, `ANIDECK_CALLBACK_URL` e `TRANSLATOR_CONTAINER=${NAME_PREFIX:-}translator` para o render; passa `--translator-container` ao `events-render.py`.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes falhos**

- `translator/test-compose-config.sh`: render real base + overlay translator; asserts: sem `translator_state`; sem `TRANSLATOR_STATE_DB`; com `ANIDECK_CALLBACK_URL` e `TRANSLATION_JOB_TOKEN`; `TRANSLATOR_SCRATCH_DIR=/work`; sem `HUB_URL`; `restart: "no"`; `docker compose config` sai 0.
- `executor/tests/translator-contract.test.sh` (ou novo teste shell de render): `events-render.py` com translator presente gera `ephemeral_services` com `idle_after_seconds=300`, `gate_port=8091`, container correto; sem translator, seção ausente; `media.imported` sem subscriber `translator`; `subtitle.status` sem `api-subtitle-status`.
- Teste shell para `setup.sh`: `PTBR_SUBS=1` sem `ANIME=1` sai não-zero com mensagem; `ANIME=1 PTBR_SUBS=1` aceita e inclui overlay.
- Teste de `docker-compose.player.yml` renderizado: `TRANSLATOR_URL` aponta para `http://anideck:8481/api/v1/translator` por default; sem `depends_on` do translator.

- [ ] **Step 2: Rodar e ver falhar**

`bash translator/test-compose-config.sh` e o teste de render/setup.
Expected: FAIL.

- [ ] **Step 3: Implementar compose/render/setup/events**

Seguir Interfaces acima. Atenção:
- `events.json` blocos opt-in (`anime`/`deploy`) são descartados pelo render; o bloco `translator` deve ser tratado como opt-in ou o render injeta direto a partir de flags; documentar no docstring do script.
- Não tocar `BACKLOG.md` nem `nginx/nginx.conf` pré-existentes.
- `docker-compose.translator.yml` sem IP fixo (mantém o já existente), sem `restart: unless-stopped`.
- Em `setup.sh`, o token é gerado com `openssl rand -hex 32` (ou equivalente já usado para `PLAYER_TOKEN`), gravado só no `.env` do stack (nunca em log/argv).

- [ ] **Step 4: Rodar e ver passar**

`bash translator/test-compose-config.sh && bash <teste-render-setup>`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docker-compose.translator.yml docker-compose.player.yml docker-compose.anime.yml scripts/events.json scripts/events-render.py setup.sh translator/test-compose-config.sh executor/tests
git commit -m "wire translator executor through AniDeck and hub ephemeral service"
```

---

## Task 10: nervature — reaper para também container de serviço efêmero em `idle`

**Files:**
- Modify: `src/ephemeral.rs`
- Test: testes Rust em `src/ephemeral.rs` ou `tests/`

**Interfaces:**
- Consumes: `EphemeralManager.reap_once`, `Docker` (bollard), `EphemeralState`.
- Produces: no reaper (a cada 15 s), além de `Running` ocioso por `idle_after_seconds`, um serviço em `Idle` cujo container esteja rodando (ex.: `compose up` religou o translator) é parado (`sleep`/`stop_container`) para o container não ficar 24 h ligado após restart do stack. Serviço em `Starting`/`Running` não é tocado pelo novo ramo; `Error`/`Disabled` não.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever o teste falho**

Extrair a decisão pura (ex.: `fn idle_container_should_stop(state: EphemeralState, container_running: bool) -> bool`) e testar:
- `Idle` + running → true; `Idle` + parado → false; `Running` + running → false (o ramo Running usa `last_access`); `Starting` + running → false; `Disabled` + running → false.
Teste do `reap_once` com fake/injeção do estado do container se o harness permitir; se não, testar a função pura + o caminho que a chama por inspeção de código? Preferir harness real se existir; caso contrário, cobrir a função pura e adicionar log no reaper.

- [ ] **Step 2: Rodar e ver falhar**

`cd /home/ravi/projects/.worktrees/nervature-ephemeral-translator && cargo test ephemeral`
Expected: FAIL — função não existe.

- [ ] **Step 3: Implementar**

- Em `reap_once`, para cada runtime em `Idle`, verificar `docker.inspect_container(container)`; se `State.Running == true`, chamar `sleep(name)` (que seta `Stopping`→`Idle` e para os containers). Best effort; erros logam em debug e não mudam o estado para `Error`.
- Não alterar `idle_after_seconds` mínimo (30) nem o gate.
- Atualizar README/runbook do nervature se documentar o reaper.

- [ ] **Step 4: Rodar e ver passar**

`cargo test ephemeral`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ephemeral.rs README.md
git commit -m "stop idle ephemeral containers on reap"
```

---

## Task 11: media-stack — pipeline `translator-release` com smoke do contrato `/jobs` + callback

**Files:**
- Modify: `executor/scripts/pipeline-smoke-image.sh` (perfil `translator`)
- Modify: `scripts/gate-translator.sh`
- Modify: `executor/tests/translator-contract.test.sh`
- Modify: `scripts/events.json` (`translator-release` env do smoke, se necessário)
- Modify: `translator/Dockerfile` (se o smoke precisar de `curl`/python; já tem python3)

**Interfaces:**
- Consumes: Tasks 7–9.
- Produces: smoke do perfil `translator`:
  1. sobe o container `translator` com `ANIDECK_CALLBACK_URL=http://127.0.0.1:8481/api/v1/events/translation-job`, `TRANSLATION_JOB_TOKEN=smoke-token`, `TRANSLATOR_SCRATCH_DIR=/work`;
  2. sobe sidecar fake AniDeck na mesma network namespace (python3 na imagem, porta 8481) que grava os POSTs em `/tmp/anideck-callbacks.jsonl` e valida o header `X-Translation-Token`;
  3. gera fixture MKV pequena com ffmpeg externo (faixas `Letreiro` e `Dialogue` com 6 falas de prosa), copia para `/tmp/smoke-ep.mkv`, `chown 1000:1000` via `docker exec -u 0`;
  4. `GET /health` 200 com `.status=="ok"` e `.busy==false`;
  5. `POST /jobs` `{job_id:"smoke", lease_token:"smoke-lease", path:"/tmp/smoke-ep.mkv", fingerprint:"..."}` esperando 202;
  6. aguarda callback com `job_id=="smoke"`, `lease_token=="smoke-lease"`, `status=="ok"` para o path; exige faixa PT-BR via ffprobe dentro do container e ausência de `/tmp/.translate.tmp.mkv`;
  7. `POST /events` e `/translate` retornam 404;
  8. falha nomeada e exit 1 em qualquer check.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Atualizar `scripts/gate-translator.sh` para rodar `test-executor.py`, `test-priority.py`, `test-cues.py`, `test-qa-fallback.py`, `test-subtitle-source.py`, `test-ffprobe-env.py`, `test-compose-config.sh`, `test-translate-script.sh`; rodar antes do build no pipeline.**

- [ ] **Step 2: Escrever/ajustar o smoke e o teste de contrato falhos**

`executor/tests/translator-contract.test.sh` atualizado: procura `POST /jobs`, callback, ausência de `/events`/`/translate`; roda contra a imagem buildada no pipeline? Se o teste for estático, checar o script do smoke e o app; o smoke real roda no pipeline. Garantir que o pipeline `translator-release` continua com `DEPLOY_HEALTH_URL=http://translator:8080/health` e `DEPLOY_HEALTH_REQUIRE=status=ok` (o health novo ainda satisfaz).

- [ ] **Step 3: Implementar smoke e gates**

- Ajustar `pipeline-smoke-image.sh` no perfil `translator` conforme Interface (substituir o sidecar de hub fake + `/translate` pelo fake AniDeck + `/jobs` + callback).
- Ajustar `scripts/events.json` se o stage smoke precisar de env novo (ex.: `PIPELINE_SMOKE_TRANSLATOR_TOKEN`? Não: token de smoke é literal de teste, não segredo de produção; documentar).
- Rodar `bash -n` nos scripts e o teste de contrato.

- [ ] **Step 4: Rodar e ver passar**

`bash executor/tests/translator-contract.test.sh` e `bash scripts/gate-translator.sh` (local, sem docker build manual em prod).
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add executor/scripts/pipeline-smoke-image.sh scripts/gate-translator.sh executor/tests/translator-contract.test.sh scripts/events.json
git commit -m "smoke translator executor contract in release pipeline"
```

---

## Task 12: Sandbox AniDeck, specs e E2E

**Files (AniDeck):**
- Modify: `infra/sandbox/docker-compose.yml`
- Modify: `infra/sandbox/events.json`
- Modify: `scripts/e2e-sandbox.sh` (ou script de E2E existente)
- Test: `apps/api/test/contract/hub-topology.spec.ts` (ajustar topologia do sandbox)
- Docs/specs: `~/projects/specs/media-stack/translation.md`, `~/projects/specs/media-stack/index.md`, `~/projects/specs/media-stack/download.md` (e domínio de playback no AniDeck, se existir)

**Interfaces:**
- Consumes: Tasks 1–11.
- Produces:
  - Sandbox compose: `translator` sem volume `translator_state`; env `ANIDECK_CALLBACK_URL=http://api:8481/api/v1/events/translation-job`, `TRANSLATION_JOB_TOKEN=sandbox-translation-token`, `TRANSLATOR_SCRATCH_DIR=/work`; `api` com `TRANSLATOR_URL=http://translator:8080`, `TRANSLATION_JOB_TOKEN=sandbox-translation-token`, `TRANSLATION_EPHEMERAL_NAME=translator` (hub sandbox sem ephemeral → wake 404 segue direto); `player` com `TRANSLATOR_URL=http://api:8481/api/v1/translator` (via `PLAYER_TRANSLATOR_URL`); `api` não depende de `media.imported` para tradução; eventos do sandbox sem subscriber `translator` em `media.imported` e sem `api-subtitle-status`.
  - E2E: importar fixture → AniDeck cria job `translation_jobs` `queued` → scheduler envia `POST /jobs` → translator embute PT-BR → callback → job `done`, `queue_item_translations` com `ok`, hub recebe `subtitle.status` (se topic ainda tiver subscriber de teste) → próximo playback responde `ptbr/embedded` sem live; live `/cues` via AniDeck retorna cues traduzidos; cenário sem espaço continua coberto por teste unitário do translator com `statvfs` injetado; cenário de lease/backoff coberto pelos testes do scheduler.

- [ ] **Step 0: Ler `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro.**

- [ ] **Step 1: Escrever os testes/E2E falhos**

- `apps/api/test/contract/hub-topology.spec.ts`: topologia do sandbox sem `translator` em `media.imported` e sem `api-subtitle-status`; `subtitle.status` continua sendo tópico válido.
- `scripts/e2e-sandbox.sh`: adicionar asserts do control plane (job criado no SQLite do api, callback, `done`, `ptbr/embedded`, `/cues` via api) e remover asserts de `/events`/`/translate` do translator.

- [ ] **Step 2: Rodar e ver falhar**

`pnpm --dir apps/api exec vitest run test/contract/hub-topology.spec.ts`
Expected: FAIL antes de atualizar `infra/sandbox/events.json`.

- [ ] **Step 3: Atualizar sandbox, E2E e specs**

- Atualizar `infra/sandbox/docker-compose.yml` e `events.json` conforme Interfaces.
- Atualizar `scripts/e2e-sandbox.sh` conforme Interfaces (usar apenas comandos de sandbox, nunca prod).
- Specs:
  - `~/projects/specs/media-stack/translation.md`: TR-07 passa a descrever a fila/estado/semáforo no AniDeck (`translation_jobs`, `translation_lease`, backoff, prioridade, lease/heartbeat) e o translator sem fila própria; TR-08 passa a dizer que o AniDeck publica `subtitle.status` a partir do callback e o translator devolve outcome via callback autenticado; TR-09 smoke usa `/jobs` + callback fake; TR-10 compose sem `translator_state`/`TRANSLATOR_STATE_DB`, `restart: "no"`, `ephemeral_services` no hub; adicionar regra do translator sob demanda (`idle_after_seconds=300`, wake/gate, heartbeat durante job) e do `/cues` via AniDeck com prioridade.
  - `index.md`/`download.md`: remover “tradução/player pendente” se aplicável e apontar para o domínio.
  - AniDeck `~/projects/specs/anideck/`: atualizar o domínio de playback/fila com o novo produtor de `subtitle.status` e a rota `/api/v1/translator/cues`.

- [ ] **Step 4: Rodar e ver passar**

`pnpm --dir apps/api exec vitest run test/contract/hub-topology.spec.ts` e `bash scripts/e2e-sandbox.sh` (com `--reset` se necessário; sandbox isolated).
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add infra/sandbox scripts/e2e-sandbox.sh apps/api/test/contract/hub-topology.spec.ts
git commit -m "update sandbox and E2E for translation control plane"
```

---

## Final Verification (before claiming done)

- [ ] AniDeck worktree: `node scripts/gate.sh` imprime `GATE: PASS`.
- [ ] media-stack worktree: `bash scripts/gate-translator.sh` e `bash translator/test-compose-config.sh` passam; `docker compose -f docker-compose.yml -f docker-compose.translator.yml config` sai 0 (sem tocar prod).
- [ ] nervature worktree: `cargo test` passa.
- [ ] Sandbox E2E: `bash scripts/e2e-sandbox.sh --reset` → `E2E: PASS`.
- [ ] Specs atualizadas nos três domínios (`translation.md`, playback AniDeck, runbook/contracts).
- [ ] Revisão de segredos: `git diff` sem token em argv/URL/log/arquivo; `TRANSLATION_JOB_TOKEN` só em env/header.
- [ ] Deploy (após ok explícito do operador): `translator-release` e `anideck-release` pela pipeline do hub; verificar `GET /ephemeral/services` no hub (`translator` idle/running), wake no play, translator parado após ~5 min ocioso, job real do import ao `ok` e playback seguinte em `ptbr/embedded`, sem `.translate.tmp.mkv` órfão. Sem `docker build`/`compose up` manual.

## Execution Handoff

Plano salvo em `docs/superpowers/plans/2026-12-25-translation-control-plane.md`. Duas opções de execução:

1. **Subagent-driven (recomendado):** uma task por subagente, revisão entre tasks, worktrees por repo.
2. **Execução inline:** tasks em sequência nesta sessão, com commits por task.

Qual prefere?
