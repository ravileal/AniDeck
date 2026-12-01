# Deriva de contrato (contract drift)

`scripts/contract-drift.mjs` compara os dois lados de um contrato que hoje ninguém compara: as
formas que o `apps/api` **declara** e as que o `apps/web` **redeclara à mão**. O web não pode
importar os tipos do api (o bundle não puxa Nest nem código Node), então `apps/web/src/api/types/*`
é uma cópia manual de `docs/contracts.md`. Um campo que existe de um lado e não do outro compila,
passa no teste e quebra na tela — é essa a classe de bug que o medidor existe para tornar visível.

A ideia é a mesma de `scripts/check-player-contract.sh`: não confiar que os dois lados concordam,
medir. A diferença é que ali o contrato é um número de versão em HTTP e aqui é a forma dos tipos,
lida com a API do compilador TypeScript (o `typescript` já é dependência do repositório).

**Catraca, não relatório solto.** O script mede; `contracts-drift-baseline.json` decide o que já é
dívida conhecida. Sem flag, ele só imprime e sai `0` — a saída é byte a byte a mesma de antes da
baseline existir, e há um teste (`scripts/fixtures/contract-drift-report.golden`) que a congela. Com
`--strict` ele sai `1` **apenas** para um achado que a baseline não registra. Com `--update` ele
reescreve a baseline, e **só para baixo**: um achado que ela nunca teve é recusado, id por id, e
nada é gravado.

Ele é o quarto passo do `scripts/gate.sh` (passo `contracts`, junto de `node --test
scripts/*.test.mjs`), e o único dos medidores que roda **antes** do `test`. O passo está descrito em
[quality-gates.md](quality-gates.md#o-passo-contracts).

## Como rodar

```sh
node scripts/contract-drift.mjs                     # relatório completo, exit 0 (saída congelada)
node scripts/contract-drift.mjs --strict            # exit 1 só para deriva fora da baseline
node scripts/contract-drift.mjs --update            # reescreve a baseline — shrink-only
node scripts/contract-drift.mjs --json | jq '.summary'
node scripts/contract-drift.mjs --max-depth=3       # desce mais níveis de objeto aninhado
node --test scripts/contract-drift.test.mjs         # testes, sobre árvores de fixture
```

## O que ele compara

### 1. DTO drift

**Lado api.** Todo `interface`/`type` exportado cujo nome termina em `Dto`, em qualquer arquivo de
`apps/api/src` — não só `**/dto/**` e `**/*.dto.ts`, porque algumas formas moram ao lado do service
(`QueueTranslationDto`, em `queue-item.dto.ts`, é o caso normal). Somam-se os tipos que os métodos de
controller **respondem** (`Promise<X>`, `X[]`, `X | null`), que é o "mapper de resposta" que o
compilador consegue encontrar: o tipo de retorno declarado no controller é o contrato do mapper,
more ele em que arquivo morar. Por fim, todo tipo nomeado alcançável a partir de uma propriedade
desses DTOs entra no índice (`AnimeMetadata` atrás de `AnimePreviewDto`, `ParsedRelease` atrás de
`ReleaseDto.parsed`).

**Lado web.** Todo `interface`/`type` exportado em `apps/web/src/api/**` cujo nome termina em `DTO`
(a convenção que o próprio barrel documenta). Nome normalizado = minúsculas, sem o sufixo `dto`:
`SeriesDto` ↔ `SeriesDTO` ↔ `SeriesDTO`. Dois tipos do api que normalizam para o mesmo nome são
marcados ambíguos e **não** são comparados.

**Comparação.** Propriedade a propriedade, com o `TypeChecker`:

| o que | como é comparado |
|---|---|
| presença | campo do api que o web não declara; campo do web que o api não declara |
| optionalidade | `campo?` de um lado e `campo` do outro |
| nulabilidade | `x` vs `x \| null` |
| primitivo / array / união | conjunto de tipos (união de literais comparada como conjunto, não como texto) |
| objeto aninhado | desce dois níveis por padrão (`--max-depth`; o objeto raiz não conta) |
| `Record<K,V>` | compara chave e valor; não é pulado |
| `any`, parâmetro de tipo, união de objetos, interseção, índice misturado com propriedades | `unresolved` — reportado, nunca dado como igual |

Cada achado traz `arquivo:linha` dos **dois** lados e o caminho completo (`EpisodeDto.download.infoHash`).

### 2. Route drift

**Lado api.** `@Controller('…')` + decorators de método (`@Get`, `@Post`, `@Patch`, `@Put`,
`@Delete`, `@Head`, `@Options`), inclusive em controllers que moram em `*.subscriber.ts`. Quando a
classe não tem decorator de método próprio, a classe-base é resolvida pelo checker (o
`SubscriberController` do pacote event-hub é quem declara o `@Post()` dos quatro subscribers):
quatro rotas vivas seriam perdidas se só o corpo da classe fosse lido. Base que não resolve vira
`route-unresolved`, não silêncio. `:id`, `:seriesId` e `:param` são o mesmo segmento posicional —
o nome do parâmetro não é o contrato.

**Lado docs.** Três formas presentes em `docs/contracts.md`: linha da tabela de endpoints
(`| GET | \`/api/v1/series/:id\` |`), prosa com verbo (`POST /api/v1/queue {…}`), verbo composto
(`\`GET/PATCH/DELETE /api/v1/scoring\``) e caminho citado sem verbo. Só entram caminhos de
`/api/v1`, `/health` e `/config`: `/api/local/*`, `/run`, `/cues` e `/api/torrents` são do player,
não deste api.

**Resultado por rota do api:** documentada com o verbo certo; só o caminho citado
(`path-without-verb`, é reportado mas não falha — o caminho está documentado, o método não); ou
ausente (`undocumented`). No sentido contrário, verbo documentado que o api não declara vira
`documented-only`.

### 3. Call sites do web

Todo literal de string em `apps/web/src/**` que começa com `/api/v1`, `/health` ou `/config`.
Template literal vira `:param` (`\`/api/v1/series/${segment(id)}\`` → `/api/v1/series/:param`),
query string e hash são cortados. Um caminho que o web chama e o api não declara é
`web-path-unknown`. O verbo não é comparado no call site: quem o carrega é o `get`/`send` do
cliente, não o literal.

## Categorias de achado

| kind | significado | falha `--strict`? |
|---|---|---|
| `field-missing` | o api sempre envia, o web não declara | sim |
| `field-missing-optional` | o tipo do api marca o campo como opcional, o web não declara | não |
| `field-extra` | o web declara um campo que nenhum DTO do api declara | sim |
| `optionality` | um lado opcional, o outro obrigatório | sim |
| `nullability` | um lado aceita `null`, o outro não | sim |
| `type` | primitivo, array, união de literais ou `Record` diferentes | sim |
| `unresolved` | o compilador não conseguiu achatar o tipo | não |
| `undocumented` / `documented-only` / `web-path-unknown` / `route-unresolved` | rota | sim |
| `path-without-verb` | rota cujo caminho aparece nos docs sem o verbo | não |
| `no-api-type` | espelho do web sem contraparte no api (com o tipo mais parecido, quando há) | não |

`unresolved` e `field-missing-optional` não entram na catraca: um ponto cego não é uma deriva
provada, e um campo que o próprio api declara opcional não pode quebrar um consumidor que o ignora.
Os dois continuam aparecendo no relatório. `path-without-verb` e `no-api-type` também ficam fora pelo
mesmo motivo: são perguntas, não diferenças provadas.

## A baseline (`contracts-drift-baseline.json`)

```json
{
  "note": "Known contract drift, read by scripts/contract-drift.mjs (gate step `contracts`). Shrink-only: …",
  "version": 1,
  "findings": {
    "AnimeMetadata.bannerImage:field-missing": { "count": 1 },
    "SeriesDto.genres:optionality": { "count": 1 },
    "GET /api/v1/series/:param:undocumented": { "count": 1 }
  }
}
```

**A chave é o achado, não o lugar.** O id é `Tipo.campo:kind` para DTO (`AnimeMetadata.bannerImage:field-missing`)
e `MÉTODO /caminho:kind` (ou `/caminho:kind`) para rota. `arquivo:linha` fica no relatório e **não**
entra no id: mover a declaração quarenta linhas abaixo, renomear um parâmetro de rota (`:id` →
`:seriesId`) ou reescrever o texto da explicação não pode fazer uma divergência conhecida parecer
nova. O que muda a identidade é o contrato: outro tipo, outro campo, outro kind, outro caminho.

**`count` é instância, não nome.** O mesmo id pode aparecer mais de uma vez (um tipo aninhado em dois
pais, por exemplo). A baseline promete o número: uma segunda instância de um id conhecido é deriva
nova e o `--strict` reprova. Encolher o número é permitido; crescer, não.

### Regra shrink-only

```sh
node scripts/contract-drift.mjs --update
```

- achado que **sumiu** da árvore → sai da baseline, e o comando imprime `dropped <id> — fixed`;
- achado que **continua** → mantém o `count` medido (nunca maior que o registrado);
- achado **novo** → o comando **recusa**: imprime `would add <id>` para cada um, sai `1` e não
  escreve nada. Gravar um achado novo é decisão de uma pessoa, no commit que conserta (ou aceita) a
  deriva — não um efeito colateral de rodar um comando para o gate ficar verde.

Essa é a diferença entre esta baseline e `pnpm quality --update --force`: lá existe uma porta
explícita para aceitar crescimento; aqui não existe porta nenhuma. Se o achado é legítimo, o caminho
é corrigir o contrato ou declarar o campo que falta — o medidor não aceita ser convencido.

O arquivo foi criado **uma vez**, no commit que ligou a catraca, a partir da lista medida naquele
momento (57 achados). Dali em diante ele só encolhe. Apagar o arquivo não é saída: sem baseline,
`--strict` trata **todo** achado como novo e reprova com a mensagem de baseline ausente — falha
fechada, não passe livre.

### O que a catraca não vê

O id é estrutural (`Tipo.campo:kind`), não o conteúdo do achado. Consequência a declarar: mudar o
**tipo** de um campo que já está divergindo mantém o mesmo id e não reprova — `ParsedRelease.resolution`
já é um achado conhecido do tipo `type`, e trocar o vocabulário que o parser emite continua sendo
aquele achado conhecido. A catraca garante "este campo passou a divergir", não "a divergência mudou de forma". Ler
o relatório em `--strict` (bloco `dto drift`) é o que mostra o conteúdo atual; o id é o que decide se
o gate reprova. Amarrar o id ao texto do achado seria pior: qualquer ajuste num campo já divergente
viraria id novo, o `--update` recusaria, e a única saída seria editar o JSON à mão.

### Estado da catraca

`--strict` contra a baseline commitada: 5 achados conhecidos, 0 novos, exit 0. O relatório mede 6 —
os 5 que falham, todos do tipo `type`, e um `unresolved` em `ScoringDto.profile.values` que nunca
falha. Os 5 são deliberados e estão justificados um a um em
[`contracts/README.md`](../contracts/README.md#deliberate-loosening): são espelhos mais frouxos que o
api de propósito, não dívida esquecida. Rotas seguem em zero deriva.

A catraca nasceu com 57 achados e hoje carrega 5: cada `--update` remove a entrada que sumiu, e a
partir daí o gate cobra aquele campo para sempre. Corrigir um dos 5 é possível, mas o motivo escrito
precisa sair junto.

## Saída

Texto: cabeçalho com o tamanho dos dois lados, bloco `dto drift` (uma linha por achado, `kind`,
`Tipo.caminho`, `api arquivo:linha`, `web arquivo:linha`, explicação), bloco `routes`, bloco
`unresolved` (espelhos sem par e tipos ilegíveis), um `summary` com as contagens por categoria e, em
`--strict`, um bloco `baseline` com os ids novos e a linha final de veredito. **Sem flag a saída é
congelada**: o último veredito (`--strict would exit 1`) fala do que o medidor mediu, não do que a
catraca faria — quem julga o gate é a invocação `--strict`, e o golden
`scripts/fixtures/contract-drift-report.golden` reprova qualquer mudança de byte nesse modo.

`--json` devolve `{ mode, maxDepth, contracts, summary, dtoDrift, routes, unresolved, compared }`,
mais `baseline` e `ratchet` (`known`, `added`, `removed`, `present`) sob `--strict`; `summary.failsStrict`
diz o que o `--strict` faria sem baseline nenhuma.

Achados idênticos vêm de dois pais (o `PlaybackDto` aparece dentro de `WatchEpisodeDto` e sozinho)
são contados uma vez: a chave é `kind + arquivo:linha dos dois lados + nome do campo`.

## O que este medidor não vê

Esta lista é parte do contrato do script: o que está aqui **não** foi verificado.

1. **Nada em runtime.** Um campo pode existir dos dois lados e ainda chegar `null`, com outro nome
   (`toXDto` montado à mão, spread de linha do banco) ou sumir num interceptor de serialização. O
   script não executa request nenhum.
2. **O corpo que o mapper realmente monta.** O que é comparado é o tipo **declarado** do DTO, não o
   literal que o service devolve. Um mapper cujo retorno é `unknown`/`any` só está coberto pela
   interface que ele diz satisfazer — e um campo acrescentado por interseção no controller
   (`AnimeMetadata & { matchScore }`) aparece como `field-extra` no web, porque o tipo do DTO não o
   declara (o `matchScore` real é esse caso).
3. **Profundidade.** Abaixo de `--max-depth` (2 por padrão) o objeto não é comparado. `Pick`, `Omit`,
   tipos mapeados e genéricos que o checker não achata viram `unresolved`.
4. **Espelhos fora de `apps/web/src/api`.** O script só olha tipos `*DTO` naquele diretório. A
   camada de TV (`apps/web/src/api/tv/types.ts`) redeclara a série com outros nomes (`TvSeries`) e
   converte o payload em runtime (`normalize.ts` lê `unknown` com guardas): é outro mecanismo de
   espelhamento e não é comparado aqui — hoje é o ponto cego mais largo do medidor.
5. **Semântica.** Dois `string` que significam coisas diferentes passam; um comentário que mente
   passa; um campo renomeado nos dois lados com o mesmo tipo passa. O medidor compara forma, não
   intenção.
6. **Rotas dinâmicas.** `RouterModule`, prefixo montado em runtime e rotas registradas fora de
   decorator não aparecem. Corpo e query string não são comparados: só método + caminho.
7. **A prosa dos docs.** Basta o caminho aparecer em qualquer lugar de `docs/contracts.md` para a
   rota contar como documentada; o medidor lê caminhos, não parágrafos.

## Estado medido neste repositório

Em `1cc0994` (primeira medição, nenhuma correção aplicada): 61 tipos `Dto` no api, 50 espelhos
`DTO` no web, **40 pares comparados**, 52 rotas, 44 call sites.

```
dto 72 (missing 9, missing-optional 13, extra 4, optionality 27,
        nullability 7, type 11, unresolved 1)
routes 0 (undocumented 0, documented-only 0, web-unknown 0)
11 espelhos do web sem contraparte no api
```

Os achados que mais doem, na ordem em que importam:

- **`SeriesDTO` do web omite quatro campos que o api sempre envia**: `bannerImage`, `genres`,
  `studios` e `averageScore` (`series.dto.ts` 95/100/114/119 → `types/series.ts:10`). O tipo
  `SeriesDTO` do web não tem como ler o banner que a tela de detalhe pinta; quem lê é a camada de TV,
  com um tipo próprio e normalização em runtime. É a deriva exata que motivou o medidor.
- **`EpisodeDto.download.infoHash`** existe no api e não no `EpisodeDownloadRefDTO` do web — o campo
  que a tela usa para casar o `download.progress` com a linha da fila não está declarado.
- **`QueueItemDto.removedEpisodes`** sempre enviado, ausente no `QueueItemDTO`.
- **`QueueTranslationDTO.progress`** é declarado pelo web e **nunca** enviado pelo api; e o `status`
  do web aceita `'translating'`, que o api não produz (`'ok' | 'skipped' | 'failure'`).
- **`QueueHistoryTorrentDTO`** é o irmão trocado: 3 de 12 campos em comum com o
  `QueueHistoryTorrentDto` do api (que é o lado do swap) e **12 de 12** com `QueueHistoryItemDto`
  (o item da cadeia). Nome igual, forma diferente; o medidor reporta como `no-api-type` em vez de
  inventar 12 achados de campo.
- **`ParsedRelease`**: o web fecha `codec`, `resolution` e `source` em uniões de literais e o api
  declara `string | null`; `subs` é `string` no api e união fechada no web. Um valor novo do parser
  atravessa o contrato sem aviso de um lado.
- **`QueueTransitionDTO.from/to`** são `string` no web e a união `QueueState` no api: o web perde o
  enum, e `QueueHistoryHealthDTO.verdict` usa o vocabulário de swap (`no_candidate`) onde o api
  manda o de saúde (`complete`, `healthy`, `stopped`).
- **27 `optionality`**: quase todos são o "leitura defensiva" documentado no código (`phase?`,
  `pausedAt?`, `chainId?`, os campos de `playback`), onde o web aceita um api mais antigo. Não são
  bugs por si, mas são o lugar onde o web deixa de prometer o que o contrato promete.
- **11 espelhos sem par** (`HealthDTO`×`HealthResponse`, `ConfigDTO`×`ConfigResponse`,
  `SeriesDetailDTO`×`SeriesWithEpisodesDto`, `DownloadAllResultDTO`, `RemoveSeriesResultDTO`,
  `QueueSwap*`), todos com o tipo equivalente sugerido por sobreposição de campos.
- **Rotas: zero deriva.** As 52 rotas declaradas aparecem nos docs com o verbo certo, e os 44 call
  sites batem com um caminho declarado — medido, não assumido.

Corrigir a deriva é outro trabalho; este medidor nasceu para medir primeiro.
