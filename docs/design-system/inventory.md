# Inventário verificado — design system do anime-tracker

Medições sobre `apps/web/src` no worktree `ds/conversao` (commit `a5936e5`). Todo número
abaixo foi medido antes de ser escrito; `--check` compara com os pins do spec e **nunca**
reescreve um pin para passar.

```bash
node scripts/design-system/inventory.mjs          # JSON com as 11 métricas
node scripts/design-system/inventory.mjs --check  # INVENTORY_OK ou divergência, exit 1
```

## Métricas

| Métrica | Medido | Pin | Evidência (`arquivo:linha`) | Comando exato |
| --- | ---: | ---: | --- | --- |
| `themeLines` | 222 | 222 | `apps/web/src/theme.css:1` (última linha `:222`) | `wc -l apps/web/src/theme.css` |
| `appTokens` | 6 | 6 | `apps/web/src/theme.css:27` (`:27`–`:32`, `--bg` … `--danger`) | `node scripts/design-system/inventory.mjs` |
| `uiVariables` | 38 | 38 | `node_modules/.pnpm/@ravileal+ui@1.6.5_react-dom@18.3.1_react@18.3.1__react@18.3.1/node_modules/@ravileal/ui/dist/styles.css:2` (38 nomes distintos) | `grep -oE -- '--ui-[a-zA-Z0-9-]+' "$UI/dist/styles.css" \| sort -u \| wc -l` |
| `tsxTotal` | 215 | 215 | `apps/web/src/App.tsx:1` (amostra; 215 no total) | `find apps/web/src -name '*.tsx' -type f \| wc -l` |
| `tsxProd` | 141 | 141 | `apps/web/src/App.tsx:1` (amostra; exclui `*.test.tsx`/`*.spec.tsx`) | `find apps/web/src -name '*.tsx' -type f ! -name '*.test.tsx' ! -name '*.spec.tsx' \| wc -l` |
| `tsxTest` | 74 | 74 | `apps/web/src/pages/AnimePreviewPage.test.tsx:1` (amostra) | `find apps/web/src -name '*.tsx' -type f \( -name '*.test.tsx' -o -name '*.spec.tsx' \) \| wc -l` |
| `cssFiles` | 8 | 8 | `apps/web/src/tv/tv.css:1` (amostra; `theme.css` medido à parte) | `find apps/web/src -name '*.css' -type f ! -name 'theme.css' \| wc -l` |
| `cssLines` | 3282 | 3282 | `apps/web/src/tv/tvSeries.css:1` (1454 linhas, o maior dos 8) | `find apps/web/src -name '*.css' -type f ! -name 'theme.css' -print0 \| xargs -0 cat \| wc -l` |
| `imports` | 103 | 103 | `apps/web/src/App.tsx:2` (`import { … } from '@ravileal/ui'`) | `grep -rn -- "from '@ravileal/ui'" apps/web/src \| wc -l` |
| `importFiles` | 100 | 100 | `apps/web/src/main.tsx:3` (import de efeito colateral, contado como menção) | `grep -rl -- '@ravileal/ui' apps/web/src \| wc -l` |
| `primitives` | **33** | **26** | `apps/web/src/App.tsx:2` (amostra; lista completa abaixo) | `node scripts/design-system/inventory.mjs` |

## Definições

- `themeLines`: contagem de `\n` de `apps/web/src/theme.css`, equivalente a `wc -l`.
- `appTokens`: nomes `--*` distintos declarados dentro de `:root` em `theme.css`, exceto `--ui-*`.
  Os seis aparecem em `apps/web/src/theme.css:27`–`:32` com valores
  `#0b1422`, `#101c2e`, `#eaf0f8`, `#9fb4cd`, `#00c9a7`, `#f87171`.
- `uiVariables`: nomes `--ui-*` distintos no `dist/styles.css` do `@ravileal/ui@1.6.5` instalado,
  começando em `.../dist/styles.css:2` (`--ui-bg`). Não são variáveis do `theme.css`.
- `tsxTotal` = `tsxProd` + `tsxTest`. Teste = sufixo `.test.tsx` ou `.spec.tsx`.
- `cssFiles`/`cssLines` excluem `theme.css`, que entra sozinho como `themeLines`.
- `imports`: declarações `import … from '@ravileal/ui'` (inclui `import type`); o import lateral
  `import '@ravileal/ui/styles.css'` em `apps/web/src/main.tsx:3` **não** entra aqui.
- `importFiles`: arquivos que contêm o especificador `@ravileal/ui` em qualquer lugar
  (`grep -rl`). Os quatro que não têm declaração `from` são `apps/web/src/main.tsx:3`,
  `apps/web/src/pages/components/clampedBox.ts:16`, `apps/web/src/pages/components/icons.tsx:4`
  e `apps/web/src/theme.css:7`.
- `primitives`: nomes distintos ligados em imports **de runtime** de `@ravileal/ui` em
  `apps/web/src` (tipo `DataTableColumn` e `ItemGridLayout` ficam de fora por serem `import type`).

### Primitivas medidas (33)

`Alert`, `Badge`, `Button`, `Card`, `CardBody`, `CopyValue`, `DataTable`, `EmptyState`,
`FormField`, `IconButton`, `Item`, `ItemGrid`, `ListCard`, `ListRow`, `Modal`, `NumberField`,
`NumberStepper`, `PageHeader`, `ProgressBar`, `Radio`, `Section`, `Select`, `Skeleton`,
`Spinner`, `Switch`, `Tabs`, `TagInput`, `TextInput`, `Textarea`, `ToastProvider`, `Tooltip`,
`ViewSwitcher`, `useToast`.

Variações da mesma medição, para auditoria do pin: **35** se entrarem os dois nomes type-only;
**32** se `useToast` (hook) for excluído; **28** se agrupadas por arquivo do kit
(`Card`/`CardBody`/`Section` → `Card`, `Button`/`IconButton` → `Button`, `ListCard`/`ListRow` →
`ListScreen`, `ToastProvider`/`useToast` → `Toast`); **27** se contadas só as que aparecem em
pelo menos dois arquivos de produção.

## Divergência de pin — NEEDS_CONTEXT

`primitives` é o único pin que não reproduz: o spec afirma 26, mas a medição direta do código
dá 33 nomes distintos importados em runtime (35 com os tipos). Nenhuma das variações acima
produz 26. O script mantém o pin 26 intacto e falha alto em vez de trocar o número:

```
$ node scripts/design-system/inventory.mjs --check
primitives: measured=33 pin=26
EXIT=1
```

Os outros dez pins reproduzem exatamente. A ratificação do número de primitivas (26 → 33, ou
a definição que produz 26) precisa de decisão do controller antes que `--check` possa ficar
verde e esta task seja marcada `done`.
