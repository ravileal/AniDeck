# Tradução em background do episódio (faixa PT-BR no MKV)

Data: 2026-12-25
Status: aprovada (2026-12-25)
Repos afetados: `media-stack` (translator, `scripts/translate-episode.sh`, pipeline) e `AniDeck`
(contrato de playback e status).

## Problema

O translator em background já existe, mas falha em casos reais:

- escolhe a faixa errada quando o release traz várias legendas `eng` (romaji/letreiros no lugar do
  diálogo);
- o QA aborta o episódio inteiro por defeitos isolados de tradução;
- não verifica espaço antes do remux e pode deixar `.translate.tmp.mkv` órfão quando o container é
  morto;
- a fila é só em memória: restart perde o pedido e não há retry;
- arquivo sem legenda traduzível é tratado como `skipped`, que o AniDeck não reconhece como terminal
  e volta a pedir tradução/live a cada play;
- a imagem do translator em produção está antiga e não existe pipeline de deploy para ela.

## Objetivo

Traduzir o episódio inteiro em background e gravar a faixa PT-BR **dentro do MKV**, de forma
confiável:

1. escolher a faixa de diálogo certa (ou legenda externa inglesa quando fizer sentido);
2. nunca abortar o episódio por falha isolada de fala — manter a original naquela fala;
3. checar espaço antes, limpar temporários órfãos, usar rascunho em outro disco e adiar o job quando
   não couber;
4. persistir a fila, tentar de novo com backoff e distinguir terminal de retentável;
5. o AniDeck para de pedir tradução para arquivo sem legenda traduzível e usa a faixa embutida assim
   que ela entra; o live fica só como emergência enquanto o merge não termina;
6. entregar o translator atualizado pela pipeline do hub, sem build/compose manual.

## Não-objetivos

- Sidecar `.srt`/`.vtt`: a faixa continua sendo embutida no MKV.
- Traduzir idiomas que não sejam inglês: o pacote instalado é Argos `en→pb`. “Outro idioma” aqui é
  faixa com tag ausente/`und` cujo conteúdo é inglês, ou legenda externa inglesa.
- Trocar o motor Argos ou adicionar LLM/GPU.
- Mudar o `player-ui`/liveplay: o player continua escolhendo a faixa PT embutida quando ela existe e
  pedindo tradução ao vivo só quando não existe. A checagem local `409 no_text_track` continua sendo
  uma chamada rápida sem criar job; não é pedido de tradução permanente.
- Tocar nas worktrees `liveplay-item4`/`liveplay-item5` ou no stack Plex.

## Decisões de design

### 1. Escolha da legenda fonte

Novo helper puro em `translator/subtitle_source.py`, usado pelo `app.py` e pelo
`translate-episode.sh` (uma só regra, testável sem ffmpeg/Argos). A escolha deixa de ser regex
positiva + “primeira inglesa”:

1. `ffprobe -print_format json -show_streams` (nunca CSV: título com vírgula quebrava a linha).
2. Só trilhas de texto (`subrip`, `ass`, `ssa`, `mov_text`, `webvtt`, `text`). Imagem
   (`hdmv_pgs_subtitle`, `dvd_subtitle`, `dvb_subtitle`, `xsub`) não é traduzível.
3. Predicado de português igual ao do player/AniDeck (`por`, `pt`, `ptbr`, `pt-br`, `pob`, `pb`,
   `bra`, `portug*`, `brazil*`, `brasil*` em tag ou título). Se já existe faixa PT de texto →
   terminal `skipped` com `reason=has_pt`.
4. Candidatas embutidas: texto, não português, não `forced`. Pontuação por título/tag:
   - forte positivo (+10): `full`, `complete`, `dialogue`, `basic`;
   - positivo (+3): `subtitle`, `subtitles`, `english`, `eng`, `default`;
   - negativo forte (-10): `signs`, `songs`, `nep`, `neps`, `op`, `ed`, `opening`, `ending`,
     `karaoke`, `romaji`, `honorifics`, `typeset`, `styled`, `stylized`, `commentary`, `lyrics`;
   - `dubtitle` (-4), `sdh`/`hearing impaired` (-2);
   - idioma: `eng`/`en` (+10), `und`/ausente (0), outro (-5);
   - `default` disposition (+2). Empate: mais cues, depois menor índice.
   Exemplo real (DBZ S02E01): `Basic Subtitles` vence `Dubtitles`, `Stylized Subtitles` e
   `Songs/Signs/NEPs`.
5. Validação de conteúdo antes de aceitar a candidata (extrai os cues para o rascunho):
   - `prose`: cue com ≥ 3 palavras, ≥ 12 caracteres, ≥ 6 letras e ≤ 80% maiúsculas (mesma regra do
     QA para letreiro/typeset);
   - passa se tiver ≥ 5 cues de prosa, proporção de prosa ≥ 25% (ou ≥ 20 cues de prosa) e ≥ 20% dos
     cues de prosa com palavras comuns de inglês (`the`, `you`, `what`, `is`, `don't`, ...);
   - candidata reprovada → tenta a próxima pontuada (romaji/letreiros caem aqui).
6. Se nenhuma embutida passar, procura legenda externa na mesma pasta do vídeo, mesmo stem, extensões
   `.srt`, `.ass`, `.ssa`, `.vtt`, excluindo sufixo PT: `<stem>.en.*`, `<stem>.eng.*`,
   `<stem>.english.*`, `<stem>.*`. Passa pela mesma validação de conteúdo. O script ganha
   `--subtitle-file <path>` para usar essa fonte.
7. Nenhuma fonte válida → terminal `skipped` com `reason=no_translatable_subtitle` (detalhe após
   `:`: só imagem, só letreiro, idioma não suportado etc.). O AniDeck para de pedir.
8. `--track N` explícito continua mandando (override manual); `--style` continua igual.

O `translate-episode.sh` passa a receber `--track <índice>` ou `--subtitle-file <path>` do serviço;
quando rodado sozinho, usa o mesmo helper para escolher.

### 2. QA com fallback por fala

O QA deixa de ser “defeito total > limite → aborta”. Cada fala de diálogo é validada após a
tradução; se falhar, **a fala original em inglês é mantida** e o episódio continua:

- falha de fala: saída vazia; texto igual ao inglês (fora nome próprio curto); marcador de inglês
  cru; negação perdida; linha encolhida (< 45% do tamanho do inglês); marcador PT-PT que sobrou
  depois da normalização.
- `fallback_lines` é contado; o motivo do `ok` pode trazer `fallback_lines=N/M`.
- Aborto sistêmico (retentável, não terminal): se **0 falas** foram traduzidas com sucesso ou se
  `fallback_lines > 50%` das falas de diálogo e `fallback_lines >= 5`. Aí o resultado seria um
  arquivo quase todo em inglês; o script sai com código próprio (`qa_systemic`) sem alterar o MKV.
- `QA_FORCE=1` continua escapando do portão sistêmico; `QA_ABORT_PCT` (default 50) ajusta o
  limite sistêmico. Letreiro/typeset continua fora do QA.

### 3. Espaço, rascunho, limpeza e retry

- **Rascunho em outro disco:** `TRANSLATOR_SCRATCH_DIR` (default `/work`, volume
  `translator_work:/work` no compose). SRTs extraídos/traduzidos, QA e temporários de extração vivem
  ali, não no overlay do container nem na biblioteca. O MKV temporário do mux fica na pasta do
  vídeo (`$DIR/.translate.tmp.mkv`) para o `mv` ser atômico no mesmo filesystem.
- **Preflight antes de começar:** `required = tamanho_do_video * 1.05 + 100 MiB`. Se o livre em
  `$DIR` (statvfs) for menor, **não roda o script**: job fica `deferred` com `reason=no_space` e
  `next_attempt_at` agendado. Também confere espaço do rascunho (mínimo 256 MiB).
- **Defesa no script:** antes do mux, o script repete a checagem de espaço em `$DIR` e sai com
  código `5` (`no_space`) sem tocar no arquivo. O serviço mapeia rc=5 para `deferred no_space`.
- **Limpeza de órfãos:**
  - `trap` do script cobre `EXIT INT TERM HUP` e remove `$TMP` e `.translate.tmp.mkv`/`.src.srt`
    quando o mux não foi concluído;
  - no boot do serviço e antes de cada job, varre a biblioteca removendo `.translate.tmp.mkv` e
    `.translate.src.srt` com mais de 6 h (o worker é único; nunca apaga o temp de um job ativo);
  - subpastas do rascunho com mais de 24 h são removidas.
- **Substituição:** `mv` atômico só depois de verificar duração, contagem de faixas e que todas as
  faixas originais continuam no arquivo. Se o original sumiu/foi trocado (upgrade do Sonarr), o
  resultado é descartado e o status é `skipped` `original_replaced` (o novo import gera novo job).
- **Backoff:**
  - `no_space`: fica na fila indefinidamente; 15 min → 1 h → 6 h → a cada 12 h (sem contar como
    falha).
  - falha transitória (timeout, erro de mux, QA sistêmico, exceção): até 3 tentativas no total, com
    1 min e 10 min entre elas; depois publica `failure` e para.
  - pedido novo para job `deferred`/`failure` (ex.: play) reagenda para agora e sobe a prioridade.
- **Prioridade:** worker único; pedido repetido para job pendente sobe para o topo da fila.

### 4. Fila persistente e status

Fila deixa de ser `queue.Queue` em memória. SQLite em `/state/translator.db` (volume
`translator_state:/state`):

- chave `path`; fingerprint `(size, mtime_ns)`;
- campos: `status` (`queued|running|done|skipped|deferred|failed`), `reason`, `attempts`,
  `next_attempt_at`, `priority`, `created_at`, `updated_at`, `last_error`;
- no boot, `running` volta para `queued`; o job é reprocessado com segurança (se o arquivo já tem a
  faixa PT-BR `PT-BR`, considera `ok`; se tem outra faixa PT, `skipped has_pt`);
- duplicata com mesmo fingerprint em estado terminal (`done`/`skipped has_pt`/
  `skipped no_translatable_subtitle`) é ignorada; fingerprint diferente reseta o job;
- duplicata em `deferred`/`failed` reagenda para agora e sobe prioridade;
- progresso `translating` continua sendo publicado como hoje.

Status publicados em `subtitle.status`:

| status | significado | `reason` |
| --- | --- | --- |
| `ok` | faixa PT-BR embutida e verificada | vazio ou `fallback_lines=N/M` |
| `skipped` | terminal para este arquivo | `has_pt`, `no_translatable_subtitle`, `original_replaced` |
| `deferred` | vai tentar de novo | `no_space`, `retry_wait` |
| `failure` | tentativas esgotadas | `qa_systemic`, `timeout`, `mux_failed`, `unexpected` |
| `translating` | progresso (já existe) | vazio |

### 5. Integração AniDeck

- **Contrato:** `subtitle.status` passa a documentar `deferred` e os códigos de `reason` acima.
  `QueueTranslationStatus` ganha `deferred`; a UI mostra “Tradução adiada” e o hover já mostra o
  motivo. `ok`, `skipped` e `failure` continuam iguais.
- **Terminal:** helper no AniDeck reconhece `skipped` com `reason` `no_translatable_subtitle` ou
  `has_pt` (e os textos antigos `sem subtitle EN...` / `ja tem PT...` para não repetir pedido nas
  linhas já gravadas). `original_replaced` **não** é terminal.
- **Decisão de playback (`SubtitleDecision`):**
  - PT embutido → `ptbr/embedded` (como hoje);
  - terminal `no_translatable_subtitle` → `none`, nota `no_translatable_subtitle`, sem live e sem
    pedido permanente;
  - terminal `has_pt` (probe não viu a faixa) → `none`, nota `portuguese_track_present`, sem live e
    sem pedido permanente;
  - `ok` → `translated` (como hoje; o próximo play normalmente já cai em `ptbr/embedded`);
  - `deferred`/`failure`/`translating`/sem registro → live como emergência + pedido permanente, como
    hoje. O pedido permanente usa chave de idempotência com revisão do status
    (`playback:<download>:<episode>:<revisão>`): plays repetidos com o mesmo status continuam
    colapsando; depois de uma mudança de status, um novo play pode retentar o job.
- **Arquivo de biblioteca:** `LibraryPlayback` continua só expondo a faixa embutida; o player já
  seleciona PT embutido e só aciona o auto-live quando não há. Quando o merge termina, o próximo
  play vê a faixa `por`/`PT-BR` e não pede live. O 409 local `no_text_track` do player é imediato e
  não cria job; não há pedido permanente do AniDeck nesse caminho.

### 6. Deploy pela pipeline do hub

- Novo pipeline `translator-release` no `media-stack` (renderizado no `events.json` e aplicado pelo
  pipeline `media-stack`, que já sincroniza eventos e recarrega o hub):
  1. checkout do commit/ref;
  2. gates: testes Python/shell do translator (novo script de gates, sem depender de Node);
  3. build local com `pipeline-build` (`translator/Dockerfile`, contexto `.`), tag local única
     `translator:trace-<run>` (não reutiliza tag; rollback tem imagem anterior viva);
  4. smoke com perfil `translator` no `pipeline-smoke-image.sh`: sobe o container, confere
     `/health` e roda uma fixture MKV pequena de ponta a ponta (faixa PT embutida + evento `ok`);
  5. deploy com `deploy.sh` apontando `DEPLOY_SERVICE=translator`,
     `DEPLOY_ARTIFACT_ENV=TRANSLATOR_IMAGE`, artefato local permitido, healthcheck
     `http://translator:8080/health` com `status=ok`; rollback automático em falha.
- `deploy.sh` ganha suporte a artefato local não publicado: quando `local_image_id` está presente,
  não faz `compose pull` (a imagem só existe no daemon local) e confirma a identidade pelo image id.
- O compose de produção precisa convergir para o do repo: `pipeline-sync-stack.sh` passa a
  sincronizar `docker-compose.translator.yml` (com `image: ${TRANSLATOR_IMAGE:-translator:local}`,
  `pull_policy: missing`, aliases e volumes de estado/rascunho). Hoje a produção está com tag fixa
  antiga e IP fixo divergentes do repo; a sincronização remove essa divergência sem edição manual.
- Nada de `docker build`/`docker compose up` manual em produção. O operador dispara a pipeline; a
  verificação pós-deploy confere health, imagem em execução e um episódio real (faixa escolhida,
  status `ok`, próximo playback em `ptbr/embedded`, sem `.translate.tmp.mkv` sobrando).

## Erros e casos limite

| Caso | Resultado |
| --- | --- |
| Só faixa PT | `skipped has_pt`; não pede de novo |
| Só imagem/letreiro/romaji ou idioma não suportado | `skipped no_translatable_subtitle`; não pede de novo |
| Sem espaço na biblioteca | `deferred no_space`; retry com backoff; MKV intacto |
| Container morto no meio do mux | original intacto; órfão limpo; job volta para fila |
| Original trocado durante a tradução | `skipped original_replaced`; resultado descartado |
| Falha isolada em fala | mantém inglês naquela fala; `ok` com `fallback_lines` |
| Modelo quebrado (quase tudo fallback) | `qa_systemic`; retry; depois `failure`; MKV intacto |
| Timeout/erro de mux | retry com backoff; depois `failure` |
| Duplicata com mesmo arquivo | colapsa; terminal ignora, pendente sobe prioridade |

## Testes e verificação

- **media-stack:** testes Python para pontuação/seleção (fixture com as 4 faixas `eng` do caso DBZ),
  validação de conteúdo, legenda externa, `has_pt`/`no_translatable_subtitle`; QA por fala
  (fallback isolado, aborto sistêmico, `QA_FORCE`); preflight de espaço, rc=5, limpeza de órfãos,
  rascunho; fila SQLite (restart, running→queued, backoff, dedupe, prioridade, terminal); teste de
  integração do script com MKV gerado por ffmpeg (2 faixas: letreiro + diálogo) e smoke da imagem.
- **AniDeck:** testes de `SubtitleDecision` para terminais novos e legados, `deferred`, chave de
  idempotência com revisão, `ok`/embutido; contrato do schema e DTO; UI “Tradução adiada” e fixture.
- **Gate:** `node scripts/gate.sh` no AniDeck; suíte de testes do media-stack e smoke do build no
  pipeline; visual do AniDeck se a mudança de rótulo tocar rota coberta.
- **E2E:** importar fixture → translator embute PT-BR → `subtitle.status ok` → próximo playback
  responde `ptbr/embedded` sem pedir live; cenário sem espaço via teste unitário com `disk_usage`
  injetado.
- **Spec:** registrar o comportamento em `~/projects/specs/media-stack/translation.md` e atualizar
  `index.md`/`download.md` (hoje marcam tradução/player como pendente).

## Riscos e trade-offs

- Backoff de `no_space` é indefinido por desenho: não falha o episódio, mas ocupa uma linha no
  estado do translator até o espaço voltar; o motivo fica visível no status.
- O preflight exige espaço para uma cópia completa do MKV; arquivos muito grandes em disco quase
  cheio ficam adiados em vez de arriscar corrupção.
- O fallback por fala pode deixar falas em inglês; é preferível a abortar o episódio, e o motivo
  `fallback_lines` deixa o número visível.
- A sincronização do compose do translator remove o IP fixo atual da produção; o alias
  `translator` continua no repo e será verificado no deploy (player e gateway usam o alias).
- `deferred` é um status novo no contrato; consumidores antigos que só conhecem `ok|skipped|failure`
  continuam funcionando (o campo já aceitava string), e o AniDeck é atualizado junto.

## Arquivos afetados (alto nível)

- `media-stack`: `translator/app.py`, novo `translator/subtitle_source.py`,
  `scripts/translate-episode.sh`, `translator/Dockerfile`, `docker-compose.translator.yml`,
  testes do translator/executor, `executor/scripts/deploy.sh`, `executor/scripts/pipeline-sync-stack.sh`,
  `executor/scripts/pipeline-smoke-image.sh`, configuração do pipeline/eventos, README/runbook.
- `AniDeck`: `apps/api/src/player/player.subtitle-decision.ts`, `player.translation.ts`,
  `player.port.ts`, `player.subtitles.ts`, `queue/queue.contracts.ts`, DTO/UI de fila, schema
  `contracts/hub/topics/subtitle.status.v1.schema.json`, `docs/contracts.md`, testes.

## Critérios de aceite

1. Episódio com várias faixas `eng` escolhe a de diálogo (caso DBZ: `Basic Subtitles`), não
   romaji/letreiros.
2. Falha isolada de fala mantém a original e o episódio termina com `ok`; falha sistêmica não
   altera o MKV e tenta de novo.
3. Sem espaço: nada é escrito no MKV, o job fica `deferred` e tenta depois; órfãos são limpos.
4. Restart do translator não perde a fila; retries e prioridade funcionam.
5. Arquivo sem legenda traduzível vira terminal e o AniDeck não pede mais tradução/live para ele.
6. Quando a faixa entra, o próximo play usa `ptbr/embedded`; live só aparece enquanto o merge não
   termina.
7. Translator atualizado chega à produção pela pipeline do hub, com health e rollback.
