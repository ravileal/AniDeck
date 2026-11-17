# T48 — Casca do app: barra lateral, temporada e busca de verdade

Branch: `feat/app-shell`.

Seis queixas que pedem a mesma coisa: o app deixa de ser uma página única com header e passa a ter
uma casca com navegação, e a busca para de ser um grid que só responde ao Enter.

## 1. Barra lateral expansível com a pesquisa dentro

Regra: barra lateral colapsada por padrão (ícones) que expande (mouse ou tecla) e hospeda a pesquisa de
animes; **Biblioteca é um dos itens** e é a tela inicial do app (`/` continua abrindo a biblioteca). Os
itens existentes (Fila, Regras) migram para ela; a rota e os links atuais continuam válidos.

## 2. Aba de temporada: atual e próxima, com "adicionar"

Regra: uma aba "Temporada" mostra os animes **lançando hoje** e um alternador para a **próxima**
temporada, lendo a rota criada no T42 (`GET /api/v1/metadata/season?season=&year=`, que já responde
200). Cada item abre a prévia (nunca cria série direto) e oferece adicionar à biblioteca; os que já
estão na biblioteca aparecem com **fundo visualmente distinto** e sem o botão de adicionar.

## 3. Tags de status no card do anime

Regra: cada card de anime mostra o status com ícone — `anunciado`, `em exibição`, `finalizado` — e, para
os que ainda não estrearam (ou para o próximo episódio de um em exibição), o **tempo restante** no
formato curto ("3d 4h", "12min"). O dado de estreia/next episode vem do metadata que o tracker já
guarda (`airingStatus`, `nextEpisode`/`airDates`); não inventar campo novo se já existir.

## 4. A busca mostra prévia parcial enquanto digita

Hoje o combobox do T42 exige o termo inteiro para casar. Regra: com 2+ caracteres o dropdown já mostra
matches **parciais por palavra** ("ble" → Bleach, "naru" → Naruto/Yagate Kimi ni Naru), ordenados por
qualidade do match, e Enter abre o primeiro resultado em vez de refazer a busca.

## 5. "limpar tudo" na barra de busca

Regra: o input ganha um botão de limpar (ícone ×) que zera o termo, fecha as sugestões, devolve o foco
ao campo e volta a biblioteca ao estado sem busca; funciona também no caminho de teclado (Esc).

## 6. A barra de pesquisa não fica presa ao rolar a página do anime

Regra: na página da série a barra **não** é sticky; só a casca (sidebar) permanece, e a rolagem do
conteúdo não é travada. Medir com teste de estilo (posição ≠ sticky/fixed) e conferir que a página
rola até o fim.

## Owner paths

- `apps/web/src/App.tsx` — casca com sidebar, item ativo, tela inicial
- `apps/web/src/pages/components/AppSidebar.tsx` (novo) — colapsável + pesquisa
- `apps/web/src/pages/components/AnimeSearchPanel.tsx` — match parcial, Enter abre o primeiro, botão limpar
- `apps/web/src/pages/LibraryPage.tsx` — layout com sidebar e sem header sticky na série
- `apps/web/src/pages/SeasonPage.tsx` (novo) — temporada atual/próxima + adicionar
- `apps/web/src/pages/components/SeriesCard.tsx` — tag de status + contagem regressiva (só a parte visual;
  o menu de ações é de outra lane)
- `apps/web/src/pages/SeriesPage.tsx` — só remover o sticky da barra de pesquisa
- `apps/web/src/routes.tsx`, `apps/web/src/api/client.ts`, `apps/web/src/api/series.ts`
- `apps/web/src/api/types.ts` — status/next episode no card (aditivo)
- `apps/web/src/**/*.test.tsx` — sidebar, temporada, partial match, limpar, sticky
- `apps/api/src/metadata/client.ts` + `series/metadata.controller.ts` — só se o shape de temporada
  precisar de `nextEpisode` (documentar no contrato)
- `docs/contracts.md` — temporada e o shape do card
- este arquivo

Não tocar em `apps/web/src/tv/**` (lane tv-shell), em `SeriesPage.tsx` além do sticky, nem no
`QueuePage`.

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Testes citando: sidebar expande/colapsa e mantém o item ativo; biblioteca é a tela inicial; alternador
  atual/próxima temporada; card já na biblioteca sem botão de adicionar; "ble" devolvendo Bleach no
  dropdown; × limpando o termo; série sem `position: sticky` na barra.
- Prova viva (navegador headless no sandbox, se der): `/` abrindo a biblioteca com sidebar, e a aba de
  temporada listando com 200 da API — colar o que apareceu.
