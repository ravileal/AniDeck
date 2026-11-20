# T68 — O estado "removendo" não pode sobreviver à remoção (janela de desfazer)

Branch: `fix/undo-attributes`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx`, `apps/web/src/tv/tvSeries.css`, e a tela desktop se tiver o mesmo defeito (`apps/web/src/pages/SeriesPage.tsx`, `pages/components/EpisodeRow.tsx`).

Defeito apontado pelo revisor (e confirmado por leitura, no `main`):

- `TvSeriesPage.tsx:1940` põe `data-removing` no `<li class="tv-series-item-wrap">`, mas **nunca** `data-undo` (que está em `:1962`, no `<div class="tv-series-item">`).
- `tvSeries.css:412` casa `.tv-series-item-wrap[data-undo='true']` — seletor que nunca casa. Consequência: na janela de desfazer (5 s) a linha **não colapsa**, mantém altura (114 px medidos) e `pointer-events: auto`, e o botão `Baixar` aceita clique — o revisor disparou um `POST /watch` às 2,9 s da janela. No mesmo instante o elemento diz `data-removing="true"` com `aria-busy="false"`.

## Regra

Os dois estados são mutuamente exclusivos e cada um tem um dono no DOM:

- **removendo** (`deleting`, escrita em voo): `data-removing="true"` + `aria-busy="true"`, card no lugar, anel na borda, nada clicável.
- **desfazer** (`leaving`, servidor já confirmou): `data-removing="false"` + `aria-busy="false"`, `data-undo="true"` **no mesmo elemento que o CSS consulta** (o wrapper), colapsado e com `pointer-events: none`.

Nunca `data-removing="true"` junto de `aria-busy="false"`, nem `data-removing="true"` durante a janela de desfazer. Alinhar atributo e seletor de modo que o CSS case de verdade — o teste tem de provar pelo DOM real, não por leitura.

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`. (Se o `node` do sistema estiver quebrado use `export PATH=/home/ravi/.hermes/tools/node-26.12.1-linux-x64/bin:$PATH`.)
- Teste que falha hoje: durante a janela de desfazer o wrapper casa `[data-undo='true']`, tem `pointer-events: none` e altura 0; o card **não** tem `data-removing`; e nenhum OK/clique dentro dele dispara `watch`.
- Prova viva: amostrar um delete a cada 25 ms por ~7 s e colar, por amostra, `data-removing`, `data-undo`, `aria-busy`, `pointer-events`, altura do wrapper e se o `Baixar` responde a clique. Zero amostras com remoção aparente e card acionável.
- Verificar a tela desktop pelo mesmo critério (se o defeito existir lá, corrigir junto).
