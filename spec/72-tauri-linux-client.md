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

_(preenchido ao final)_
