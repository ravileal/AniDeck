Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 72 — Tauri 2 Linux desktop shell for the remote AniDeck web app

## Objetivo

Entregar uma primeira versão funcional do client Linux desktop do AniDeck com **Tauri 2** como
shell fino: uma janela WebKitGTK que carrega a URL do servidor AniDeck (o bundle web já embute o
`@ravileal/liveplay-player`; o servidor HLS/liveplay continua remoto). Sem front próprio, sem API
offline, sem reescrever UI. Alvo único: Linux desktop (`.deb` e/ou AppImage). Android fora.

## Escopo

- Projeto Tauri 2 em `client/` (fora do workspace pnpm `apps/*`/`packages/*`), com `src-tauri/`
  (Cargo, `tauri.conf.json`, `build.rs`, `main.rs`, ícones) e `web/` mínimo de fallback.
- URL do servidor configurável em runtime, sem segredo/token:
  1. variável de ambiente `ANIDECK_URL`;
  2. arquivo `~/.config/anideck/desktop.json` (`{"url":"http://host:porta/"}`), respeitando
     `XDG_CONFIG_HOME`;
  3. default `http://192.168.1.12:8482/` (mesmo host do `webos/config.js`).
  Só `http`/`https`, sem credenciais embutidas (userinfo rejeitado); valor inválido cai no default
  com aviso no stderr. Rota default `/` (hoje é a shelf do modo TV, spec 55; `/tv` redireciona
  para `/`). A URL pode incluir path/query para apontar outra rota.
- CLI Tauri via `@tauri-apps/cli` (devDependency pinada em `client/package.json`), Rust via rustup
  em `~/.cargo`/`~/.rustup`.
- Script de smoke `client/scripts/smoke.sh`: sobe página local, roda o binário sob `xvfb-run`,
  captura screenshot e prova por log HTTP + pixel que a WebView carregou a página.
- `client/README.md` curto: build, execução, pacote, configuração de URL, smoke.
- `TODO.md`: plano e status desta frente.
- `.gitignore`/`.prettierignore`: ignorar artefatos Rust/node do client se necessário.

## Não-objetivos

- Android, macOS, Windows.
- Front próprio, cache/offline da API, proxy de HLS, injeção de JS na página, IPC com o app web.
- Instalar/alterar serviço do host, daemon, cron, nginx, compose, sandbox ou produção.
- Alterar `scripts/events.json`, `provision.yaml`, `VERSION`, workflows, `nginx/nginx.conf`,
  `webos/` ou serviços.
- Publicar/instalar o pacote no sistema ou validar HLS com player real (declarar não coberto se
  não houver servidor acessível).

## Owner paths (só estes)

- `client/**`
- `spec/72-tauri-linux-client.md`
- `TODO.md`
- `.gitignore`, `.prettierignore` (apenas entradas de artefatos do client, se preciso)

## Ban-list (não tocar)

- `scripts/events.json`, `provision.yaml`, `VERSION`, `.github/`, `nginx/nginx.conf`, `webos/`
- `apps/**`, `packages/**`, `infra/**`, `scripts/**` (gate existente intocado)
- Qualquer outro worktree/repo

## Critério de aceite

- **A1 build:** `cd client && npm run build` (ou `npx tauri build`) compila o binário release e gera
  pelo menos um pacote instalável (`.deb` e/ou AppImage) em `client/src-tauri/target/release/bundle/`;
  registrar caminho, tamanho e tempo medido.
- **A2 config:** testes/execuções provam precedência `ANIDECK_URL` > arquivo > default, rejeição de
  esquema inválido/userinfo e URL default `/`.
- **A3 smoke:** `client/scripts/smoke.sh` executa o binário sob `xvfb-run`, a página local recebe o
  GET da WebView (log do servidor) e o screenshot contém a cor/marcador da página; exit 0.
- **A4 gate do repo:** `node scripts/gate.sh` (na worktree) continua imprimindo `GATE: PASS` sem
  precisar do toolchain Rust; `pnpm -s format:check` verde com os arquivos novos.
- **A5 commits locais** com paths explícitos na branch `feat/tauri-linux-client`; sem push, merge,
  deploy ou tag; `target/` não commitado e limpo ao final se o disco pedir.
- **A6 relatório:** custo do toolchain (tamanho), bibliotecas de sistema instaladas, o que ficou
  fora/não coberto (HLS, AniDeck ao vivo se inacessível) e veredito.

## Result (executor, 2026-12-25)

- **A1 build:** `cd client && npm run build` → exit 0 em **86 s** (57,67 s de compilação Rust
  release, Tauri CLI 2.13.1, Rust 1.101.0). Artefatos em `/var/tmp/cargo-target/release/` (o
  `~/.cargo/config.toml` do host aponta `target-dir` para lá): binário `anideck-desktop`
  11.329.264 bytes; `.deb` `AniDeck_0.1.0_amd64.deb` 3.137.414 bytes (2,99 MiB); AppImage
  `AniDeck_0.1.0_amd64.AppImage` 113.441.272 bytes (108,19 MiB). Cópias ignoradas pelo git em
  `client/dist/`. `target/` (3,2 GB) limpo ao final com `cargo clean`.
- **A2 config:** `cd client && npm run test:url` → `7 passed (7)`: default
  `http://192.168.1.12:8482/` (rota `/`), precedência `ANIDECK_URL` > `desktop.json` > default,
  env vazia cai no arquivo, env inválida cai no default (não no arquivo), rejeita esquema não
  http/https, URL sem host e userinfo `user:pass@`; avisos não ecoam a URL crua.
- **A3 smoke:** `client/scripts/smoke.sh` → exit 0 para o binário release: servidor local recebeu
  `GET /smoke.html UA=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 ...`, screenshot
  `1400x900` com pixel de fundo `#123456` e texto `ANIDECK SMOKE OK` visível. AppImage passou o
  mesmo smoke com `APPIMAGE_EXTRACT_AND_RUN=1` (exit 0, mesmo UA/pixel).
- **A4 gate:** `node scripts/gate.sh` na worktree → exit 0 em 93 s, `GATE: PASS`, 8/10 passos
  verdes (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test:
  total de 200 arquivos (199 passed + 1 skipped) / 2440 testes (2439 passed + 1 skipped));
  player-contract pulado (player down) e visual pulado (`VISUAL` não definido). `.prettierignore` ganhou `client/package-lock.json` e `client/src-tauri/gen/`;
  `.gitignore` ganhou `client/src-tauri/gen/` e `client/src-tauri/target/`.
- **Toolchain/libs:** rustup minimal em `~/.cargo`/`~/.rustup` (custo: `~/.rustup` 1,2 GB,
  `~/.cargo/bin` 24 MB; `~/.cargo/registry` já tinha ~1,2 GB antes do build e foi a 1,4 GB com os
  crates do Tauri); `@tauri-apps/cli@2.13.1` em `client/node_modules` (21 MB). Nenhum pacote de
  sistema instalado: host CachyOS (Arch) já tinha `webkit2gtk-4.1` 2.54.3, `libsoup3` 3.8.1,
  `gtk3` 3.24.52, `librsvg` 2.63.4, `openssl` 4.1.0 e `base-devel`; `patchelf`/`dpkg` não foram
  necessários.
- **A5 commits:** commits locais com paths explícitos na branch `feat/tauri-linux-client`; sem
  push, merge, deploy ou tag; `webos/`, `scripts/events.json`, `provision.yaml`, `VERSION`,
  workflows, nginx e serviços intocados.
- **A6 não coberto:** HLS/liveplay e a página real do AniDeck não foram validados (servidor de
  produção `192.168.1.12:8482` inacessível daqui e sandbox parado); instalação do `.deb`,
  assinatura, auto-update e reprodução de codecs no WebKitGTK ficam de fora.

## Follow-up reviewer (executor, 2026-12-26)

- **P2 smoke flaky:** `client/scripts/smoke.sh` agora usa `QuietHTTPServer(ThreadingHTTPServer)`
  com `server_bind` chamando `socketserver.TCPServer.server_bind` sem `socket.getfqdn` e
  `server_name = "localhost"`; a espera subiu para 150 × 0,1 s (15 s) com saída antecipada se o
  processo morrer e diagnóstico imprimindo `server.out`/`server.err`. Medido: porta escrita em
  **104 ms** (antes ~5,02 s); `bash -n client/scripts/smoke.sh` ok.
- **P2 prova:** 5 execuções seguidas com `ANIDECK_BIN=client/dist/anideck-desktop` → RUN1 5902 ms,
  RUN2 5733 ms, RUN3 5728 ms, RUN4 5725 ms, RUN5 5724 ms; todas exit 0, mesmo `GET /smoke.html`
  com UA WebKit, screenshot `1400x900` e pixel `#123456`.
- **P3 config:** `url_config::resolve` recebe o label do caminho resolvido (`XDG_CONFIG_HOME`
  incluído) para o aviso; `npm run test:url` → `8 passed (8)` (novo teste
  `config_warning_uses_resolved_path_label`). Rebuild completo: exit 0 em 104 s; binário
  11.275.616 bytes, `.deb` 3.122.892 bytes, AppImage 113.420.792 bytes, cópias atualizadas em
  `client/dist/`; `target/` limpo de novo com `cargo clean`.
- **P3 spec/gate:** `node scripts/gate.sh` → exit 0 em 25 s, `GATE: PASS`, 8/10 passos verdes;
  total do gate confirmado em 200 arquivos (199 passed + 1 skipped) / 2440 testes (2439 passed +
  1 skipped); `git diff --check` vazio.
