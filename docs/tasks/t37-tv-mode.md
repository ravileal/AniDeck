# T37 — Modo TV do front do anime-tracker + pacote webOS

Status: F1+F2+F3 implementadas em `apps/web/src/tv/` (detecção `?tv=1`/UA, rota `/tv`, estante,
`useTvFocus`, `tv.css`, `/tv/series/:id` com `TvSeriesPage`, `tvFocusMemory`); F4–F5 pendentes. Nada
commitado.

## 🎯 Objetivo

Ter o **mesmo front do anime-tracker** utilizável num controle remoto (10-foot UI) e empacotável como
app da LG (webOS), **sem** um segundo front: uma camada `tv` do app React que existe, mais um shell fino
`.ipk` que só resolve a URL do tracker — exatamente o arranjo que o liveplay já provou na TV.

## O que o liveplay já resolveu (para copiar, não reinventar)

Caminhos reais em `~/projects/torrent-play-poc`:

| peça | arquivo | o que faz |
|---|---|---|
| app shell | `webos/index.html` + `webos/config.js` | resolve `window.LIVEPLAY_SERVER` (ou `?server=`), testa com `fetch(..., {mode:'no-cors'})` e faz `location.replace`; falha vira tela com o endereço, não preto |
| diagnóstico | beacon `/__tvdiag?…` | o app na TV não lê resposta cross-origin; o log do servidor é o único canal de volta |
| detecção | `app.js` `isTvBox()` | `?tv=1` **ou** UA `/Web0S|webOS|NetCast/` |
| controlo remoto | `web/tv.js` + `web/tv.css` | cursor de cartão movido por setas, colunas lidas do `grid-template-columns` real, forms escondidos |
| empacotamento | `webos/install.sh`, `appinfo.json` | `ares-*` com Node 20 pinado, device via `ares-setup-device`, `package`/`deploy` |
| player na TV | `web/player.css`, `web/seek-extras.*` | `<video>` sem `controls`, chrome em camada, `/markers` para o tempo real, `keyCode 461` = voltar |

Trava do ares que **vai** aparecer de novo (já documentada na skill `webos-tv-app-deploy`):
`ares-cli 2.4` quebra com Node ≥ 22 (`isDate is not a function`), `ares-install` apaga
`/media/developer/temp` e falha por permissão, passphrase vai em `ares-setup-device -a`, `/tmp` da TV
não é gravável, sem `scp`, ssh só `ssh-rsa`.

Engine medida na TV (webOS 2026, Chromium 132): `MediaSource` sim, **mp4/H.264 High sim, mp2t NÃO**,
HEVC sim, `canPlayType('…mpegurl')` = `maybe`. Consequência para o tracker: streaming é HLS **fMP4**
(é o que o player entrega), biblioteca do hls.js servida pelo próprio host, nunca CDN.

## Decisões de arquitetura

1. **Uma base, dois layouts.** Modo TV é classe `tv` no shell do `App.tsx` (detectada por `?tv=1`/UA),
   não uma build separada. Mesmos dados, mesmas rotas ignorando a navegação fina do desktop.
2. **Rota própria `/tv`** em vez de adaptar `LibraryPage`/`QueuePage` inteiras: a estante da TV é uma
   tela só (linhas horizontais de cartões), e manter o código do desktop intocado reduz o risco de
   regressão — o front atual continua o mesmo para mouse.
3. **O ▶ da TV navega para o player em página inteira** (`location.href = playerUrl`), não abre o
   `PlayerModal` com iframe: teclas do controle não atravessam o iframe de forma confiável, e o player
   já tem chrome de TV próprio (`video` sem `controls`, `461` fecha). O modal continua sendo o caminho
   do desktop.
4. **Motor de foco próprio**, como no `tv.js`: lista de cartões por linha, ←/→ andam na linha, ↑/↓
   trocam de linha lendo as colunas do layout real, OK abre, `keyCode 461`/`Escape` volta um nível.
   Nada de depender de o Chromium mover foco com seta (ele não move).
5. **Sem teclado na TV.** Nada de input de busca: as telas de TV são “Continuar”, “Na fila”,
   “Biblioteca (A–Z)” e “Séries”. Filtro por letra (lista A–Z) resolve o que hoje é digitação.
6. **Pacote separado do player.** App `com.ravileal.animetracker` com o shell fino apontando para
   `http://192.168.1.12:8481`; reusa `install.sh` (copiado para o repo do tracker em `webos/`).
   Mudança de front não reempacota: só `ares-launch -c` + `ares-launch`.

## Fases

**F1 — Detecção e estante (base).**
`?tv=1`/UA → classe `tv`; rota `/tv` com estante: linhas “Continuar assistindo”, “Na fila”, “Biblioteca”.
Cartões 320×180, gutter 24 px, margem segura 48 px, tipografia 24/28/40 px (medida a 1920×1080).
Aceite: abrir `:8481/?tv=1` mostra a estante sem forms; `scrollWidth === clientWidth`; 0 erros de JS.

**F2 — Foco e teclas.**
Ring de foco com borda 4 px e escala 1.04, `:focus-visible` respeitado; ←/→ na linha, ↑/↓ entre linhas,
OK abre série, 461/Escape volta; scroll horizontal por linha mantendo o cartão focado visível.
Aceite: caminhar o ring por uma volta completa conferindo `document.activeElement` (N+1 teclas, o wrap
é onde falta parada), e o mesmo em 390/1280/1920 de largura.

**F3 — Telas de TV.**
Série (lista de episódios com ▶ que navega ao player, selo PT-BR/ao vivo), Fila (andamento por cartão,
incluindo “aguardando dados” do player), Biblioteca A–Z. Sem modal, sem toast que dependa de hover.
Aceite: do cartão ao vídeo tocando com 4 teclas; voltar do player cai na série de origem.

Feito. `/tv/series/:id` (`TvSeriesPage`) lê `GET /api/v1/series/:id` uma vez e o playback só dos
episódios que podem tocar (`hasFile` ou linha na fila); o selo é o veredito do `/playback` em forma
curta (`PT-BR`, `ao vivo`, `sem legenda`) e o que não toca diz por quê (`file_missing`, `sem
arquivo`, `ainda não foi ao ar`). OK é página inteira (`location.href`), 461/Escape é
`tvNavigation.back()`. O foco volta pelo `tvFocusMemory` (sessionStorage por aba), porque a ida ao
player é uma navegação de documento: voltar do player cai na série com o episódio focado, e mais um
461 cai na estante com o cartão da série focado. “Na fila” passou a mostrar só o que o tracker ainda
está fazendo (`queued`, `published`, `downloading`, `importing`, `failed`): no sandbox a fila tinha
39 cartões, 21 `imported`, 8 `swapped` e 7 `cancelled` — o que já virou arquivo é a Biblioteca, logo
abaixo, e o cartão morto continua dizendo o motivo (`torrent_not_in_player`, `file_unknown`). O ring
abre na primeira coisa que o OK consegue abrir, nunca num cartão que engole a tecla.
Medido em Chromium 1920×1080 no build servido: `→/→/OK/OK` de `/tv` até o vídeo tocando (1920×1080,
`currentTime` 16,4 → 20,4 s), 461 de volta em `/tv/series/4` com foco em `S01E04`; `/tv/series/2`
responde 200. No repo do player, 461/Escape em página inteira aberta por link agora volta para a
origem (`history.back()` → `referrer` → `/tv`) em vez de fechar para a tela preta.

**F4 — Pacote webOS.**
`webos/` no repo do tracker (appinfo, config.js com a URL do tracker, icon, install.sh), toolchain Node 20
pinado, `./webos/install.sh device <ip> <pass> && ./webos/install.sh deploy`.
Aceite: `GET /` e `GET /assets/*` partindo do IP da TV nos logs do container do tracker; `?tv=1` na URL
do shell; matar e reabrir mantém a estante.

**F5 — Polimento.**
Chrome do player idles em 1,5 s, legendas `::cue` branco com sombra, sem seletor de modo, títulos
limpos (nome de release → nome de exibição), e o `PL` do iframe… (n/a — decisão 3).

## Riscos e mitigação

- **CORS/token ao abrir o player em página inteira**: o player já valida `ALLOWED_ORIGINS` e o token vai
  na query (injetado pela api). Se o tracker for aberto por outro hostname, ajustar `PLAYER_ALLOWED_ORIGINS`.
- **Iframe no caminho do desktop** continua existindo: o `/tv` não o usa, então divergência de
  comportamento é por desenho.
- **TV IP muda a cada sessão de Dev Mode** (já visto `.16` e `.204`): re-registrar com `install.sh device`.
- **Sessão de Dev Mode expira**: para permanência, sideload do `.ipk` pelo Homebrew Channel.

## Não-objetivos

- Não é app nativo/Tizen; não vai para a LG Content Store.
- Não reescreve as telas de desktop; não mexe no `@ravileal/ui` além de variantes de tamanho.
- Não duplica o player dentro do tracker: a TV usa o player que já existe.

## Ordem sugerida

F1+F2 num commit (base + foco), F3 noutro (telas), F4 noutro (pacote). Cada fase com medição headless
(1920×1080 e 390 de largura) antes de dizer “pronto”, e a F4 só fecha com requisição da TV no log.

## F5 — pedidos de 13/nov (a implementar)

Contrato congelado em `/tmp/t37-f5-contract.md` (progresso por episódio, banner, miniaturas,
assistir-enquanto-baixa, retorno de progresso pelo player, legenda automática).

| pedido | onde cai |
|---|---|
| página da série com banner atrás, estilo Plex | S4 (TvSeriesPage) + `banner_image` na api (S1) |
| lista de EPS na vertical à direita, infos à esquerda | S4 |
| lista abre no último EP com progresso; se completo, no seguinte; sem nada, no primeiro | S1 (dado) + S4 (ordem e foco) |
| 15% restante = assistido, recalculado a cada entrada no EP | S1 (`WATCHED_REMAINING_RATIO`) + report do player (S2) |
| home com a biblioteca um abaixo do outro | S3 |
| primeira seção = “Lançando recentemente” | S3 |
| busca para adicionar à biblioteca | S3 |
| remover a barra de título do tracker | S3 |
| remover “sua estante” e subtítulo | S3 |
| mudar situação da série na página do anime | S4 |
| thumb dos EPS em vez de caixa vazia | S2 (`/thumb/local`) + S1 (`thumbUrl`) + S4 |
| assistir enquanto baixa com loading até o player soltar | S1 (`…/watch`) + S4 |
| opção de legenda traduzida automaticamente | S2 (botão de legenda + `&translate=1`) + S4 (liga por padrão) |

Nada vai para a TV nesta rodada: o `.ipk` atual continua instalado e o front novo é servido pelo sandbox.
