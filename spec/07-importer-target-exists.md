# Spec 07 — Importador: só o episódio pedido, e sem arquivo órfão em conflito

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

Bug reproduzido no EP 10 de Super no Ura, com evidência medida no stack:
- `item.episodes = [10]` no evento, mas a pasta do pack contém `S01E10v2.mkv` (203.291.003 B) e `S01E11v2.mkv` (18.646 B).
- Alvo em `/animes`: E10 com 203.291.003 B (hash idêntico ao source) e E11 com 196.276.631 B.
- Ordem real: DELETE E10 → watch enfileira o mesmo torrent (`dir=/animes/...`, mas o cliente já o tinha em `/downloads`) → `torrent-done` → import grava E10 → encontra divergência em E11 → `failed/target_exists`, com E10 no disco sem linha `episode_files` e `has_file=0`.

Corrigir duas causas acopladas no importador:

1. **O plano deve respeitar `item.episodes`.** Hoje `importer.service.ts:87,90-99` e `importer.files.ts:35-39` listam a pasta inteira, e `map.plan.ts:92-96,121-161,179-203` só usa `parsedEpisodes` como fallback para arquivo sem número (`:49-68`), nunca como filtro. Quando o evento declara `episodes=[10]`, nenhum outro episódio do pack pode entrar no plano — nem ser validado, nem copiado, nem aparecer em `conflicts`.
2. **Nenhum arquivo pode ser gravado antes de todos os conflitos serem resolvidos.** `copy.ts:40-42` escreve arquivo por arquivo; `copy.place.ts:44-54,83-90,107-109` e `copy.fs.ts:81-90` fazem `copyAtomic`→`rename`; `importer.service.ts:102-104` lança o conflito só depois de `place()` terminar; `persist` vem em `:114`. Se houver qualquer conflito, nada deve ser escrito (ou tudo escrito deve ser desfeito), e o episódio não pode ficar no disco sem registro.

3. Manter a idempotência honesta: source e target com o mesmo SHA-256 continuam `skipped`, não conflito (`copy.place.ts:44-54`). `target_exists` continua retryable (`importer.errors.ts:32-35`) e continua com a mesma mensagem — o que muda é ele não acontecer por um episódio que não foi pedido.
4. Não mexer no blocklist nem no contrato do `POST /watch` ou do DELETE.

## Owner paths (somente estes)

- `apps/api/src/importer/map.plan.ts`
- `apps/api/src/importer/importer.service.ts`
- `apps/api/src/importer/importer.files.ts`
- `apps/api/src/importer/copy.ts`
- `apps/api/src/importer/copy.place.ts`
- `apps/api/src/importer/copy.fs.ts`
- `apps/api/src/importer/map.samples.spec.ts`
- `apps/api/test/importer/events.spec.ts`
- `apps/api/test/importer/copy.spec.ts`
- `apps/api/src/importer/importer.blocklist.spec.ts` (se necessário)

## Ban-list

- `apps/web/**`
- `packages/**`
- `docs/**`
- `apps/api/src/series/**`
- `apps/api/src/queue/**`
- `apps/api/src/watch/**`
- `/home/ravi/projects/media-stack/**` (a causa do re-grab em `/downloads` fica registrada, não corrigida aqui)

## Critério de aceite

- Teste de regressão falhando antes e passando depois com `episodes:[10]`, pasta E09/E10/E11 e alvo E11 divergente: só E10 entra no plano, `conflicts` vazio, E10 idêntico é `skipped`, nenhum `target_exists`.
- Teste de conflito real: plano com dois arquivos, primeiro gravável e segundo divergente; após a falha, asserção positiva (`conflicts` com `target_exists`) e negativa (`existsSync(targetPrimeiro) === false`, nenhuma linha `episode_files` nova).
- Asserção dupla e fases ANTES/DURANTE/DEPOIS no observável da API (plano, escrita, persistência).
- `node scripts/gate.sh` → `GATE: PASS` com número real e sem cache (`NX_SKIP_NX_CACHE=true`).
- UM commit em `fix/importer-target-exists`, mensagem convencional, `git add` com caminhos explícitos, `git status` limpo.
