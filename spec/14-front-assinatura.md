# Spec 14 — assinar o stream quando o download começa com a página aberta

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. Operador autorizou a correção das duas camadas; esta frente é só o front. Sem push e sem merge.

## Contrato

Corrigir o segundo bug reproduzido no E2E: com a página TV aberta antes do `POST /api/v1/queue`, o front não abre `EventSource` em `/api/v1/queue/stream`, porque `useSeriesScreen.ts:84-96` só habilita a assinatura quando já existe linha cancelável no mount (`anyDownloading`). Quando o download começa depois, a temporada não é relida (a releitura só acontece na transição terminal de uma linha ativa), então o progresso nunca chega ao botão.

Evidência: E2E `spec/11` — hub amostrou 0→95,8→100%, navegador fez ZERO requisições ao stream, botão sem `data-download-progress`.

## Owner paths (escrita permitida)

- `apps/web/src/tv/series-screen/useSeriesScreen.ts`
- `apps/web/src/tv/episode/useEpisodeTransfers.ts`
- Testes desses módulos: `apps/web/src/tv/series-screen/*.test.*`, `apps/web/src/tv/episode/*.test.*`, `apps/web/src/tv/TvSeriesPage.test.tsx` (somente se necessário, com justificativa por `arquivo:linha`).

## Ban-list

- Não editar CSS, `state.ts`, `sampledDownloadStep.ts`, `transfer*.ts`, `queueStreamConnection.ts`, `scripts/e2e-*`.
- Não editar o repo do media-stack nem qualquer config de nginx.
- Não enfraquecer testes existentes; se um teste pressupõe "sem assinatura quando não há download", justificar a mudança com o comportamento correto e registrar.
- Não commitar, fazer push ou merge.

## Critério de aceite

1. Teste de regressão NOVO que falha antes da mudança: episódio sem download no mount; uma linha de download aparece depois (sem remontar a página); o front abre `EventSource` em `/api/v1/queue/stream` e, com um frame `progress` real, o botão passa a ter `data-download-progress` e o anel determinado.
2. Medir ANTES (sem assinatura ou sem progresso), DURANTE (assinatura aberta + frame) e DEPOIS (linha terminal desaparece), com asserção positiva e negativa em cada ponto.
3. A correção não duplica assinaturas: no máximo um `EventSource` por tela; `useEpisodeTransfers` continua com veredito único e lógica de staleness intacta.
4. Não há polling novo, timer novo nem refetch extra da temporada; a solução deve reagir a dados que a própria tela já possui ou assinar o stream de forma contínua, sem custo por frame.
5. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS` (8/10 etapas, com os skips conhecidos); números reais.
6. `git diff --stat` e `git status --short` com só os arquivos autorizados.

## Formato de saída

Curto: arquivos alterados, o que mudou na decisão de assinatura, prova RED→GREEN com números, gate, diff stat. Não declarar pronto sem o gate medido.
