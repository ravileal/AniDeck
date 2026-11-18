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

Antes de mexer, meça e registre: quantos animes a AniList devolve para a temporada corrente (todas as páginas), quantos a nossa aba mostra com o teto atual, e qual filtro está cortando (`RELEASING`, `POPULARITY_DESC`, `perPage`, estreia-do-dia). Traga a tabela: `fonte=N, mostrado=M, descartado=K por <motivo>`. A correção é remover qualquer corte que não seja "pertenece a esta temporada" — ordenação por popularidade pode ficar, corte por popularidade não.

### Medição (antes da mudança)

Sessão de 18/11/2026, cour corrente `FALL 2026`, medidas feitas na ordem pedida.

Fonte — AniList `Page(season: FALL, seasonYear: 2026, type: ANIME, sort: [POPULARITY_DESC])`, todas as páginas com `perPage: 50` (3 páginas: 50 + 50 + 17, `hasNextPage: false` na última): **117** títulos, 117 ids únicos, sem repetição entre páginas. Por status: `RELEASING` 89, `FINISHED` 12, `NOT_YET_RELEASED` 16.

Nossa rota — `curl 'http://127.0.0.1:8481/api/v1/metadata/season?season=FALL&year=2026&limit=30'` devolve **30** (o teto `MAX_SEASONAL_LIMIT = 30` da api, abaixo do `perPage` 50 da AniList; a rota não tem `page`, sempre `Page(page: 1)`). Os 30 ids são exatamente os 30 primeiros da AniList, na mesma ordem.

Aba Lançamentos — `seasonEntries('current', …)` mantém só `status === 'RELEASING'`, então pinta **24** dos 30 (3 `FINISHED` e 3 `NOT_YET_RELEASED` caem fora do filtro mesmo tendo voltado da rota).

| fonte (AniList, todas as páginas) | mostrado (aba) | descartado | motivo |
| --- | --- | --- | --- |
| 117 | 24 | 93 | ver as três linhas abaixo |
| 117 | 24 | **87** | `perPage`/teto de 30 da rota — 65 deles são `RELEASING`, ou seja, títulos do cour que nunca chegam à tela |
| 117 | 24 | **6** | filtro `status === 'RELEASING'` da tela (3 `FINISHED` + 3 `NOT_YET_RELEASED` dentro dos 30 que voltaram) |
| 117 | 24 | **0** | `POPULARITY_DESC` — só ordena: os 30 ids e a ordem batem com a página 1 da AniList |
| 117 | 24 | **0** | estreia-do-dia — nada no caminho olha o dia da semana ou `airingSchedule` |

Veredito da medição: **fonte=117, mostrado=24, descartado=93** — 87 pelo teto de página e 6 pelo filtro de status. Popularidade não corta nada, e "estreia do dia" não existe neste caminho. Correção: a rota passa a aceitar `page` (até `perPage` 50, o teto da AniList) e a tela deixa de filtrar por status — os 117 ficam alcançáveis pela rolagem. Nota de campo para o cliente: `pageInfo.total`/`lastPage` da AniList só são confiáveis na **última** página (nas páginas 1 e 2 desta consulta ela respondeu `total: 5000, lastPage: 100`); quem decide o fim é `hasNextPage`.

### Depois da correção (mesma sessão, api local do worktree na 8482)

`curl '…/season?season=FALL&year=2026&limit=50&page=1..3'` → 50 + 50 + 17 = **117 títulos, 117 ids únicos**, com `x-season-has-next: true, true, false` — o cour inteiro, sem corte. Cabeçalhos de cache observados na mesma bateria: `x-season-window: current` com `x-season-cache-ttl-ms: 86400000` (1 dia), `WINTER 2027` com `900000` (15 min) e `SUMMER 2026` com `259200000` (3 dias); a segunda leitura do mesmo cour respondeu `x-season-cache: hit` com `x-season-cache-age-ms: 7040`, `refresh=1` respondeu `miss` e voltou a `hit` 31 ms depois, e depois de **matar e subir outro processo** o mesmo pedido respondeu `hit` com `age-ms: 20787` lendo `season-cache.json` do disco.

## Owner paths

`apps/web/src/tv/TvSeasonPage.tsx`, `apps/web/src/tv/TvSeasonPage.test.tsx`, `apps/api/src/metadata/*` (cache, client, documentos, controller), `apps/api/src/series/metadata.controller.ts` se a rota de temporada mora lá, testes de API correspondentes, `docs/contracts.md`. Você NÃO toca `tv.css`, `TvRail*`, `TvSeriesPage*`, `SeriesPage*` (outras lanes).

## Measured acceptance

- `node scripts/gate.sh` (cache off, `MemoryMax=6G`) → `GATE: PASS`.
- Testes: rolar até o fim dispara a próxima página (e uma só vez); sem pager na tela; seletor com atual/próxima/passada; TTL por janela provado com relógio injetado (1d/15min/3d) e um teste de que o cache sobrevive a "restart" (nova instância lendo o mesmo store).
- A tabela da seção 4 com os números medidos, no arquivo da task, preenchida com o que você rodou.
