# Spec 32 — evidência visual determinística do 2º clique

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree, mas **somente harness de teste** (fora de `apps/**`). Sem push, merge, deploy.

## Contrato

O reviewer aprovou itens 1–5 e 7, mas o item 6 falhou: no print do 2º clique o badge não mostrava "Cancelando" porque o stub de API respondeu rápido e o estado `pending cancel` desapareceu antes da captura. Produzir prints determinísticos dos dois instantes, sem alterar código de produção nem os testes já verdes.

## Owner paths (escrita permitida)

- `tests/visual/**` ou `scripts/**` (harness de captura), arquivo novo ou existente de E2E de UI.
- Prints em `/tmp/opencode/ui-final-04-primeiro-clique.png` e `/tmp/opencode/ui-final-05-segundo-clique.png` (sobrescrever o 05).

## Ban-list

- Nenhuma edição em `apps/**`, `packages/**`, CSS, backend, hub, infra.
- Não enfraquecer testes nem mudar comportamento do produto para segurar o badge.
- Não usar download ao vivo; usar stub de API controlado.

## Critério de aceite

1. Harness com stub que **atrasa a resposta do cancelamento** (ou mantém a requisição aberta) por tempo suficiente para o badge "Cancelando" permanecer visível, e que não altera a decisão da tag no 1º clique.
2. ANTES (1º clique, pergunta aberta): print com badge de download (por exemplo "baixando 99%") e asserção negativa de que não contém "Cancelando".
3. DEPOIS (2º clique confirmado, resposta ainda pendente): print com badge "Cancelando" e `aria-label` coerente; asserção positiva.
4. A mesma execução imprime os trechos de DOM lidos (texto do badge e aria-label) para conferir os dois estados sem depender só da imagem.
5. Caminhos dos dois prints e trechos da saída no relatório; suíte web e gate continuam verdes (números reais).
6. `git status --short` com só o harness novo/modificado e os arquivos já alterados pelas specs 27/28/30.

## Formato de saída

Curto: comando, DOM lido nos dois instantes, caminhos dos prints, suíte/gate e git status.
