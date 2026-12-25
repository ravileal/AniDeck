# Background Episode Translation (AniDeck side) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer o AniDeck respeitar os novos estados terminais/retentáveis do `subtitle.status` (sem pedir tradução ou live para arquivo sem legenda traduzível), versionar a chave de idempotência do pedido permanente e expor o status `deferred` no contrato e na fila.

**Architecture:** Predicados puros em `player.subtitles.ts` (`translationTerminal`, `translationRevision`) decidem o que fazer com a última entrega; `PlaybackTarget` carrega `status`/`reason`/`at`; `SubtitleDecision` para antes do live/pedido permanente nos terminais e passa a revisão ao `HubTranslationDispatcher`. O status novo `deferred` é aditivo no DTO/contrato/UI.

**Tech Stack:** TypeScript, NestJS 11, Vitest, React 18 (helpers de rótulo), SQLite (leitura existente), JSON Schema.

**Spec:** `/home/ravi/projects/AniDeck/docs/superpowers/specs/2026-12-25-background-episode-translation-design.md` (seção 5 e critérios 5–6).

## Global Constraints

- Trabalhar em worktree `~/projects/.worktrees/anideck-translation`, branch `feat/background-translation`; um escritor por worktree; nunca commitar em `main`.
- Toda task começa lendo `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro; teste primeiro (RED medido antes do fix), depois implementação, teste GREEN e commit com caminhos explícitos.
- Não alterar `player-ui`/liveplay; não tocar nas worktrees `liveplay-item4`/`liveplay-item5`; não fazer push/merge/deploy sem ok explícito do operador.
- `node scripts/gate.sh` precisa imprimir `GATE: PASS` antes de considerar o plano concluído.
- Status no banco continua armazenado verbatim (string); não rejeitar status desconhecido no ingest do hub.
- Docs vivos (`README.md`, `docs/contracts.md`, `docs/architecture.md`, `docs/runbook.md`, `AGENTS.md`) atualizados no mesmo branch quando o comportamento mudar.
- Sem componente de UI renderiza `queueTranslationLabel` hoje (só helpers e testes); não há baseline visual novo a gravar, a menos que um componente passe a consumir o rótulo.

## Review Focus

- `skipped` com `original_replaced` ou motivo desconhecido não pode ser terminal: precisa continuar caindo em live + pedido permanente (novo import pode gerar novo job).
- Textos legados do translator (`sem subtitle EN: ...`, `ja tem PT: ...`) em qualquer caixa/espaço precisam ser terminais, mas apenas quando `status` é `skipped` (um `failure` com reason `no_translatable_subtitle` não é terminal).
- Registro antigo/fake sem `at` deve gerar chave estável (`status@`), e a mesma entrega em plays repetidos deve colapsar na mesma chave; entrega nova (mudança de status ou `at`) precisa gerar chave nova.
- `deferred` precisa sobreviver do evento ao DTO e ao rótulo (`Tradução adiada`) sem quebrar status desconhecido (`translating` continua silencioso).
- O caminho de biblioteca (`LibraryPlayback`) não pode começar a pedir live/permanente; só `SubtitleDecision` (torrent) muda.

---

### Task 1: Predicados terminais e de revisão

**Files:**
- Modify: `apps/api/src/player/player.subtitles.ts`
- Test: `apps/api/src/player/player.subtitles.spec.ts`

**Interfaces:**
- Consumes: nada.
- Produces:
  - `export interface TranslationVerdict { status: string; reason?: string | null; at?: string | null }`
  - `export type TranslationTerminal = 'no_translatable_subtitle' | 'has_pt' | null`
  - `export const translationTerminal = (translation: TranslationVerdict | null): TranslationTerminal`
  - `export const translationRevision = (translation: TranslationVerdict | null): string`

- [ ] **Step 1: Write the failing tests**

Add to `player.subtitles.spec.ts`:

```ts
import { translationRevision, translationTerminal } from './player.subtitles.js';

describe('translationTerminal', () => {
  it('recognizes the two terminal skipped reasons and their legacy prefixes', () => {
    expect(translationTerminal({ status: 'skipped', reason: 'no_translatable_subtitle' })).toBe('no_translatable_subtitle');
    expect(translationTerminal({ status: 'skipped', reason: 'no_translatable_subtitle: only image tracks' })).toBe('no_translatable_subtitle');
    expect(translationTerminal({ status: 'skipped', reason: 'sem subtitle EN: nenhuma' })).toBe('no_translatable_subtitle');
    expect(translationTerminal({ status: 'skipped', reason: 'has_pt' })).toBe('has_pt');
    expect(translationTerminal({ status: 'skipped', reason: 'ja tem PT: por' })).toBe('has_pt');
  });

  it('does not treat other statuses or non-terminal reasons as terminal', () => {
    expect(translationTerminal({ status: 'skipped', reason: 'original_replaced' })).toBeNull();
    expect(translationTerminal({ status: 'skipped', reason: 'outro motivo' })).toBeNull();
    expect(translationTerminal({ status: 'failure', reason: 'no_translatable_subtitle' })).toBeNull();
    expect(translationTerminal({ status: 'deferred', reason: 'no_space' })).toBeNull();
    expect(translationTerminal({ status: 'ok', reason: null })).toBeNull();
    expect(translationTerminal(null)).toBeNull();
  });
});

describe('translationRevision', () => {
  it('is stable for the same delivery and changes with status or timestamp', () => {
    expect(translationRevision(null)).toBe('none');
    expect(translationRevision({ status: 'failure', reason: 'qa_systemic', at: '2026-12-25T10:00:00.000Z' })).toBe('failure@2026-12-25T10:00:00.000Z');
    expect(translationRevision({ status: ' FAILURE ', at: '2026-12-25T10:00:00.000Z' })).toBe('failure@2026-12-25T10:00:00.000Z');
    expect(translationRevision({ status: 'failure' })).toBe('failure@');
    expect(translationRevision({ status: 'deferred', at: '2026-12-25T10:00:00.000Z' })).not.toBe(
      translationRevision({ status: 'failure', at: '2026-12-25T10:00:00.000Z' }),
    );
    expect(translationRevision({ status: 'failure', at: '2026-12-25T10:01:00.000Z' })).not.toBe(
      translationRevision({ status: 'failure', at: '2026-12-25T10:00:00.000Z' }),
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --dir apps/api exec vitest run src/player/player.subtitles.spec.ts`
Expected: FAIL — `translationTerminal`/`translationRevision` not exported.

- [ ] **Step 3: Implement the predicates in `player.subtitles.ts`**

Rules:
- `translationTerminal`: only when `translation` is non-null and `status.trim().toLowerCase() === 'skipped'`; `reason = (translation.reason ?? '').trim().toLowerCase()`. Match exact/prefix `no_translatable_subtitle` or `sem subtitle en` → `'no_translatable_subtitle'`; match exact/prefix `has_pt` or `ja tem pt` → `'has_pt'`; anything else `null`. Prefix means `reason === token || reason.startsWith(token + ':')` (and the legacy text match is `startsWith('sem subtitle en')` / `startsWith('ja tem pt')`).
- `translationRevision`: `null` → `'none'`; else `` `${translation.status.trim().toLowerCase()}@${translation.at ?? ''}` ``.
- Keep `isTranslationDone` unchanged.

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --dir apps/api exec vitest run src/player/player.subtitles.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/player/player.subtitles.ts apps/api/src/player/player.subtitles.spec.ts
git commit -m "add translation terminal and revision predicates"
```

---

### Task 2: Decisão de playback, target e chave de idempotência

**Files:**
- Modify: `apps/api/src/player/player.target.ts`
- Modify: `apps/api/src/player/player.resolver.ts`
- Modify: `apps/api/src/player/player.subtitle-decision.ts`
- Modify: `apps/api/src/player/player.port.ts`
- Modify: `apps/api/src/player/player.translation.ts`
- Test: `apps/api/src/player/player.service.spec.ts`
- Create: `apps/api/src/player/player.translation.spec.ts`

**Interfaces:**
- Consumes: `TranslationVerdict`, `translationTerminal`, `translationRevision` (Task 1).
- Produces:
  - `PlaybackTarget.translation: TranslationVerdict | null`
  - `playbackTargetOf(row, episode, translation: TranslationVerdict | null, fileRemoved)` (same return)
  - `TranslationRequest.revision: string`
  - `HubTranslationDispatcher` publishes `media.imported` with `{ idempotencyKey: \`playback:${request.downloadId}:${request.episode}:${request.revision}\` }`.

- [ ] **Step 1: Write the failing tests**

In `player.service.spec.ts`:
- Extend `delivery` helper to `const delivery = (status: string, reason: string | null = null, at = '2026-11-12T11:00:00.000Z'): QueueItemTranslation => ({ downloadId: QUEUE_ID, status, reason, file: LIBRARY_PATH, at });`
- Add tests mirroring the setup of "3. turns live translation on..." (rows imported, episode with file, torrent percentDone 1) with `translations`:
  - `delivery('skipped', 'no_translatable_subtitle')`: `answer.subtitle` equals `{ state: 'none', source: 'none', translated: false, track: null }`, `answer.reason` is `'no_translatable_subtitle'`, `player.translateCalls` is `[]`, `translation.requests` is `[]`.
  - `delivery('skipped', 'ja tem PT: por')`: `answer.subtitle` equals none, `answer.reason` is `'portuguese_track_present'`, no live/permanent calls.
  - `delivery('skipped', 'original_replaced')`: still falls through to live + permanent (`player.translateCalls` length 1, `translation.requests` length 1).
  - `delivery('deferred', 'no_space', '2026-11-12T11:30:00.000Z')`: falls through to live + permanent; request contains `revision: 'deferred@2026-11-12T11:30:00.000Z'`.
- Update every exact `translation.requests` expectation in `player.service.spec.ts` (test "3. turns live translation on..." at ~line 471 and any other exact object) to include `revision: 'none'` when there is no prior delivery, or the delivery revision (`ok@2026-11-12T11:00:00.000Z` etc.) when one exists.
- Verify `player.target.spec.ts` still compiles with the widened `PlaybackTarget.translation` type; update its literal fixtures only if TypeScript requires it (no behavior change).
- Create `player.translation.spec.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { HubTranslationDispatcher } from './player.translation.js';

describe('HubTranslationDispatcher', () => {
  it('publishes media.imported with the status revision in the idempotency key', async () => {
    const publish = vi.fn().mockResolvedValue({ eventId: 1, status: 'ok' });
    const dispatcher = new HubTranslationDispatcher({ publish } as never);
    const accepted = await dispatcher.request({
      downloadId: 'q1', seriesId: 12, season: 1, episode: 3,
      path: '/animes/x.mkv', title: 'X', revision: 'failure@2026-12-25T10:00:00.000Z',
    });
    expect(accepted).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      'media.imported',
      { event: 'Download', title: 'X', series_id: 12, season: 1, episodes: [3], path: '/animes/x.mkv', download_id: 'q1' },
      { idempotencyKey: 'playback:q1:3:failure@2026-12-25T10:00:00.000Z' },
    );
  });

  it('returns false when the publisher throws', async () => {
    const dispatcher = new HubTranslationDispatcher({ publish: vi.fn().mockRejectedValue(new Error('down')) } as never);
    await expect(dispatcher.request({
      downloadId: 'q1', seriesId: 12, season: 1, episode: 3, path: '/animes/x.mkv', title: 'X', revision: 'none',
    })).resolves.toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts src/player/player.translation.spec.ts`
Expected: FAIL — terminal reasons still call live/permanent, `revision` missing, key without revision.

- [ ] **Step 3: Implement the threading and decision**

- `player.target.ts`: import `type TranslationVerdict` from `./player.subtitles.js`; change `PlaybackTarget.translation` and `playbackTargetOf` parameter type to `TranslationVerdict | null`.
- `player.resolver.ts`: `translationOf(downloadId): Promise<TranslationVerdict | null>` returns `translations.get(downloadId) ?? null` (already `QueueItemTranslation` with `status`/`reason`/`at`; structurally compatible with `TranslationVerdict`). Import type from `./player.subtitles.js`. Also update the inline target literal in `queue()` if TypeScript flags it (it passes the same `translation` value, so no field changes).
- `player.subtitle-decision.ts`: after the embedded `info.ptbr` branch and before `isTranslationDone`:
  - `const terminal = translationTerminal(target.translation);`
  - `if (terminal === 'no_translatable_subtitle') { notes.push('no_translatable_subtitle'); return noSubtitle(); }`
  - `if (terminal === 'has_pt') { notes.push('portuguese_track_present'); return noSubtitle(); }`
  - In `requestPermanent`, add `revision: translationRevision(target.translation)` to the request.
- `player.port.ts`: add `revision: string` to `TranslationRequest` with doc "revisão da última entrega (status@at) ou 'none'".
- `player.translation.ts`: key becomes `playback:${request.downloadId}:${request.episode}:${request.revision}`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts src/player/player.translation.spec.ts src/player/player.subtitles.spec.ts src/player/player.target.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/player/player.target.ts apps/api/src/player/player.resolver.ts apps/api/src/player/player.subtitle-decision.ts apps/api/src/player/player.port.ts apps/api/src/player/player.translation.ts apps/api/src/player/player.service.spec.ts apps/api/src/player/player.translation.spec.ts
git commit -m "stop translation requests for terminal statuses and version idempotency key"
```

---

### Task 3: Status `deferred` no DTO, contrato e docs

**Files:**
- Modify: `apps/api/src/queue/dto/queue-item.dto.ts`
- Modify: `contracts/hub/topics/subtitle.status.v1.schema.json`
- Test: `apps/api/src/queue/dto/queue-item.dto.spec.ts`
- Test: `apps/api/test/contract/publish.spec.ts`
- Modify: `docs/contracts.md`
- Modify: `README.md`, `docs/runbook.md` (paragraphs that list `ok|skipped|failure` or the subtitle decision)

**Interfaces:**
- Consumes: statuses `ok | skipped | failure | deferred | translating` and reasons from the spec section 4.
- Produces: `QueueTranslationDto.status` includes `'deferred'`; schema description documents the statuses/reasons.

- [ ] **Step 1: Write the failing tests**

- `queue-item.dto.spec.ts`: add a case mapping a `QueueItemTranslation` with `status: 'deferred', reason: 'no_space'` to `{ status: 'deferred', at, reason: 'no_space' }`.
- `apps/api/test/contract/publish.spec.ts`: add:

```ts
it('accepts the deferred subtitle status and its reason (additive)', () => {
  const schema = schemaOf('subtitle.status');
  const [sample] = samplesFor('subtitle.status') as Record<string, unknown>[];
  expect(isValid(schema, { ...sample, status: 'deferred', reason: 'no_space' })).toBe(true);
  expect(JSON.stringify(schema)).toContain('deferred');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --dir apps/api exec vitest run src/queue/dto/queue-item.dto.spec.ts test/contract/publish.spec.ts`
Expected: FAIL — DTO type/schema description sem `deferred`.

- [ ] **Step 3: Implement DTO, schema description and docs**

- `queue-item.dto.ts`: `status: 'ok' | 'skipped' | 'failure' | 'deferred'`.
- `subtitle.status.v1.schema.json`: status description `"Documented values: ok | skipped | failure | deferred | translating. The api records any non-empty string."`; reason description `"Free text; documented codes: has_pt, no_translatable_subtitle, original_replaced (skipped); no_space, retry_wait (deferred); qa_systemic, timeout, mux_failed, unexpected (failure); fallback_lines=N/M (ok)."` Keep type/required unchanged.
- `docs/contracts.md`: update `QueueItemDTO.translation` status list (line ~297), `POST /api/v1/events/subtitle.status` (line ~580), "Subtitle translations (T26.1)" (line ~706), "The subtitle decision" (line ~994: terminal rules + note names `no_translatable_subtitle` / `portuguese_track_present` + revision key format), reason notes list (line ~1031) and event example (line ~1547) with `deferred`.
- `README.md` and `docs/runbook.md`: grep `subtitle.status|Tradução pulada|Tradução falhou|isTranslationDone|translated` and update the sentences describing statuses/decision.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --dir apps/api exec vitest run src/queue/dto/queue-item.dto.spec.ts test/contract/publish.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/queue/dto/queue-item.dto.ts contracts/hub/topics/subtitle.status.v1.schema.json apps/api/src/queue/dto/queue-item.dto.spec.ts apps/api/test/contract/publish.spec.ts docs/contracts.md README.md docs/runbook.md
git commit -m "document deferred subtitle status in api contract"
```

---

### Task 4: Web — tipo e rótulo de `deferred`

**Files:**
- Modify: `apps/web/src/api/types/queue.ts`
- Modify: `apps/web/src/api/queue.ts`
- Test: `apps/web/src/api/queue.test.ts`
- Test: `apps/web/src/api/contract/fixtures.test.ts`

**Interfaces:**
- Consumes: `QueueTranslationStatus` and `queueTranslationLabel`/`queueTranslationTitle`.
- Produces: `QueueTranslationStatus = 'ok' | 'skipped' | 'failure' | 'deferred'`; `queueTranslationLabel` returns `'Tradução adiada'` for `deferred`.

- [ ] **Step 1: Write the failing tests**

- `apps/web/src/api/queue.test.ts`: in `queueTranslationLabel`, assert `queueTranslationLabel({ status: 'deferred', at: '2026-10-30T03:25:00.000Z', reason: 'no_space' })` is `'Tradução adiada'`; keep `'translating'` → `''`; in `queueTranslationTitle`, assert deferred with reason `no_space` returns `[at] · no_space` (same format as existing).
- `apps/web/src/api/contract/fixtures.test.ts`: change the allowed status list to `['ok', 'skipped', 'failure', 'deferred']`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --dir apps/web exec vitest run src/api/queue.test.ts src/api/contract/fixtures.test.ts`
Expected: FAIL — `deferred` not assignable / label empty.

- [ ] **Step 3: Implement**

- `apps/web/src/api/types/queue.ts`: add `'deferred'` to `QueueTranslationStatus`.
- `apps/web/src/api/queue.ts`: add `case 'deferred': return 'Tradução adiada';` to `queueTranslationLabel`. Leave `default: return ''`.
- No component/visual change: verify `grep -rn "queueTranslationLabel" apps/web/src --include='*.tsx'` still returns nothing.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --dir apps/web exec vitest run src/api/queue.test.ts src/api/contract/fixtures.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/api/types/queue.ts apps/web/src/api/queue.ts apps/web/src/api/queue.test.ts apps/web/src/api/contract/fixtures.test.ts
git commit -m "show deferred translation status in queue helpers"
```

---

### Task 5: Gate, docs finais, reviewer e entrega

**Files:**
- Modify: `README.md`, `docs/architecture.md`, `docs/runbook.md`, `AGENTS.md` (somente trechos que descrevem tradução/status)
- Modify: `TODO.md`

**Interfaces:**
- Consumes: Tasks 1–4.

- [ ] **Step 1: Atualizar docs vivos**

Grep `subtitle.status|Tradução pulada|Tradução falhou|isTranslationDone|translation|tradução` em `README.md`, `docs/architecture.md`, `docs/runbook.md`, `AGENTS.md`; atualizar frases que listam os status ou o fluxo de decisão para citar `deferred`, terminais `no_translatable_subtitle`/`has_pt` e a chave com revisão. Não reescrever docs históricos em `docs/tasks/`.

- [ ] **Step 2: Rodar o gate**

Run: `node scripts/gate.sh`
Expected: `GATE: PASS` (inclui lint, typecheck, api e web).

- [ ] **Step 3: Atualizar `TODO.md` e commitar**

Marcar as tasks deste plano como `done` com a prova medida; `git add` explícito dos docs/TODO; `git commit -m "document background translation statuses and gate"`.

- [ ] **Step 4: Reviewer separado read-only**

Despachar reviewer com spec + `git diff` do branch; veredito item a item por critério de aceite citando `arquivo:linha`; "passou" sem número medido é FAIL. Corrigir achados e re-review.

- [ ] **Step 5: Entrega (somente com ok explícito do operador)**

Merge na `main`, push, disparar pipeline `anideck` gated e verificar produção (health, bundle, `/play` servindo o bundle novo). Sem ok do operador, parar no commit local + relatório.
