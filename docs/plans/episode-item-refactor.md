# Plano de refatoração — card de episódio (alta coesão, baixo acoplamento)

Status: **em execução** — Ondas 0, 1 e 2 concluídas e na `main` (21/nov). (pedido do usuário em 21/nov: *"criar um plano de refatoração do componente de item de EP e seus relacionados … e ainda realizar a implementação de testes unitários em cada um deles e testes integrados entre componentes"*).

## 0. Progresso

| onda | estado | prova |
|---|---|---|
| 0 — matar estado preso | **feita** (`ab8d41c`) | 13 linhas medidas na TV: 6 sem botão → 0; resposta de playback amarrada a `episodeId + hasFile + fila` (`apps/web/src/tv/episodePlayback.ts`) |
| 1 — `state.ts` + tabela | **feita** (`5fcf40e`) | 42 testes de decisão |
| 2 — `actions.ts` + `EpisodeCard` | **feita** (`5fcf40e`) | 21 + 27 testes (total 90 novos) |
| 3 — `useEpisodeData` com invalidação | pendente | — |
| 4 — trocar a renderização na tela | pendente | — |
| 5 — remover caminhos mortos e medir | pendente | — |

### Correções nascidas das revisões (fora das ondas)

| item | estado | prova |
|---|---|---|
| T80 — foco não sobrevive ao lixeira removido | feito (`8817fde`) | 3 remoções reais: 0/390-430 amostras com foco em controle ausente; 1 OK → 202 |
| T81 — foco segue qualquer troca de controle no mesmo slot | feito (`2a397b3`) | `Baixar→Cancelar`, `Excluir→Baixar`, `Cancelar→Baixar` com 0 violações em 246/444/643 amostras |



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
