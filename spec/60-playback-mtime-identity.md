# 60 — Identidade de playback: igualdade estrita de `mtimeMs` falha após round-trip do storage

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contexto e evidência (medido em produção, 22/12/2026)

Após o fix de DNS do stack (aliases `player`/`translator` na media_net), o probe de playback do
AniDeck passou a succeeding e a maioria dos episódios virou `ready`. Restaram dois episódios
(Tokyo Revengers S04E03 e S04E10) em `unverified` embora:

- a linha em `episode_files` esteja `playback_state='ready'` com `playback_path`/`playback_size`
  corretos;
- o arquivo exista no disco com o mesmo `size`;
- `GET /api/v1/episodes/:id/playback` responda `enabled:true` com HLS usável.

Causa medida: `playbackIdentityMatches` (`apps/api/src/player/player.failures.ts:126-128`)
compara `playback.mtimeMs === identity.mtimeMs` com igualdade estrita de float64. O valor
persistido passa por round-trip de serialização (libsql) que perde o último bit: varredura das 45
linhas de `episode_files` encontrou 4 com desvio de exatamente **±0.000244140625 ms = 1 ULP de
float64 na magnitude 2^40** (ex.: armazenado `1796403139285.38` vs disco `1796403139285.3801`).
Com o desvio, `verdictFromPlayback` retorna `null` (identidade não confere) e a lista da série
mostra `unverified` mesmo com a linha `ready` no banco.

Ou seja: dois fatos legítimos (veredito persistido; arquivo no disco) divergem só por
representação numérica — a comparação de identidade não é robusta ao round-trip do storage.

## Contrato

1. **Ponto de decisão único**: a regra de comparação de identidade continua concentrada em
   `playbackIdentityMatches` (`player.failures.ts`). Nenhum outro ponto reimplementa a comparação
   (auditar `mtimeMs ===` em `apps/api/src`; hoje há um único sítio não-teste).
2. **Robustez ao round-trip**: a comparação de `mtimeMs` deve tolerar o desvio de 1 ULP medido
   (≤ ~0.00025 ms). Caminho esperado: arredondar ambos os lados para milissegundos inteiros antes
   de comparar (`Math.round`), ou tolerância estritamente menor que meio milissegundo — o que o
   executor escolher, documentar no comentário da função. Arquivo substituído de verdade (mtime
   muda por muito mais que o desvio, ou `size`/`path` mudam) ainda deve invalidar o veredito.
3. **Novos vereditos gravam valor exato**: `fileIdentityOf` (`apps/api/src/player/player.probes.ts`)
   deve criar a identidade com `mtimeMs` inteiro (arredondado), de modo que o valor persistido
   round-tripe sem perda. Vereditos antigos com fração continuam válidos pela regra do item 2
   (não há migração; a próxima re-sonda regrava limpo).
4. **Semântica anti-regressão preservada** (spec 58): `ready` com mesma identidade não regride em
   probe transitório; recusa substitui `ready`; arquivo com identidade muda invalida o veredito
   antigo; `file_missing` limpa. Nada desses comportamentos pode regredir.
5. **Sem mudança de contrato externo**: DTOs (`EpisodeDTO.playback`), rotas, front e stack não são
   tocados. Só a camada de identidade/veredito da API.

## Teste de regressão (obrigatório, RED antes do fix)

Em `apps/api/src/player/player.failures.spec.ts` (ou spec análogo existente):

- **RED→GREEN 1**: veredito persistido `ready` com `mtimeMs` desviado de 1 ULP do identity do
  disco (`1796403139285.38` vs `1796403139285.3801`, e o par invertido) → `verdictFromPlayback`
  deve retornar `{ ok: true }`. Falha antes do fix (retorna `null`), passa depois.
- **Negativo 1**: substituição real — mesmo `path`, `size` igual, `mtimeMs` diferente por >> 1 ULP
  (ex.: +2 s) → identidade não confere, veredito inválido (`null`).
- **Negativo 2**: `size` ou `path` diferentes → inválido, mesmo com mtime idêntico.
- **Transição anti-regressão**: `settleFilePlayback` com previous `ready` (fração armazenada) +
  identity nova (inteiro) + probe transitório `player_unreachable` → mantém `ready` (não regride).
- **Estados preservados**: mapeamento `ready`/`player_unavailable` (reasons nomeados)/`unverified`
  de `verdictFromPlayback` continua idêntico (asserções positivas e negativas por estado).

Cobertura de estados: identidade exata / 1 ULP (ambas direções) / substituição real / size-path
divergente / previous ready + probe transitório. Antes/durante/depois onde houver transição
(`settleFilePlayback`).

## Owner paths

- `apps/api/src/player/player.failures.ts` (comparação)
- `apps/api/src/player/player.probes.ts` (`fileIdentityOf`)
- specs de teste correspondentes (`player.failures.spec.ts` e afins)
- `TODO.md` e este spec (medições reais)

## Ban-list

- Não tocar stack/compose/`.env`, front, DTOs ou rotas.
- Não mudar a semântica anti-regressão da spec 58 nem o vocabulário de vereditos.
- Não editar migrações antigas; não há migração neste fix.
- Não usar tolerância ≥ 0.5 ms (poderia mascarar substituição real no mesmo ms inteiro).

## Critérios de aceite

- [x] Teste RED medido (falha antes do fix, com saída colada no TODO/spec) e GREEN depois.
- [x] Comparação tolera 1 ULP medido; substituição real/size/path ainda invalida.
- [x] `fileIdentityOf` grava `mtimeMs` inteiro; vereditos antigos fracionários seguem válidos.
- [x] Suíte api do player verde; `node scripts/gate.sh` → `GATE: PASS`.
- [x] `TODO.md` atualizado com números reais; commit local explícito na branch (sem push/merge/deploy
      neste despacho).

## Resultado (medido, 22/12/2026)

- **RED** (antes do fix): `nx test api -- --run src/player/player.failures.spec.ts
  src/player/player.probes.spec.ts` → 2 arquivos, **5 failed | 16 passed (21)**. Falhas:
  `verdictFromPlayback` com 1 ULP abaixo/acima devolve `null` (2); `playbackIdentityMatches`
  direto com 1 ULP devolve `false`; `settleFilePlayback` rebaixa `ready` (fração) + identity
  integral + `player_unreachable` transiente para `player_unavailable` (o bug de prod exato:
  `Expected ready / Received player_unavailable`, `mtimeMs 1796403139285.38` vs `1796403139285`);
  `fileIdentityOf` grava `mtimeMs` fracionário (`Number.isInteger` false). Os 16 passes são as
  guardas (substituição real +2 s, size/path divergente, mapeamento de estados, anti-regressão com
  identidade realmente alterada) — verdes antes e depois, de propósito.
- **Fix**: `playbackIdentityMatches` compara `Math.round(mtimeMs)` dos dois lados (com guarda
  `!== null` — row nunca-verificada não casa; escolha documentada no comentário da função:
  arredondar para ms inteiros, o "caminho esperado" do spec; desvio medido 0.00024 ms ≪ janela,
  substituição real por segundos ainda diverge). `fileIdentityOf` grava `mtimeMs` inteiro.
  `fileMtime` (chaves de cache/verdict em memória) arredonda junto — mesma base temporal inteira;
  sem isso `verdictFor` compararia identity inteira vs stat fracionário e descartaria todo verdict
  lembrado (regressão da spec 58, item 4).
- **GREEN**: focado player 15 arquivos / 206 testes verdes; API completa 181 passed | 1 skipped
  arquivos (182), 2167 passed | 1 skipped testes (2168).
- **Quality**: 2 violações `lines` medidas (289 > 277 e 288 > 278, só os comentários do spec 60) →
  `--update --force` restrito aos arquivos tocados → `QUALITY: PASS`.
- **Gate**: `node scripts/gate.sh` → `GATE: PASS` (8/10: lint, format:check, vendor:check,
  typecheck, quality, conformance, contracts, test; player-contract skipped player down, visual
  skipped sem `VISUAL=1`). Step `test`: api 181 passed | 1 skipped arquivos (2167 passed | 1 skipped
  testes), web 103/1543, indexers 28+1skipped (797+1skipped), event-hub 6/39, domain 7/51.
  `pnpm -s format:check` ok; `git diff --check` exit 0.

## Verificação pós-deploy (gestor, após ok do operador)

- Re-sondar a série 1: `GET /api/v1/series/1` deve mostrar 12 `ready` + 1 `no_file` (E03/E10 sem
  re-import, apenas re-sonda).
- Linhas novas em `episode_files` com `playback_mtime` inteiro.