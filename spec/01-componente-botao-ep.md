# Spec 01 — descobrir o componente do botão de download do item de EP

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não edite arquivos, não commite, não rode gate.

## Contrato

Encontrar exatamente onde o botão de download de um item de episódio é renderizado no front e por que o progresso de download não aparece nele. O sintoma relatado: o botão existe, mas não mostra progresso durante o download.

## Owner paths (somente leitura)

- `apps/web/**`
- `tests/visual/**`
- `docs/quality-gates.md`, `docs/contracts.md`, `README.md`, `docs/architecture.md`

## Ban-list

- Nenhuma edição de arquivo.
- Nenhuma mudança de branch/worktree.
- Nenhuma suposição de causa sem `arquivo:linha` que a sustente.

## Critério de aceite

1. Caminho exato (`arquivo:linha`) do componente que renderiza o botão de download no item de EP, e o componente pai que o alimenta.
2. Lista das props/dados que o botão recebe, com o nome da prop de progresso e de onde ela vem.
3. Enumeração dos estados do botão (sem download, enfileirado, baixando, pausado, concluído, erro), com o que DEVE existir e o que NÃO deve existir em cada um, nos pontos ANTES / DURANTE / DEPOIS.
4. Testes existentes que cobrem o botão, com `arquivo:linha`; dizer explicitamente qual estado não está coberto.
5. Uma hipótese única e específica para o desaparecimento do progresso, apoiada em evidência de código — não uma lista de palpites.
6. Se o bug puder ser visual, dizer qual rota/viewport do `tests/visual` cobre a tela e se o baseline capturing esse estado existe.

## Formato de saída

Resumo curto em português, com cada afirmação amarrada a `arquivo:linha`. Terminar com a hipótese única e o que ainda não foi explicado.
