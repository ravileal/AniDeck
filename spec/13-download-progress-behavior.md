# Spec 13 — Teste comportamental do progresso no botão de download

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

O operador relatou que o botão de download no item de EP não mostra progresso, e o outro agente (`opencode`, no canal `anime-tracker`) está investigando a causa raiz da **ausência de amostra de progresso** (transfer/SSE). Esta frente é complementar e **não investiga nem corrige a causa** — ela pinna o comportamento observável que deve valer quando a amostra existe e quando não existe.

1. Teste de tela (nível `TvSeriesPage`) com um episódio baixando:
   - **com amostra de transferência** (`transfer.kind='moving'`, percentual conhecido): o botão deve expor `data-download-progress` com o percentual, `data-download-busy` ausente/falso, anel determinado `.tv-series-cancel-progress` e texto de progresso;
   - **sem amostra**: `data-download-busy='true'`, `data-download-progress` ausente, anel indeterminado `.tv-series-cancel-ring` girando, e nenhum percentual impresso.
2. Asserção positiva **e** negativa nos dois cenários: o que deve existir e o que não deve existir.
3. ANTES/DURANTE/DEPOIS: estado idle → download em andamento → assentado. Medir o que muda no DOM e o que permanece.
4. Se o teste revelar que o estado esperado não é produzido, **não corrija código de produção** — reporte ao controlador com o estado medido e o arquivo:linha da divergência. Outro agente owns a causa raiz.
5. Não tocar em `apps/web/src/tv/tvSeries.css`, `apps/web/src/api/transfer.ts`, `apps/web/src/tv/episode/useEpisodeTransfers.ts` nem em nenhum arquivo de produção.

## Owner paths

- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` (somente se necessário, também teste)
- um novo arquivo de teste em `apps/web/src/tv/` se os existentes não bastarem

## Ban-list

- **todo código de produção** (`apps/web/src/**` exceto arquivos de teste)
- `apps/api/**`
- `packages/**`
- `docs/**`

## Critério de aceite

- Teste falhando antes e passando depois **ou**, se o comportamento desejado ainda não for produzido, relatório explícito com o estado medido (não maquiar o teste para passar).
- Placar ANTES/DURANTE/DEPOIS com asserção dupla nos dois cenários.
- `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `test/download-progress-behavior`, mensagem convencional, `git add` de caminhos explícitos, `git status` limpo.
