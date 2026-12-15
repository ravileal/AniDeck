# Spec 04 — reproduzir o bug com teste que falha (RED)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. RED do TDD. NÃO implemente a correção. NÃO commite.

## Contrato

Escrever UM teste de regressão mínimo que reproduza o sintoma relatado — o botão de download/cancelar do item de EP na tela TV não mostrar progresso — alimentando o caminho real com uma amostra gravada de `download.progress`, e provar que ele falha ANTES de qualquer mudança em código de produção.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/**/*.test.*` e/ou `apps/web/src/api/transfer*.test.ts` — escolher o arquivo existente mais próximo do elo suspeito.
- Somente arquivos de teste. Se precisar de helper de teste, coloque em `apps/web/src/**/test*` ou arquivo `*.test.ts`, nunca em código de produção.

## Ban-list

- Nenhuma edição em código de produção (`apps/web/src/**` fora de arquivos de teste, `apps/api/**`, `packages/**`).
- Nenhuma correção, nenhuma "melhoria enquanto estou aqui".
- Nenhum commit, checkout, merge ou push.
- Não usar `percent: 42` injetado à mão como no teste antigo; a amostra deve vir de `apps/api/test/contract/fixtures/payloads/download.progress.json` (ou de fixture gravada equivalente em `fixtures/`), passando pelo DTO/join/veredito reais até o DOM.
- Não escrever teste que apenas leia texto de CSS (`cssRule`) — isso não prova progresso visível.

## Critério de aceite

1. Teste com nome que descreve o comportamento: progresso visível no botão do item de EP durante transferência ativa.
2. Entrada baseada em amostra real de `download.progress`, não valor inventado; declarar no teste ou comentário qual campo veio da fixture.
3. Asserção no DOM do botão real da TV: atributo `data-download-progress` com o percentual esperado, e variável/estilo de arco quando aplicável.
4. Cobertura ANTES / DURANTE / DEPOIS com asserção positiva e negativa em cada ponto: ANTES sem atributo e sem arco; DURANTE com atributo e arco; DEPOIS sem atributo e sem arco (ou com o estado final correto).
5. Comando exato de execução e saída mostrando `FAIL` com a mensagem esperada (atributo ausente/zerado), não erro de sintaxe, import ou tipagem.
6. Identificação de qual elo descartou o valor, com `arquivo:linha`, e se o descarte veio de `row.ts:227`, `state.ts:274` ou de ambos — prova por execução, não por leitura.
7. Nenhum arquivo de produção modificado: `git status --short` limpo exceto arquivo(s) de teste.

## Formato de saída

Curto: arquivo do teste, comando rodado, trecho da falha, elo culpado com `arquivo:linha`, e `git status --short`. Não propor correção.
