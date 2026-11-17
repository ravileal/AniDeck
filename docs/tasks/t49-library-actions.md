# T49 — Biblioteca: baixar do card, continuar assistindo e o que remover significa

Branch: `feat/library-actions`.

Três queixas da biblioteca. Nada aqui redesenha a casca (lane app-shell) nem a linha do episódio
(lane episode-row); o assunto é **o card e o "continuar assistindo"**.

## 1. "baixar / baixar e assistir EP na biblioteca não está sendo possível — aparece 'não foi possível baixar'"

Medir antes de mexer: abrir a biblioteca, pedir download de um episódio e capturar a resposta real do
`POST` (status + corpo) e o log da api no mesmo instante. O texto do erro é genérico, então separar:

- 404 `no_release` (nenhum release aceitável para o episódio) — precisa de mensagem própria e de ação
  ("procurar de novo");
- 409 `release_blocked` (blocklist) — explicar o motivo real;
- 409 `not_monitored`/validação da série — dizer que o episódio está desmarcado;
- erro de rede/hub.

Regra: o card da biblioteca ganha o menu de episódios com **Baixar** e **Baixar e assistir** operando o
mesmo caminho que a página da série usa (`POST /api/v1/series/:id/episodes/:season/:number/watch` e o
grab estreitado), e a mensagem de falha nomeia o motivo real, nunca "não foi possível baixar".

## 2. "continuar assistindo: mostrar o episódio referenciado e abrir o player direito"

Regra: a seção "Continuar assistindo" mostra o episódio (T{season} · EP{número}) e o progresso de cada
série, e o clique abre **o player daquele episódio** (não a página da série, não o primeiro EP).
Episódio cujo arquivo não existe mais não aparece na lista. A fonte é o progresso persistido do
servidor, não `localStorage`.

## 3. "confirma que, ao remover anime da biblioteca, vamos deletar seus eps"

Hoje `DELETE /api/v1/series/:id?deleteFiles=false` é o default e a UI usa esse default em pelo menos
um caminho (`SeriesPage.tsx`), então **não**: por padrão a série sai e os arquivos ficam. Regra nova,
explícita para o usuário:

- remover anime pergunta, em uma escolha de dois itens: **remover só da lista** (arquivos ficam) ou
  **remover e apagar os episódios** (com a contagem: "N episódios, X GB");
- a rota é chamada com `deleteFiles=true` só na segunda opção, e o texto da confirmação diz o que
  acontece com os arquivos;
- a resposta da remoção diz quantos arquivos foram apagados, e a tela mostra isso (não some em
  silêncio).

## Owner paths

- `apps/web/src/pages/components/SeriesCard.tsx` — menu de episódios do card (baixar / baixar e assistir)
- `apps/web/src/pages/components/ContinueWatching.tsx` (ou o componente existente da seção) — EP + progresso + abrir player
- `apps/web/src/pages/LibraryPage.tsx` — só a ligação das duas ações acima (a casca é outra lane)
- `apps/web/src/pages/components/SeriesModeModal.tsx` — a escolha de remoção (lista × apagar arquivos)
- `apps/web/src/api/series.ts` — helpers de download/assistir por episódio e de remoção com `deleteFiles`
- `apps/web/src/api/types.ts` — progresso do episódio no card (aditivo)
- `apps/web/src/pages/**/*.test.tsx` — os três casos
- `apps/api/src/series/series.controller.ts`, `series.service.ts` — só se a resposta da remoção precisar
  devolver a contagem de arquivos apagados
- `docs/contracts.md` — a semântica de `deleteFiles` e a resposta da remoção
- este arquivo

Não tocar em `apps/web/src/tv/**`, em `SeriesPage.tsx` (lane episode-row) nem no `AnimeSearchPanel`.

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva: baixar um episódio **pela biblioteca** e colar o status/corpo da resposta mais a linha da
  fila criada (id + estado); no caso de falha, colar o motivo real devolvido pela api.
- Remover uma série de teste: mostrar os dois caminhos — `deleteFiles=false` preservando os arquivos e
  `deleteFiles=true` apagando (contagem de arquivos antes/depois no disco).
- Continuar assistindo: clicar e abrir o player do EP correto (citar o EP que a tela mostrou e o que o
  player abriu).
