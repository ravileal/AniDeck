# Plano — home desktop do anime-tracker (redesign)

> Origem: bench A/B de 02/12/2026 (duas lanes do OpenCode, mesmo modelo, uma com as skills globais).
> Pacote de referência: `~/projects/handoff/2026-12-02-desktop-home/` (mockup vencedor, prints antes/depois, medidor).

## Objetivo

Portar para `apps/web` a home desktop do mockup vencedor — biblioteca em foco, "Continuar assistindo" com ação primária, cabeçalho com contagens e filtros — **sem sair do design system**: só os tokens de `apps/web/src/theme.css` e as primitivas de `@ravileal/ui`.

## Regras que valem para toda tarefa

- Código, nomes, rotas e variáveis em inglês; copy de UI em PT-BR.
- Nenhuma cor fora de `--bg`, `--surface`, `--ui-surface-2`, `--ui-border`, `--text`, `--muted`, `--accent`, `--danger`. Nada de `#4f7cff` nem tons inventados.
- Piso tipográfico **12 px**; texto secundário nunca abaixo disso.
- Nenhuma dependência nova. Nada de CSS global novo fora de `theme.css`/arquivos da própria pasta.
- Cada tarefa fecha com teste e com o gate rodando; sem "depois eu vejo".

## Tarefas

> **Estado verificado em `main` (02/12, commit 0535692):** praticamente todo o plano **já está implementado**
> — `LibraryFilters.tsx` + `statusSummary.ts` (T-H2), `series-card/titleBlock.tsx` com `line-clamp: 2` (T-H4),
> `library/results-grid.tsx` com `adaptive` + `--ui-item-grid-min` (T-H5), `continue-watching/ContinueWatchingCard.tsx`
> (T-H3) e `library/season-strip/SeasonStripBody.tsx` (T-H6). Os commits `aba55db` ("put the search in the library
> header and title the shelf") e `0535692` ("match the resume card to the approved mockup") fecharam o alvo visual.
> Este documento vale como **registro de aceite** (o que a tela precisa ter), **não como backlog**: só reabrir uma
> tarefa se a medição na página servida divergir do aceite.

### T-H1 — Cabeçalho da biblioteca *(já implementado — validar, não refazer)*
`apps/web/src/pages/LibraryPage.tsx`

- Trocar o header para `PageHeader` do kit com título **"Biblioteca"**, subtítulo com as contagens (`1 em exibição · 11 finalizadas · 2 anunciadas`) e `ViewSwitcher` (grade/lista) à direita.
- As contagens derivam do array de séries já carregado — nada de endpoint novo.
- Campo de busca com atalho `/` para focar e `Escape` para limpar. **Decisão aberta:** a T48 moveu a busca para o rail (`AppSidebar`), então mover para o header desfaz aquela escolha; se manter no rail, o header fica sem busca e o plano segue igual no resto.
- Teste: `LibraryPage.test.tsx` cobre contagens por status e o atalho `/`.

### T-H2 — Filtros por status
Novo: `apps/web/src/pages/components/library/LibraryFilters.tsx`

- Pílulas `Todas · Em exibição · Finalizadas · Anunciadas` com contagem em cada uma.
- Estado em `?status=`, lido igual ao `?q=` de hoje, para o filtro sobreviver a reload e voltar pelo histórico.
- `LibraryResults` recebe a lista já filtrada; nenhum filtro dentro do grid.
- Teste: filtro muda a lista e persiste na URL.

### T-H3 — "Continuar assistindo" com ação real
`apps/web/src/pages/components/ContinueWatching.tsx`

- Card horizontal maior (hoje 260 px com capa de 44×62): capa à esquerda, título, `Temporada · Episódio`, barra de progresso, `12:52 de 24:29` e `12 min restantes`.
- Ação primária preenchida **"Retomar"** no item com progresso; no item em 0% o rótulo é **"Começar"** e o botão é secundário (outline).
- Teste: `ContinueWatching.test.tsx` cobre rótulo do CTA por progresso e o texto de tempo restante.

### T-H4 — Card da grade
`apps/web/src/pages/components/SeriesCard.tsx` (+ `series-card/`)

- O card **já** tem título, `StatusTagView` como subtítulo e a linha de metadados (`titleMetaCardLabel`). Não recriar: o trabalho é alinhamento e contraste.
- Bloco de título com **altura fixa de 2 linhas e `line-clamp`**: card de título curto e de título longo têm que alinhar status e metadados na mesma linha da grade.
- O bookmark/menu sobre a capa precisa de contraste legível em capa clara (o bench mostrou que ele desaparece em capa branca).
- Teste: card com título de uma e de duas linhas renderiza a mesma altura de bloco.

### T-H5 — Grade responsiva
`apps/web/src/pages/components/library/LibraryResults.tsx`

- O kit resolve colunas por `--ui-item-grid-min` no layout `adaptive` (`repeat(auto-fill, minmax(...))`); não fixar contagem.
- Alvo: **6 colunas a 1440**, **5 a 1280**, sem scroll horizontal em nenhuma das duas. Ajustar a variável, não o número de colunas.

### T-H6 — "Lançando agora" como faixa
`apps/web/src/pages/components/library/SeasonAside.tsx` + a composição em `LibraryPage.tsx`

- Hoje é coluna lateral de 2 colunas ao lado do grid; o mockup usa **faixa horizontal** abaixo da biblioteca, com 4 itens.
- Manter o mesmo contrato de props (`season`, `year`, `data`, `loading`, `error`, `onRetry`); muda só a apresentação e a posição.

### T-H7 — Fechamento
- `pnpm run gate` (lint, typecheck, quality, dead-code, test, build) verde.
- Medir a página servida com `~/projects/handoff/2026-12-02-desktop-home/verify.js` em 1440×900 e 1280×820: `minFont >= 12`, `overflowX === false`, `grids[0].cols` 6 e 5, `coresForaDoToken` vazio.
- Prints finais em 1440 e 1280 anexados ao PR.

## Fora de escopo

- Fluxo de adicionar série (`/anilist/:id`, modais de modo) e qualquer mudança na api.
- Tela de fila e modo TV — o bench de TV é outro pacote.

## Aceite

Home a 1440 mostra cabeçalho com contagens, filtros por status funcionando na URL, "Continuar assistindo" com progresso e CTA, grade de 6 colunas com título e metadados alinhados, e "Lançando agora" em faixa. Em 1280, 5 colunas e nenhum corte. Zero cor fora dos tokens, zero texto abaixo de 12 px.
