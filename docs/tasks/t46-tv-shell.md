# T46 — Modo TV: anel de foco, navegação, splash e o título do player

Branch: `feat/tv-shell`.

Sete queixas do modo TV. Tudo em `apps/web/src/tv/**`; nada aqui mexe na página desktop nem no pacote
do player (as duas já têm lane própria).

## 1. O anel de foco saiu do lugar certo ao ir para a esquerda e ao subir

Regra: da **lista de episódios**, mover para a esquerda leva aos **botões da primeira linha** (voltar,
chips, baixar), nunca ao item de remover da biblioteca; para chegar em **Remover da biblioteca** o
caminho é mover **para baixo**. E estando em Remover da biblioteca, mover **para cima** volta aos botões
da primeira linha, nunca para "excluir". Escreva a ordem das paradas em um mapa explícito (nada de
`querySelectorAll` na ordem do DOM) e cubra cada transição com teste de teclado.

## 2. A tag "ao vivo" não faz sentido onde o episódio está baixado

Regra: o selo "ao vivo" só aparece quando o episódio **não** tem arquivo; com `hasFile` verdadeiro a
linha mostra o estado de biblioteca (pronto para assistir). O mesmo vale para o texto do rodapé da
faixa.

## 3. Abrir a página de um anime pela busca cai no layout de browser

Medido: a busca da estante navega para a rota desktop (`/anilist/:id`, formato browser) e o voltar
retorna à biblioteca desktop. Regra: no modo TV toda navegação de anime resolve para rotas `/tv/**`;
o voltar retorna à estante TV (não à biblioteca desktop) e o layout nunca troca no meio do caminho.

## 4. Splash screen no modo TV

Regra: uma tela de abertura própria do `/tv` (marca + animação curta), que sai quando a primeira
listagem carrega e **não** reaparece em cada navegação interna. Sem bloquear o foco por mais de ~1 s e
sem piscar em conexão rápida.

## 5. "não deveríamos mostrar barra lateral com scroll" no modo TV

Regra: a barra lateral do modo TV nunca ganha scroller visível (conteúdo cabe ou é paginado), e uma
lista longa de seções não empurra o conteúdo: medir no CSS (`.is-tv`/`tv.css`) e provar com teste de
layout que `overflow` da barra não produz barra.

## 6. Excluir anime: animação em vez de label vermelha

Regra: ao remover anime, o item sai com a mesma animação/transição usada para "remover da
biblioteca" (fade/colapso do card), sem bloco vermelho de confirmação no item. A confirmação continua
em dois passos no controle remoto, mas a **superfície** é o card animado.

## 7. Ao abrir o player de um episódio, mostrar EP e season antes do nome do anime

Regra: o cabeçalho do player (e a tela de espera) mostram "T{n} · EP{nn}" primeiro e o nome da série
depois, na mesma linha, com o episódio em peso maior. Nada de título invertido em nenhuma das duas
telas (série e player).

## Owner paths

- `apps/web/src/tv/TvSeriesPage.tsx` — ordem das paradas, selo ao vivo, animação de remoção, título
- `apps/web/src/tv/useTvFocus.ts` — mapa de paradas (sem ordem de DOM)
- `apps/web/src/tv/TvShelfPage.tsx` — navegação de anime em rotas `/tv/**`, volta para a estante
- `apps/web/src/tv/TvPlayPage.tsx` — título EP+season antes da série
- `apps/web/src/tv/TvShellPage.tsx` / `tv.css` (o que existir de shell) — splash e barra lateral
- `apps/web/src/tv/seriesNavigation.ts` — helpers de rota/label
- `apps/web/src/tv/*.test.tsx` — cada transição de foco, splash, selo, título
- `apps/web/src/routes.tsx` — só se faltar rota `/tv/**` para preview
- este arquivo

Não tocar em `apps/web/src/pages/**` (outras lanes), no pacote do player nem em `apps/api/**`.

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Testes de teclado citando cada transição pedida: lista → esquerda → primeira linha; lista → baixo →
  remover da biblioteca; remover → cima → primeira linha.
- Splash: teste de componente provando que ela aparece uma vez e some no primeiro carregamento.
- Barra lateral: asserção de estilo (`overflow-y` distinto de `auto`/`scroll`) ou ausência de scroller
  medido por `scrollHeight <= clientHeight` no teste.
- Se possível no sandbox, abrir `/tv` num navegador headless e citar o que apareceu (splash + estante).
