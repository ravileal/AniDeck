# T75 — O loading do `Baixar` também dura a preparação, e a falha aparece

Branch: `fix/baixar-path-loading`. Alvo: `apps/web/src/tv/TvSeriesPage.tsx` (+ testes). Fila: depois do T74 (mesmo arquivo).

Achado do revisor na rodada anterior (não é reprovação das frases do usuário, é buraco no mesmo caminho):

1. No caminho do **`Baixar`** (`TvSeriesPage.tsx:1145-1160`) o spinner some assim que chega o `202`, e o card fica só com a nota estática `Baixando…` — enquanto a fase ainda é `preparing` não há spinner nem motivo de preparação. No caminho do OK a fase segura o loading; no do `Baixar` não.
2. Se a preparação falhar nesse caminho, ela fica **silenciosa**: o OK e os cards do desktop imprimem o `prepareError`, o `Baixar` não.
3. Se o grab da api passar dos 15 s do orçamento do cliente e depois não achar release, a espera termina em 2 min com *"o player não liberou a tempo"* — frase de player para um problema de busca.

## Regra

- Os dois caminhos (OK e `Baixar`) têm de contar a mesma história: submissão → `preparing` com spinner e motivo → `downloading` com progresso → `imported`. Onde o `Baixar` para de girar antes da fase mudar, é bug.
- Falha de preparação no `Baixar` aparece no card, com o motivo vindo da fila (`prepareError`), igual ao OK.
- O texto de espera longa por busca sem release não pode culpar o player: dizer o que aconteceu (não achou release / a busca demorou) e oferecer nova tentativa.

## Aceite

- Teste que falha hoje: com a fase em `preparing` iniciada pelo `Baixar`, existe indicador de loading ativo; ao virar `downloading`, ele troca por progresso.
- Teste: `prepareError` numa submissão feita pelo `Baixar` aparece na tela.
- Medição viva de uma submissão pelo `Baixar` (25 ms) mostrando spinner em `preparing`, progresso em `downloading`, e o fim do indicador em `imported`.
