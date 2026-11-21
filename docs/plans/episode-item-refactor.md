# Plano de refatoração — card de episódio (alta coesão, baixo acoplamento)

Status: **implementação concluída, aguardando re-revisão independente** — ondas 0-5 na `main` (`de8eedc`), 21/nov. (pedido do usuário em 21/nov: *"criar um plano de refatoração do componente de item de EP e seus relacionados … e ainda realizar a implementação de testes unitários em cada um deles e testes integrados entre componentes"*).

## 0. Progresso

| onda | estado | prova |
|---|---|---|
| 0 — matar estado preso | **feita** (`ab8d41c`) | 13 linhas medidas na TV: 6 sem botão → 0; resposta de playback amarrada a `episodeId + hasFile + fila` (`apps/web/src/tv/episodePlayback.ts`) |
| 1 — `state.ts` + tabela | **feita** (`5fcf40e`) | 42 testes de decisão |
| 2 — `actions.ts` + `EpisodeCard` | **feita** (`5fcf40e`) | 21 + 27 testes (total 90 novos) |
| 3 — `useEpisodeData` com invalidação | **feita** (`refactor/episode-data-and-card`) | 10 testes do hook; `TvSeriesPage.tsx` de 2.402 para 1.681 linhas |
| 4 — trocar a renderização na tela | **feita** (mesma lane) | 9 testes da skin `still` + 5 de integração; 0 divergências contra a API em 3 séries |
| 5 — remover caminhos mortos e medir | **feita** (T83) | `TvSeriesPage.tsx` 1 683 → **1 171** linhas; 958 testes em `apps/web` |

### Correções nascidas das revisões (fora das ondas)

| item | estado | prova |
|---|---|---|
| T80 — foco não sobrevive ao lixeira removido | feito (`8817fde`) | 3 remoções reais: 0/390-430 amostras com foco em controle ausente; 1 OK → 202 |
| T81 — foco segue qualquer troca de controle no mesmo slot | feito (`2a397b3`) | `Baixar→Cancelar`, `Excluir→Baixar`, `Cancelar→Baixar` com 0 violações em 246/444/643 amostras |
| T83 — as seis reprovações da revisão | feito (seção 9) | 0 quadros de falha na carga de `/tv/series/3`, 6/6 remoções com anel e faixa, 0 códigos na tela |
| T84 — selo de sucesso sobre arquivo sumido; retentativa que desistia | feito (`e4b1f0e`) | 171 linhas com 0 selos sobre a frase de arquivo sumido; leitura bloqueada por 110 s se corrigindo sozinha sem recarregar |



## 1. Diagnóstico medido (o porquê)

`apps/web/src/tv/TvSeriesPage.tsx` tem **2 295 linhas** e decide, no mesmo arquivo, busca de dados, cache de playback, fila, foco de TV, navegação, remoção e a renderização do card. São **62 atributos `data-*`** distribuídos entre a linha, o card, os botões e os selos.

Medição em 21/nov, `/tv/series/4`, 13 episódios, com a API ao lado:

| linha | API diz | card mostra |
|---|---|---|
| S01E01, S01E02 | **sem arquivo** (apagados horas antes) | `data-playable="true"`, só botão "Excluir" |
| S01E03, E04, E05, E10, E11, E13 | ver tabela | `data-playable="true"`, **nenhum botão** |
| S01E06…E09, E12 | com arquivo | `data-playable="true"`, "Excluir" |

Duas classes de defeito aparecem nessa tabela:

1. **Estado preso**: um episódio apagado continua "tocável". Causa: o mapa de playbacks guarda a última resposta boa e **nunca invalida** quando o episódio perde o arquivo (`TvSeriesPage.tsx:698-707` — só atualiza quando a resposta vem, e `null` é tratado como "não sei", não como "mudou").
2. **Nenhum botão**: linhas sem `Baixar`, sem `Assistir` e sem `Excluir` — o card combina quatro booleanos independentes (`playable`, `canWatchNow`, `downloadable`, `cancelItemId`) e uma condição de remoção, e existe combinação em que **todos** dão falso.

Ou seja: não é "mais um bug". É um componente que calcula o mesmo estado em vários lugares e não tem uma fonte única de verdade.

## 2. Arquitetura alvo

```
apps/web/src/tv/episode/
  state.ts            # 1 função pura: deriveEpisodeCardState(input) -> EpisodeCardState
  state.test.ts       # matriz completa (tabela de decisão)
  actions.ts          # ações por estado, como dado (não como if)
  actions.test.ts
  EpisodeCard.tsx     # apresentacional: recebe state + callbacks, ZERO fetch
  EpisodeCard.test.tsx
  EpisodeList.tsx     # container: lista + teclado/foco, sem regra de negócio
  useEpisodeData.ts   # fetch de série + playbacks com INVALIDAÇÃO por (id, hasFile, queueState)
  useEpisodeData.test.ts
docs/plans/episode-item-refactor.md   # este arquivo
```

Regras de ouro:

- **Um único `switch` sobre a união** decide ícones, rótulos e botões. Nenhum booleano solto atravessa a fronteira do card.
- **O card não sabe de API**: recebe `state` e `on*` callbacks. Testá-lo é render + asserção, sem mock de rede.
- **A derivação é pura e testável sem DOM**: `deriveEpisodeCardState` recebe `episode`, `playback`, `queueItem`, `now` e as flags de remoção.
- **Cache com chave que inclui o que a ação muda**: `hasFile` entra na chave; sucesso de delete remove a entrada; falha mantém a última resposta **com** o motivo.

### 2.1 A união (fonte única de verdade)

```ts
export type EpisodeCardState =
  | { kind: 'upcoming' }                                   // não estreou
  | { kind: 'unavailable'; reason: 'no_release' }           // estreou, sem release
  | { kind: 'missing' }                                     // pode baixar
  | { kind: 'preparing'; note?: string }                     // fila em preparação
  | { kind: 'downloading'; percent: number; cancelable: boolean }
  | { kind: 'downloaded'; progress?: EpisodeProgress }        // tocável
  | { kind: 'removing'; undoOpen: boolean; busy: boolean }    // delete + janela
  | { kind: 'failed'; reason: string; retryable: boolean };
```

### 2.2 Matriz de ações (o contrato do card)

| estado | play | baixar | cancelar | excluir | desfazer | barra/anel |
|---|---|---|---|---|---|---|
| `upcoming` | — | — | — | — | — | selo de data |
| `unavailable` | — | — | — | — | — | motivo |
| `missing` | — | **sim** | — | — | — | — |
| `preparing` | — | — | sim | — | — | anel no botão baixar |
| `downloading` | **sim** (assistir enquanto baixa) | — | sim | — | — | anel de progresso |
| `downloaded` | **sim** | — | — | **sim** (2 toques) | — | — |
| `removing` (undo aberto) | — | — | — | — | **sim** (faixa) | anel no botão excluir |
| `failed` | conforme retry | sim | — | — | — | motivo |

Todo estado tem **pelo menos um** controle visível ou um texto que explica a ausência. Um card sem controle e sem motivo é violação de contrato — é exatamente o que a tabela da seção 1 mostra.

## 3. Testes obrigatórios

Unitários (rápidos, sem rede):

1. `state.test.ts` — a tabela 2.2 inteira: para cada linha, todas as saídas (kind, ações permitidas). Inclui os casos que hoje quebram: arquivo apagado com resposta antiga de playback, fila em `preparing`, fila em `failed`, remoção com janela aberta, episódio sem release.
2. `actions.test.ts` — o conjunto de ações por estado (nenhuma ação a mais, nenhuma a menos).
3. `EpisodeCard.test.tsx` — render por estado: rótulos, `aria-*`, presença de cada botão, `disabled` correto, e o invariante **"nenhum estado renderiza zero controles e zero motivo"**.

Integração (container + card + API falsa):

4. `EpisodeList.test.tsx` — fluxo completo: baixar → `preparing` (botão em anel) → `downloading` (progresso) → `downloaded` (play) → excluir (2 toques) → `removing` → `missing` com `Baixar` de volta.
5. Cache: apagar um episódio **remove** a resposta antiga (fim do `playable` fantasma); uma leitura que falha **preserva** as outras linhas (o ganho do T74 continua).
6. Falha de preparação mostra o motivo e oferece nova tentativa.

Sensor de cada item: `node scripts/gate.sh` verde **e** a contagem de testes de `apps/web` subindo; nenhum teste antigo pode ser apagado sem que o novo cubra o mesmo comportamento (listar os substituídos no commit).

## 4. Ondas de execução

- **Onda 0 (urgente, hoje)** — matar o estado preso: chave do cache com `hasFile`, invalidação no delete, e o card nunca renderiza "tocável" para episódio sem arquivo. Teste de regressão + prova viva de que as linhas apagadas voltam a oferecer `Baixar` e que `Excluir` só aparece com arquivo.
- **Onda 1** — `state.ts` + `state.test.ts` (pura, nasce testada; o card atual não é tocado ainda).
- **Onda 2** — `actions.ts` + testes; `EpisodeCard.tsx` apresentacional + testes de render.
- **Onda 3** — `useEpisodeData.ts` com invalidação e testes; container passa a consumir `state` + `actions`.
- **Onda 4** — trocar a renderização monólito pelo card novo, atrás de uma flag de teste por tela (`/tv/series/:id` primeiro), mantendo o foco/teclado intactos; testes de integração.
- **Onda 5** — remover os caminhos mortos do `TvSeriesPage.tsx` (auditoria de código morto) e medir: linhas do arquivo, número de `data-*`, número de testes.

Cada onda: worktree própria, gate verde, merge um por vez, revisor independente sobre a frase do usuário ("botões de acordo com o status", "carrega o EP de forma correta", "botão que não aparece").

## 5. Sensores de sucesso

| métrica | antes | meta |
|---|---|---|
| linhas de `TvSeriesPage.tsx` | 2 295 | ≤ 1 200 |
| pontos que decidem botão | 4 booleanos + 2 condições | 1 `switch` sobre a união |
| testes do card (unit) | 0 | ≥ 20 |
| testes de integração do fluxo | 0 | ≥ 6 |
| linhas com 0 controles e 0 motivo | ≥ 3 (medido) | 0 |

## 6. Riscos

| risco | sensor | quando aparece |
|---|---|---|
| Foco/teclado da TV quebrar na troca de componente | teste de integração de foco + amostragem no navegador | onda 4 |
| Regressão do "não sumir" (T70) e do anel no botão (T74) | testes de `removing` na matriz | ondas 3-4 |
| Cache voltar a apagar todas as linhas (bug do T73/T74) | teste de integração 5 | onda 3 |
| Perder a tradução/duração do player por mudar o payload | E2E do sandbox por onda | todas |

## 7. Onda 0 — entregue (21/nov)

Escopo: matar o estado preso e o card sem botão, **sem** começar a refatoração (isto é Onda 1+).

O que mudou:

- `apps/web/src/tv/episodePlayback.ts` (novo, puro): a resposta de playback passou a ter uma
  **identidade** — `episodeId`, `hasFile` e a fila da qual ela foi construída. O cache só aplica uma
  resposta enquanto a identidade for a mesma; a leitura que falha continua preservando as outras
  linhas (o ganho do T74) e a resposta de uma identidade que o episódio já deixou é descartada. É o
  fim do `playable` fantasma: um episódio apagado deixa de ser tocável na leitura seguinte, sem
  recarregar a tela.
- `episodeRow` não confia mais só na resposta da api para dizer "tocável": sem arquivo e sem download
  em andamento (`queued|published|downloading|importing`) a linha **nunca** é `playable` e volta a
  oferecer `Baixar`.
- `Cancelar` deixou de exigir que a linha fosse "não tocável". As seis linhas medidas respondem
  `mode:"live"` (translation pending import): são tocáveis **e** têm download em andamento, e a regra
  antiga tirava o único botão delas.
- O card ganhou `controls` (`play|download|cancel|delete`) decidido num só lugar, e toda linha sem
  verbo tem `note`: nenhuma combinação renderiza zero controles e zero motivo.

Medição (API do sandbox, `/tv/series/4`, 13 episódios, leitura de agora):

| linha | arquivo | fila | api | antes | depois |
|---|---|---|---|---|---|
| S01E01, E02 | sim | imported | file | play + Excluir | play + Excluir |
| S01E03, E04, E05, E10, E11, E13 | não | published/downloading | live | play, **nenhum botão** | play + **Cancelar** |
| S01E06…E09, E12 | sim | imported | file | play + Excluir | play + Excluir |
| E01 com o arquivo apagado e a resposta antiga no cache | não | — | file (obsoleta) | play, **nenhum botão, sem motivo** | **Baixar** + motivo |

A api já não tem o estado do dia da medição original (E01/E02 voltaram a ter arquivo), então as duas
últimas linhas acima foram medidas com o payload real de E01/E03 sem o arquivo e com a resposta
anterior em cache — que é exatamente o caso relatado (`data-playable="true"` num episódio sem arquivo).

Sensores: `apps/web` de 777 para 795 testes (18 novos: 6 do card, 12 do cache); `GATE: PASS`.

Fora do escopo, para a Onda 1: a união `EpisodeCardState` substitui os booleanos, e a matriz de ações
passa a ser o contrato do card em vez de uma derivação dentro de `episodeRow`.

## 8. Ondas 3-4 — entregue (21/nov)

Escopo: a tela deixa de decidir o card. As ondas 1-2 não foram reescritas; três pontos do que
existia **faltavam para a tela funcionar** e estão listados abaixo, com o motivo.

O que mudou:

- **`apps/web/src/tv/episode/useEpisodeData.ts`** (novo, 163 linhas) — a série, os episódios em ordem
  de exibição e as respostas de playback, cada uma amarrada à sua identidade (`episodeId` + `hasFile`
  + fila). Duas regras: `playbackOf(episode)` recusa a resposta cuja identidade o episódio já deixou
  (o fim do `playable` fantasma, agora checado também no render, não só no merge), e `invalidate(id)`
  esquece **uma** entrada e relê **só ela** — a remoção de um episódio não mexe nas outras linhas.
  Leitura que falha não apaga nada (T74): o efeito só pergunta pelas identidades sem resposta, então
  uma linha já respondida não é re-perguntada nem quando a temporada é relida.
- **`apps/web/src/tv/episode/row.ts`** (novo, 234 linhas) — `episodeRow` virou a leitura de **um**
  estado: `deriveEpisodeCardState` decide, `actionsFor` diz quais verbos existem, e os campos
  antigos (`playable`, `controls`, `cancelItemId`, `note`, `orb`, `seal`) são derivados dela. Nenhuma
  combinação de booleano decide botão fora da tabela.
- **`apps/web/src/tv/episode/EpisodeCard.tsx`** — a onda 2 ganhou a skin **`still`** (a linha da TV:
  still, círculo, selo e os três cantos), alimentada pelo mesmo `state`/`actionsFor`. Não é um
  segundo card: é o mesmo componente, com a pintura que a TV já aprovava, mais `forwardRef` para o
  anel registrar a linha.
- **`apps/web/src/tv/episode/useDownloadPercents.ts`** (novo) — o join da fila com o progresso do
  Transmission saiu da tela (era a última busca de dados dentro do `TvSeriesPage`).
- **`TvSeriesPage.tsx`** — 2.402 → **1.681 linhas** (-721). O que sobrou é orquestração: a remoção
  (write, prova, leitura, janela de desfazer), a espera de "assistir enquanto baixa", o anel, os
  chips e a coluna da esquerda.

### 8.1 Ajustes nas ondas 1-2 (e por quê)

| ajuste | por quê |
|---|---|
| `preparing` e `downloading` ganharam `playable` | sem esse fato, a tabela dava `play` a uma linha em voo cujo player não serve nada (`mode:"none"`), e o OK morria sem abrir nada; e negava o `play` das seis linhas `live` medidas na TV |
| `failed` com `retryable` concede só `download` | `retry` e `download` são o mesmo `POST …/watch`; dois botões no mesmo canto é uma linha que não se desenha |
| `failed` sem retry (arquivo no disco) concede `retry` + `delete` | a regra aprovada é "arquivo → Excluir": um player que recusa o arquivo não pode fazer a lixeira sumir |
| `EpisodeCard` ganhou a skin `still` e `forwardRef` | a tela precisava parar de decidir botão sem perder a pintura aprovada; um segundo componente seria o fork que este plano proíbe |
| `no_release` de um episódio persistido vira `missing`, não `unavailable` | "sem arquivo e sem download → Baixar" é a regra aprovada; o índice responder "nenhum release" uma vez não tira do viewer a chance de pedir de novo. `unavailable` fica para a linha sintética, que o tracker não tem como baixar |

### 8.2 Testes

| suíte | antes | depois |
|---|---|---|
| `state.test.ts` | 42 | 45 |
| `actions.test.ts` | 21 | 24 |
| `EpisodeCard.test.tsx` | 27 | 36 |
| `useEpisodeData.test.ts` | — | 10 |
| `episodeFlow.test.tsx` (integração) | — | 5 |
| `TvSeriesPage.test.tsx` | 130 | 130 (3 asserções reescritas na mesma posição) |
| **apps/web** | **43 arquivos / 894** | **45 arquivos / 924** |

Nenhum teste foi apagado. Os três que mudaram de expectativa, e o que os substitui:

| teste antigo | agora |
|---|---|
| `failed and retryable: the reason, a retry, and a download` | `failed and retryable: the reason and the download that fixes it` (um controle, não dois) |
| `failed and not retryable: a retry only` | `failed and not retryable: a retry, and the trash of the file that is already there` |
| `keeps a failed row retryable` (estado) | `keeps a failed row downloadable` + `keeps the trash of a file the player refuses` |

### 8.3 Prova viva (sandbox, 21/nov)

- `/tv/series/4`: **13 linhas**, todas `missing` com `Baixar` e a frase "Assistir enquanto baixa" —
  0 divergências contra `GET /api/v1/series/4`. Mesma conferência em `/tv/series/10` (12 linhas) e
  `/tv/series/2` (13 linhas, com `Cancelar` nas em voo): 0 divergências nas três.
- **3 remoções** amostradas a 25 ms (E03, E04, E05 de `/tv/series/10`): 300–328 amostras cada, 0
  quadros sem o card, 0 quadros sem controle; anel no lixo durante toda a espera, faixa
  `removido/desfazer`, altura 115–132 px (nunca colapsada) e o foco caindo no `Baixar` que voltou.
- **3 trocas de controle** amostradas a 25 ms: `Baixar→Cancelar` e `Cancelar→Baixar` na mesma linha
  (728 quadros, 0 sem controle, 0 com dois cantos, 2 transições) e `Excluir→Baixar` nas três remoções
  (foco em `data-download-focused="true"` no último quadro de cada uma).
- **Player**: `T4 · EP06`, duração **24:29** e faixa **Português (Brazilian)**.


## 9. T83 — as seis reprovações da revisão do bundle (21/nov)

Escopo: fechar, na ordem do spec (`docs/tasks/t83-card-review-gaps.md`), os seis furos que o revisor
independente mediu no bundle `index-CT_0Hhi4.js`. Um deles é sistêmico e mudou a união de estados.

### 9.1 O que mudou

| # | furo | conserto |
|---|---|---|
| 1 | `hasFile` + resposta ausente caía em `failed`: `Falhou: player_unavailable` em 160/160 linhas por 26–75 ms, e 87 linhas presas quando a leitura falhava | novo membro **`unanswered`** na união: arquivo no disco e ninguém perguntou ao player ainda → `play` + `Excluir`, **nenhuma** frase de erro. Só um negativo **explícito** do backend é `failed`. `useEpisodeData` deixou de marcar a temporada respondida com `null`: leitura que falha mantém a resposta anterior, mantém `answered: false` e **volta a tentar** (orçamento por leitura + espera que dobra até 30 s, 8 rodadas) sem recarregar a página |
| 2 | `Em breve` duas vezes no aria e sem data | `upcoming` passou a carregar `airDate` **e** a frase (`Em breve · 27/11`, `copy.ts`); o aria é composto uma vez em `display.ts` e não repete o selo do círculo |
| 3 | remoção intermitente: anel em outra linha, faixa em 0 de 302 quadros | causa medida: o anel seguia o "episódio onde o viewer parou" enquanto a temporada era relida, e um toque num **controle** não contava como interação. `useTvFocus` ganhou `claim()`, que a tela chama em todo toque de controle e em toda tecla que ela consome |
| 4 | `download_failed` / `player_unavailable` na TV | `copy.ts` mapeia 12 motivos para frases em português com fallback genérico; o código só sai em `data-reason` |
| 5 | linha `downloading` com play escondia `Baixando…` | a nota de uma linha em voo não depende mais de `playable`: sempre `Baixando…`, tom `progress` |
| 6 | a tela decidia cópia, o `still` era um saco de 15 campos, `unavailable` era ramo morto, 1 683 linhas | `display.ts` (`episodeDisplay` → um objeto de exibição), `EpisodeCard` pinta `display` + `focus`; `EpisodeList.tsx` (seção, cabeçalho e lista), `useWatchWait.ts` (a espera do player), `useRowSubfocus.ts` (os cantos da linha e a gramática do controle remoto) e `tvSeriesScreen.ts` (chips, grafo de paradas, aviso de remoção) saíram da tela: **1 683 → 1 171**. `unavailable` continua na união com caso real e teste (linha sintética, sem id) |

### 9.2 Testes

| suíte | antes | depois |
|---|---|---|
| `state.test.ts` | 45 | 48 |
| `actions.test.ts` | 24 | 25 |
| `copy.test.ts` | — | 6 |
| `display.test.ts` | — | 11 |
| `EpisodeCard.test.tsx` | 36 | 41 |
| `useEpisodeData.test.ts` | 10 | 13 |
| `episodeFlow.test.tsx` | 5 | 5 |
| `TvSeriesPage.test.tsx` | 130 | 134 |
| `useTvFocus.test.tsx` | 62 | 63 |
| **apps/web** | **45 arquivos / 924** | **47 arquivos / 958** |

Testes que mudaram de expectativa (todos no mesmo lugar, nenhum apagado sem substituto):

| teste antigo | agora |
|---|---|
| `is failed with a reason when the file is on disk and nobody answered` | `is not failed when the file is on disk and nobody asked the player yet` + `is not failed when the read itself failed` + `is failed only on an explicit negative answer` |
| `keeps the trash of a file the player refuses, and offers the retry` | mesmo nome, agora com uma resposta **negativa** explícita (o caso sem resposta é `unanswered`) |
| `failed and retryable: the reason and the download that fixes it` (card) | mesmo nome, esperando `failureCopy(...)` e `data-reason` em vez do código |
| `failed and not retryable: a retry, and the trash…` (card) | mesmo nome, mesma troca |
| `calls an episode whose airDate is ahead "Em breve", and offers no download` | a nota agora é `Em breve · dd/mm` |
| `wears the four circles, with the ring at each episode's own share` | o `getByText('Em breve')` virou a frase datada, **uma** vez |
| 13 testes da skin `still` | mesmos nomes, API nova (`display` + `focus`) |

### 9.3 Prova viva (bundle `index-DCd8-0lU.js`, 21/nov)

- **Carga de `/tv/series/3`** (171 linhas), amostragem a 25 ms desde o primeiro quadro: 373 amostras,
  **0 quadros** com `failed` ou com código na linha; as linhas com arquivo passaram **2 400 amostras**
  em `unanswered` antes de virar `downloaded` (160) — é exatamente a janela em que o bundle reprovado
  pintava `Falhou: player_unavailable`.
- **Leitura bloqueada** (`Network.setBlockedURLs` em `/episodes/*/playback`): 174 amostras, **0
  quadros** de falha, 160 linhas `unanswered` com `play` e lixeira; ao liberar, as mesmas 160 viraram
  `downloaded` **sem recarregar a página** (1 navegação no total). Repetido depois das remoções, com a
  fixture já sem arquivo: as 146 linhas com arquivo ficaram `unanswered` enquanto a leitura estava
  bloqueada (sem frase de erro) e viraram `failed` **com `data-reason="file_missing"`** quando a api
  voltou a responder — ausência de resposta não é recusa; recusa vem com o motivo do backend.
- **6 remoções reais** em `/tv/series/3`, 25 ms: 210–211 quadros cada, **0 quadros** com o anel em
  outra linha, faixa `removido/desfazer` em 200/200 quadros da janela, e o `Baixar` devolvido com
  `data-download-focused="true"`.
- **Troca de controle** em `/tv/series/5`: 438 amostras, **0** sem canto, **0** sem sub-foco, um canto
  por vez; `Baixar/retry → Cancelar` (10,8 s de preparo) e `Cancelar → Baixar`.
- **Datas**: `/tv/series/2`, 5 episódios não exibidos com `Em breve · 27/11`, `04/12`, `11/12`,
  `18/12`, `25/12` — uma vez na linha e uma no aria.
- **Códigos**: `/tv/series/2`, `/tv/series/3` e `/tv/series/10` sem um único token `snake_case` no
  texto da página; a linha reprovada mostra "O download deste episódio falhou." com
  `data-reason="download_failed"`.
- **Player**: `T4 · EP05`, duração **24:29**, faixa **Português (Brazilian)**.

### 9.4 O que o sandbox não provou

- **`player_unavailable` ao vivo**: nenhuma linha pôde ser levada a esse motivo sem derrubar o
  player (docker fora do escopo). A frase é provada por teste (estado, cópia, card) e o caso "leitura
  que falha" foi provado ao vivo pelo bloqueio de rede, que agora pinta `unanswered`.
- **A série da revisão**: `/tv/series/10` já não tem arquivo nenhum, então as 6 remoções foram medidas
  em `/tv/series/3` (mesma tela, mesmo código).
- **Falha de arquivo em massa**: depois das remoções a api re-sondou a fixture de Inuyasha e passou a
  responder `file_missing` para 146 linhas (a pasta no disco do player está vazia). É negativo
  explícito do backend — estado que a união pinta de propósito — e não o defeito do item 1; a medição
  de carga sem falha foi feita antes dessas remoções.
