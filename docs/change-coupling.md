# Acoplamento por mudança (change coupling)

`scripts/change-coupling.mjs` responde a uma pergunta que o grafo de imports não responde: **quais
arquivos mudam juntos no mesmo commit**. Dois arquivos que sempre se movem juntos estão acoplados
mesmo sem nenhum `import` entre eles; dois que se importam mas nunca mudam juntos não são acoplados
na prática. A métrica é medida, não declarada — é a diferença entre o desenho e o que acontece.

**Só relatório.** O script não escreve nada e não está ligado ao `scripts/gate.sh`, ao
`scripts/quality.mjs`, ao `.husky` nem ao CI. Nada quebra por causa dele.

## Como rodar

```sh
node scripts/change-coupling.mjs                       # janela inteira, top 20
node scripts/change-coupling.mjs --top=15              # top 15
node scripts/change-coupling.mjs --since=HEAD~200 --until=HEAD~100
node scripts/change-coupling.mjs --exclude-message='^(refactor|chore\(quality\))'
node scripts/change-coupling.mjs --json | jq '.pairs[:10]'
node --test scripts/change-coupling.test.mjs           # testes, sem git
```

## Métricas por par

| campo | conta | leitura |
|---|---|---|
| `shared` | commits que tocaram os dois arquivos | volume de evidência |
| `commits_a` / `commits_b` | commits que tocaram cada arquivo na janela | churn de cada lado |
| `support` | `shared / min(commits_a, commits_b)` | fração das mudanças do arquivo mais raro que arrasta o outro; 1.0 = sempre juntos |
| `confidence_a→b` | `shared / commits_a` | das mudanças de `a`, quantas também tocaram `b` |
| `confidence_b→a` | `shared / commits_b` | o mesmo na outra direção |
| `avgFiles` | média de arquivos por commit, só nos commits compartilhados | quão barulhento é o par |

O `--min-support` filtra pela direção mais fraca (o arquivo raro) e o `--min-confidence` pela mais
forte (o arquivo cujo churn arrasta o outro): juntos significam "andam juntos com frequência, e pelo
menos um deles quase nunca anda sozinho".

A ordenação usa `score = support × shared / sqrt(files-per-commit)`. `support` diz a força do par; o
segundo fator premia volume de evidência e pune largura de commit, porque seis co-mudanças espalhadas
em commits de 20 arquivos valem menos que seis em commits de 3.

## Filtros (é o que torna a métrica honesta)

1. **`--no-merges` é obrigatório.** O `git log` nunca roda sem ele. Um merge lista os dois lados do
   branch: o mesmo arquivo apareceria duas vezes na mesma mudança lógica e todo par tocado pela
   branch seria inflado. A quantidade de merges ignorados entra no resumo.
2. **`--max-files-per-commit` (padrão 25).** Commit que toca mais arquivos que isso é descartado, e
   o total aparece no resumo. Refatoração mecânica, formatador e bump de dependência acoplam tudo
   com tudo; um par que só se encontra nesse commit não diz nada sobre o código.
3. **Renomes são seguidos (`-M`).** O log usa `--name-status` em vez de `--name-only` para que as
   entradas `R` carreguem o caminho antigo; todo caminho histórico é dobrado no nome que o arquivo
   tem hoje. Sem isso, um arquivo renomeado viraria dois meios-arquivos, cada um com metade do churn.
4. **Caminhos gerados/ruído são ignorados**: lockfiles, `quality-baseline.json`,
   `cycles-baseline.json`, `docs/**`, `*.md`, saída de `dist/`/`build/`, `coverage/`, snapshots,
   `vendor/**` (tarball do player, binário renomeado a cada bump). `--ignore=<glob,...>` **estende**
   a lista. O filtro de tamanho conta os arquivos depois dessa lista, não o churn bruto.
5. **`--exclude-message=<regex>`** tira commits por assunto. É como as ondas de refatoração saem da
   janela: `refactor(...)` e `chore(quality)` são edições em massa nossas (uma tela partida em dez
   arquivos, um baseline reescrito) e fabricam acoplamento entre arquivos que só estavam na mesma
   onda. Sem excluir, um ratchet de baseline infla pares que nunca se tocam por outro motivo.
6. **`--min-commits` (padrão 3) em ambos os lados.** Com uma ou duas mudanças um "par" é acidente,
   não hábito.

## Flags

| flag | padrão | efeito |
|---|---|---|
| `--since=<ref\|date>` | início do histórico | começo da janela; aceita `HEAD~200`, branch ou data |
| `--until=<ref\|date>` | `HEAD` | fim da janela |
| `--min-support=<0..1>` | `0.5` | piso da direção mais fraca |
| `--min-confidence=<0..1>` | `0.6` | piso da direção mais forte |
| `--min-commits=<n>` | `3` | mudanças mínimas em cada arquivo |
| `--max-files-per-commit=<n>` | `25` | commits maiores são descartados |
| `--top=<n>` | `20` | pares na tabela/JSON |
| `--ignore=<glob,...>` | — | globs extras, somados à lista padrão |
| `--exclude-message=<regex>` | — | descarta commits cujo assunto casa |
| `--json` | desligado | stdout só com JSON (resumo + pares) |

## Saída

Tabela: `support`, `shared`, as duas confidências, arquivos por commit e o par. Depois um resumo com
commits analisados, merges ignorados, commits descartados por cada filtro, arquivos considerados,
pares vistos e pares acima dos limites. `--json` devolve o mesmo em `{ head, window, filters,
summary, pairs }`.

## O que esperar deste repositório

O topo é dominado por **teste ↔ arquivo testado** (`SeriesPage.test.tsx ↔ SeriesPage.tsx`, 21
commits juntos). Isso é acoplamento real e esperado: o teste muda quando o sujeito muda. Os pares interessantes são os que **não** são teste↔sujeito — `LibraryPage.tsx ↔
SeriesCard.tsx`, `SeriesCard.test.tsx ↔ LibraryPage.tsx` — porque aí a co-mudança aponta para uma
responsabilidade dividida entre telas.

Cuidado com as ondas de refatoração: `refactor(...)`/`chore(quality)` movem dezenas de arquivos por
motivo mecânico. Rode com e sem `--exclude-message` e compare; se o ranking mudar muito, o sinal
está vindo da onda, não do desenho. Neste histórico, com o teto de 25 arquivos, a maior parte das
ondas já cai no filtro de tamanho — a exclusão por mensagem mexe em 13 commits e o top 15 não muda
de ordem, só alguns `shared` caem em 1.

Acoplamento por co-mudança não é causalidade nem dívida por si só: release train, migração de schema
e correção de contrato fazem arquivos andarem juntos de propósito.
