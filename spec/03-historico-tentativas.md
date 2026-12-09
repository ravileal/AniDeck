# Spec 03 — analisar histórico e a tentativa anterior

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite, não rode gate, não faça merge.

## Contrato

Descobrir o que já foi tentado para mostrar progresso de download no botão do item de EP e por que a tentativa anterior "achou que conseguiu" sem ter conseguido. O operador afirma que outro agente já mexeu nisso e acreditou ter resolvido.

## Owner paths (somente leitura)

- Histórico git de `develop`, `main` e das branches locais relacionadas.
- `docs/**`, `TODO.md`, `README.md`, `tests/**`, `apps/web/**`, `apps/api/**` quando necessário para entender um diff.

## Ban-list

- Nenhuma edição de arquivo.
- Nenhum checkout, merge, rebase, push, commit.
- Nenhuma leitura de worktree alheia (`~/projects/.worktrees/anime-tracker-action-strategies`); só esta worktree e o repo principal em modo leitura.

## Critério de aceite

1. Lista de commits/branches que tocaram progresso de download, botão de download de EP, feedback de download ou borda/estado de download, com hash curto e o que cada um mudou.
2. Identificação da mudança que foi anunciada como sucesso e a evidência (ou falta dela) de que o progresso realmente aparecia.
3. Verificação de existência de teste de regressão que falharia no bug original; se não houver, dizer explicitamente.
4. Diferença entre o que foi medido na tentativa anterior e o que foi apenas inferido.
5. Uma explicação objetiva do motivo do falso positivo, se o histórico permitir; caso contrário, dizer "não determinável pelo histórico" e apontar o que falta.

## Formato de saída

Resumo curto em português: linha do tempo, tentativa apontada como falsa, prova que falta, e o que isso muda na investigação atual.
