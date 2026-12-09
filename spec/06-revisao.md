# Spec 06 — revisão independente (read-only)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: reviewer separado do executor, somente leitura. Não edite arquivos, não commite, não rode gate de escrita.

## Contrato

Auditar a mudança de `fix/ep-download-progress` como evidência, não como alegação: todo "passou" do executor precisa ser medido por você. Veredito por item de aceite, citando `arquivo:linha`.

## Owner paths (somente leitura)

- Worktree `/home/ravi/projects/.worktrees/anime-tracker-ep-download-progress` inteira.
- `spec/01-componente-botao-ep.md` a `spec/05-correcao-causa-raiz.md`, `TODO.md`, `git diff`, `git status --short`.
- Saída de testes e navegador; screenshots em `/tmp/opencode/` (fora do repo).

## Ban-list

- Nenhuma edição em arquivo do repo.
- Nenhum commit, checkout, merge, rebase ou push.
- Nenhuma crença baseada apenas no resumo do executor, no texto da spec ou na mensagem de commit.
- Não reescrever a correção; aponte o problema com `arquivo:linha` e a correção sugerida.

## Critério de aceite

1. `git diff` revisado por inteiro: nenhuma deleção ou mudança fora de `state.ts` e `EpisodeCard.test.tsx` além de `TODO.md`/`spec/`; nenhuma alteração em CSS, `row.ts`, `slotSpec.ts` ou `transfer*.ts`.
2. A causa raiz foi tratada em `state.ts`: fase `queued`/`preparing` com veredito `moving`/`stalled` produz `downloading` com `percent` e `transfer` reais; sem amostra continua `preparing` sem progresso.
3. O teste de regressão não foi enfraquecido: amostra real de `download.progress`, ANTES/DURANTE/DEPOIS com asserção positiva e negativa; nenhum `skip`, `todo`, valor inventado ou teste que só lê CSS.
4. Você executou o teste específico e a suíte web por conta própria e reportou contagens reais e duração; qualquer falha, including a que você não causou, é nomeada.
5. Browser: abrir a tela afetada e tirar prints dos estados relevantes — sem amostra (spinner, sem `data-download-progress`) e com amostra real de progresso (arco/atributo preenchido). Usar o stub de API existente em `tests/visual/api-stub.ts` com um frame `progress` gravado, ou outro harness reproduzível; salvar em `/tmp/opencode/review-*.png` e citar os caminhos. Se o navegador não estiver disponível, dar FAIL explícito neste item com o motivo — não substituir por leitura de DOM/jsdom.
6. Consistência visual e de padrões: o anel de progresso usa as mesmas classes, cores, tipografia e padrão dos outros botões da tela; não há regressão de layout nos estados sem amostra.
7. Regra de dono único: a decisão de progresso permanece canônica (`api/transfer.ts` + `state.ts`), sem reimplementação em slot/CSS/página.

## Formato de saída

Tabela curta: item → PASS/FAIL → evidência (`arquivo:linha`, comando com número, caminho do print). Terminar com um veredito de uma linha: aprovado para commit ou lista bloqueante nomeada.
