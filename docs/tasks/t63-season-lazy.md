# T63 — Lançamentos: lazy loading sem paginação, cache por janela e conferência da listagem

Branch: `fix/season-lazy`. Alvo: `apps/web/src/tv/TvSeasonPage.tsx` + `apps/api/src/metadata/**` (você NÃO mexe em `tv.css` — ele pertence a outra lane; use `tvSeason.css` ou as classes que já existem).

Queixas, verbatim:

1. *"a sessão de lançamentos poderia ter um lazy loading caso descessemos para visualizar mais itens lançando. Assim eliminamos paginação. Esses itens da temporada atual poderiam ter cache 1d e itens de temporadas futuras ter cache de 15min. Poderíamos ter também opção de ver temporadas passadas, então o cache seria de 3 dias."*
2. *"vi q tem poucos lançamentos, pode confirmar se a listagem tá correta?"*

## 1. Rolagem infinita no lugar da paginação

Regra: ao chegar ao fim da lista, a próxima página carrega sozinha (gatilho por interseção/scroll do container, com o anel de foco puxando o carregamento quando o foco chega ao último card). Sem botões "Página 2 de 2": remover o pager e seus stops do mapa de foco. Exibir um card/indicador de carregamento no fim enquanto busca, e um estado final claro ("fim da temporada"). Nada de loop infinito quando a fonte não tiver mais itens.

## 2. Janelas de temporada: atual, próxima, passadas

Regra: seletor de janela com **atual** por default, **próxima** e **passadas** (lista de anos/temporadas disponíveis, pelo menos as 4 últimas). Cada janela mantém seu próprio estado de rolagem ao voltar.

## 3. Cache por janela (no servidor)

Regra: a rota de temporada passa a cachear por janela: **corrente 1 dia**, **futuras 15 minutos**, **passadas 3 dias**. O TTL é do servidor (não do cliente), precisa sobreviver a restart (cache em disco/DB, não em memória do processo), e a chave inclui temporada+ano+página. Exponha no payload (ou num header) a idade do cache para a prova, e permita `refresh=1` explícito. Não diminuir o teto de itens: a listagem completa da temporada precisa ser alcançável pela rolagem.

## 4. Conferir a listagem (medir antes de mudar)

Antes de mexer, meça e registre: quantos animes a AniList devolve para a temporada corrente (todas as páginas), quantos a nossa aba mostra com o teto atual, e qual filtro está cortando (`RELEASING`, `POPULARITY_DESC`, `perPage`, estreia-do-dia). Traga a tabela: `fonte=N, mostrado=M, descartado=K por <motivo>`. A correção é remover qualquer corte que não seja "pertence a esta temporada" — ordenação por popularidade pode ficar, corte por popularidade não.

## Owner paths

`apps/web/src/tv/TvSeasonPage.tsx`, `apps/web/src/tv/TvSeasonPage.test.tsx`, `apps/api/src/metadata/*` (cache, client, documentos, controller), `apps/api/src/series/metadata.controller.ts` se a rota de temporada mora lá, testes de API correspondentes, `docs/contracts.md`. Você NÃO toca `tv.css`, `TvRail*`, `TvSeriesPage*`, `SeriesPage*` (outras lanes).

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Testes: rolar até o fim dispara a próxima página (e uma só vez); sem pager na tela; seletor com atual/próxima/passada; TTL por janela provado com relógio injetado (1d/15min/3d) e um teste de que o cache sobrevive a "restart" (nova instância lendo o mesmo store).
- A tabela da seção 4 com os números medidos, no arquivo da task, preenchida com o que você rodou.
