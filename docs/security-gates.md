# Gates de segurança

O gate de qualidade (`pnpm gate`, `scripts/gate.sh`) mede forma: lint, tipos, complexidade,
duplicação, ciclos, testes. Ele não olha para duas coisas que derrubam um projeto sem quebrar
nenhum teste: **credencial commitada** e **dependência com vulnerabilidade conhecida**. Este
documento descreve os dois checks que cobrem isso, o contrato de código de saída de cada um e,
principalmente, o que eles **não** conseguem ver.

## O que roda

| check | comando | o que cobre |
|---|---|---|
| segredos | `bash scripts/check-secrets.sh` | histórico completo do git, via imagem oficial do gitleaks em docker |
| dependências | `node scripts/check-audit.mjs` | lockfile auditado contra o advisory DB do npm/GitHub, via `pnpm audit --json` |

Nenhum dos dois entra no `scripts/gate.sh`: os dois precisam de rede (puxar a imagem, consultar o
registry), e o gate roda offline numa máquina limpa. Eles rodam no CI, no job `sec`, e podem ser
chamados à mão a qualquer momento.

## Segredos: `scripts/check-secrets.sh`

Roda o gitleaks **sobre o histórico**, não sobre a árvore de trabalho:

```
gitleaks detect --source=<repo> --log-opts=--all
```

A diferença importa. Um token apagado no commit seguinte continua no banco de objetos e continua
válido até ser rotacionado; um token que só existiu num branch lateral também conta, porque
`--all` percorre todas as refs. Escanear só a árvore daria verde para os dois casos.

A ferramenta vem da imagem oficial (`ghcr.io/gitleaks/gitleaks:v8.30.1`, fixada por tag), então
a máquina não ganha binário novo nem dependência nova. A única exigência de host é `docker` e
`python3` — este último já era pré-requisito de `scripts/check-player-contract.sh`.

### Contrato de código de saída

| código | significado | o que imprime |
|---|---|---|
| `0` | o histórico foi escaneado e não há achado | `SECRETS: CLEAN <n> commits …` |
| `1` | o histórico foi escaneado e há achado | cada achado (regra, arquivo:linha, commit, autor), depois `SECRETS: FOUND <n>` |
| `2` | **o scan não rodou** | `SECRETS: ERROR …` em stderr |

O `2` é o código que dá sentido ao resto: docker ausente, daemon parado, imagem que não baixa,
gitleaks que morre no meio, relatório ilegível — tudo isso é `2`, nunca `0`. Uma máquina sem
docker não "passa": ela falha dizendo por quê. O mesmo vale para o caso silencioso que aparece em
worktree: se o scan percorrer **0 commits**, o script sai `2` em vez de anunciar limpo.

### Worktree

Num worktree ligado (`git worktree add`), `<worktree>/.git` é um **arquivo** apontando para
`…/.git/worktrees/<nome>`. Montar só o worktree dentro do container deixa esse ponteiro pendurado
e o gitleaks responde "0 commits scanned, no leaks found" — um verde para um scan que não
aconteceu. O script monta o worktree **e** o git dir comum nos caminhos absolutos reais, então o
git resolve dentro do container exatamente como fora, e o guarda de 0 commits fecha o buraco.

### Clone raso

Um clone raso (o default do `actions/checkout`) tem só a profundidade baixada. O script avisa
(`SECRETS: WARNING shallow clone — only N commits`) e informa o número de commits no veredito,
para "limpo em 1 commit" nunca ser lido como "limpo no histórico". O job de CI usa
`fetch-depth: 0` por isso.

### Allowlist

O arquivo é `.gitleaks.toml`. Ele **estende** o ruleset default (`useDefault = true`) e tem uma
única entrada, com a razão escrita ali dentro:

| achado | por que está permitido |
|---|---|
| `generic-api-key` em `docs/tasks/t13.3-sandbox-jellyfin-translator.md` | a linha é prosa citando um default do `.env.example`: `JELLYFIN_BIND=127.0.0.1`. É endereço de loopback (host:porta), não material de chave, e o mesmo valor é público no `.env.example`. A regra dispara porque `NOME=valor` parece atribuição de credencial. |

A entrada casa pelo **texto exato do segredo** (`^JELLYFIN_BIND=127\.0\.0\.1$`), não por arquivo
nem por regra: qualquer outro achado no mesmo arquivo continua sendo reportado, e um token real
nunca tem essa forma. A allowlist não é lugar de fazer credencial desaparecer — se um achado
futuro for um fixture, a entrada precisa dizer por que aquele valor não abre nada.

## Dependências: `scripts/check-audit.mjs`

Roda `pnpm audit --json`, achata os advisories e aplica uma política mais estreita que
`pnpm audit --audit-level=high`:

| classe | condição | veredito |
|---|---|---|
| **blocking** | `critical` ou `high` **e** existe versão corrigida publicada | falha (exit `1`) |
| **warn** | `critical` ou `high` **e** não existe versão corrigida | avisa (exit `2`), não bloqueia |
| ignorado | `moderate`, `low`, `info` | listado, nunca decide |

O motivo do recorte: um gate que falha numa advisory **que ninguém pode corrigir** ensina o time a
desligar o gate. Advisory sem correção é risco a registrar e acompanhar, não a bloquear merge.

O relatório JSON do pnpm não traz `fixAvailable` (é o formato npm-v6: `advisories` por id com
`patched_versions`, e `actions` vazio mesmo quando todo mundo tem correção), então o campo é
**derivado** de `patched_versions`: um piso de versão concreto significa que existe release
corrigida. O relatório diz ainda se a correção cabe no major instalado (`in-range`, um
`pnpm update` resolve) ou exige subir de major (`major-bump`, upgrade intencional). As duas contam
como correção — igual ao `fixAvailable: { isSemVerMajor: true }` do npm.

Saída por severidade, com pacote instalado, caminho na árvore de dependências e id do advisory:

```
critical (1)
  cross-spawn 7.0.6  fix >=7.1.0 (in-range)  adv 1250823
      .>eslint>cross-spawn
```

### Contrato de código de saída

| código | significado | veredito impresso |
|---|---|---|
| `0` | nenhum advisory blocking | `AUDIT: CLEAN …` |
| `1` | ao menos um blocking (ou qualquer `critical`/`high` com `--strict`) | `AUDIT: FAIL …` |
| `2` | só advisory sem correção | `AUDIT: WARN …` |
| `3` | a auditoria **não rodou** (pnpm ausente, registry fora, saída que não é JSON) | `AUDIT: ERROR …` |

Modos:

- `--json` — relatório de máquina no stdout (veredito, política, contagens por severidade e um
  objeto por advisory). Os códigos de saída não mudam.
- `--strict` — `critical`/`high` bloqueiam mesmo sem correção publicada; é o modo para quem
  prefere failed-fast a registrar risco.

O `3` existe pelo mesmo motivo do `2` do check de segredos: registry fora do ar não é
"nenhuma vulnerabilidade".

## Como o lockfile fecha os advisories

A correção é sempre a mesma: subir a dependência **direta** que alcança o pacote vulnerável. Só
quando o pai fixa a versão exata (é o caso do `nx`, que declara `axios`, `brace-expansion`,
`follow-redirects` e `smol-toml` como versões cravadas, não como ranges) é que o `pnpm.overrides` do
`package.json` entra — e cada entrada tem a razão escrita ao lado, no campo `pnpm.overridesReason`,
porque `package.json` não aceita comentários.

| pacote | de → para | caminho | por que override |
|---|---|---|---|
| `cross-spawn` | 7.0.6 → 7.1.2 | `eslint` | o range do eslint já aceita o patch; o lockfile é que estava preso |
| `axios` | 1.18.1 → 1.22.0 | `nx` | o `nx` crava a versão exata |
| `brace-expansion` | 5.0.8 → 5.1.2 | `nx` | o `nx` crava a versão exata |
| `follow-redirects` | 1.16.0 → 1.16.3 | `nx` | o `nx` crava a versão exata |
| `smol-toml` | 1.6.1 → 1.9.1 | `nx` | o `nx` crava a versão exata |
| `multer` | 2.4.0 → 2.5.0 | `@nestjs/platform-express` | o range do Nest aceita o patch; nenhuma subida de major é necessária |
| `ws` | 8.22.0 → 8.23.1 | `jsdom` | o range do jsdom aceita o patch |
| `react-router` | 6.30.6 → 7.18.7 | `react-router-dom` | a linha 6 nunca recebeu correção (ReDoS em `matchPath`); a subida é de major e foi feita no `apps/web` |

Os overrides são **escopados por range** (`axios@>=1.0.0 <1.20.0`, `ws@>=8.0.0 <8.23.0`): só a
faixa vulnerável é reescrita, então um consumidor que legitimamente pede outro major continua com o
dele. Depois de mexer em qualquer um deles, `node scripts/check-audit.mjs` é a prova; sobraram duas
advisories `moderate` de `minimatch` (major-bump sem correção na linha 10), que a política do gate
lista e não bloqueia.

## No CI

O job `sec` em `.github/workflows/ci.yml` roda os dois, sem tocar nos jobs existentes:

- **segredos**: passo bloqueante. Achado derruba o job, porque credencial commitada é
  incidente, não dívida.
- **dependências**: o passo traduz o exit `2` (classe warn) em sucesso com um `::warning::`,
  e deixa `1` e `3` derrubarem o job. É a política "não-bloqueante só para o que não tem
  correção".
- `fetch-depth: 0` no checkout, sem o qual o gitleaks veria um único commit.

## O que nenhum dos dois vê

Vale ler antes de tratar um verde como prova.

**gitleaks só conhece padrões.** Cada regra é uma expressão regular (mais entropia, em algumas).
Token com formato próprio — um `Bearer` opaco de 40 caracteres hex, uma chave de serviço interno,
uma senha em texto num YAML — pode passar limpo. Regra de entropia também erra para os dois lados:
a `generic-api-key` gera falso positivo em prosa e em hash, e não pega segredo de baixa entropia.

Além disso, o scan diz **onde** há um segredo, nunca **se ele ainda vale**. Um token achado no
histórico pode estar morto (rotacionado) ou vivo. A resposta para um achado é rotacionar e
reescrever o histórico — o script não faz nenhuma das duas coisas.

**O audit só conhece o advisory DB.** Ele compara o lockfile com advisories publicados. Não vê:

- vulnerabilidade ainda sem advisory (0-day) ou publicada depois da última consulta;
- **pacote comprometido que ainda não tem advisory** — conta npm invadida, typosquatting,
  postinstall malicioso. O pacote está na versão "certa" e o audit dá verde;
- o que a dependência faz em runtime: o advisory descreve o código publicado, não o uso que este
  repo faz dele (uma advisory de path traversal num pacote que aqui só parseia string, por
  exemplo, entra como blocking igual).

**Scan de lockfile não é scan de código.** Nenhum dos dois olha para o código do repo além de
procurar padrões de segredo: não há SAST, não há checagem de configuração insegura (CORS, auth,
cookie), não há scan da imagem base do container, não há verificação de permissão de workflow.
São camadas diferentes, e esta lane cobre exatamente duas.

Um resumo honesto: estes checks pegam o erro barato e repetível — token colado no commit,
dependência conhecidamente vulnerável com correção disponível. Tudo o que exige julgamento
continua sendo revisão humana.
