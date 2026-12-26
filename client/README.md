# AniDeck — client Linux desktop (Tauri 2)

Shell fino em Tauri 2 para Linux desktop: uma janela WebKitGTK que carrega a URL do servidor
AniDeck remoto. Não tem front próprio, não reescreve a UI e não embute API offline; o bundle
`@ravileal/liveplay-player` e o HLS continuam vindo do servidor AniDeck. Alvo único: Linux
(`.deb` e AppImage). Android fora.

```
client/
  package.json              # @tauri-apps/cli 2.13.1 (devDependency pinada)
  src-tauri/
    Cargo.toml              # tauri 2.13.1, tauri-build 2.8.1
    tauri.conf.json         # bundle deb + appimage, ícones, frontendDist de fallback
    src/main.rs             # cria a janela com WebviewUrl::External(url)
    src/url_config.rs       # resolução/validação da URL (com testes)
    icons/                  # PNGs RGBA derivados do ícone do webos
  web/index.html            # página de fallback embutida (não é o app)
  scripts/smoke.sh          # smoke real sob xvfb-run (HTTP + screenshot)
```

## URL do servidor (runtime, sem segredo)

Precedência:

1. variável de ambiente `ANIDECK_URL`;
2. arquivo `~/.config/anideck/desktop.json` (ou `$XDG_CONFIG_HOME/anideck/desktop.json`):

   ```json
   { "url": "http://192.168.1.12:8482/" }
   ```

3. default `http://192.168.1.12:8482/` (mesmo host do `webos/config.js`).

A rota default é `/`, que hoje é a shelf do modo TV (spec 55); `/tv` redireciona para `/`. A URL
aceita path/query (ex.: `http://host:8482/play`). Só `http`/`https` com host e sem credenciais
embutidas (`user:pass@`) são aceitos; valor inválido emite aviso no stderr e cai no default (se
`ANIDECK_URL` existir e for inválida, não cai no arquivo). Nenhum token/segredo é embutido.

```bash
# rodar apontando para outro servidor sem recompilar
ANIDECK_URL=http://192.168.1.12:8482/ /var/tmp/cargo-target/release/anideck-desktop
```

## Pré-requisitos (Linux)

Ambiente medido: CachyOS (Arch-based), Node 26.13.1, Rust 1.101.0 (rustup minimal em `~/.cargo` e
`~/.rustup`), Tauri CLI 2.13.1 via npm. Bibliotecas de sistema já presentes (pacotes Arch):
`webkit2gtk-4.1`, `libsoup3`, `gtk3`, `librsvg`, `openssl`, `base-devel` (gcc/make/pkg-config).
Nenhum pacote extra foi instalado; `patchelf`/`dpkg` não foram necessários porque o bundler do
Tauri gerou o `.deb` e baixou as ferramentas do AppImage sozinho.

Em Debian/Ubuntu os nomes equivalentes são `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`,
`libsoup-3.0-dev`, `librsvg2-dev`, `libssl-dev`, `build-essential`.

## Build

```bash
cd client
npm install              # instala @tauri-apps/cli 2.13.1 em client/node_modules
npm run build            # tauri build -> binário release + .deb + AppImage
npm run build:deb        # só o .deb
npm run test:url         # cargo test do resolvedor de URL (7 testes)
```

O `~/.cargo/config.toml` deste host redireciona o `target-dir` para `/var/tmp/cargo-target`; por
isso os artefatos aparecem lá, não em `client/src-tauri/target/`. Saída medida:

| artefato | caminho | tamanho |
| --- | --- | --- |
| binário release | `/var/tmp/cargo-target/release/anideck-desktop` | 11 MB |
| `.deb` | `/var/tmp/cargo-target/release/bundle/deb/AniDeck_0.1.0_amd64.deb` | 3.0 MiB |
| AppImage | `/var/tmp/cargo-target/release/bundle/appimage/AniDeck_0.1.0_amd64.AppImage` | 109 MiB |

Build completo medido: 86 s (57,7 s de compilação Rust release; o resto é empacotamento e
download das ferramentas do AppImage na primeira vez). O `.deb` instala
`/usr/bin/anideck-desktop`, ícones hicolor e `AniDeck.desktop`, e declara
`Depends: libwebkit2gtk-4.1-0, libgtk-3-0`. O pacote não foi instalado no sistema. Uma cópia
ignorada pelo git do binário e dos dois pacotes do último build fica em `client/dist/` (o
`target/` do Cargo foi limpo depois da medição).

## Smoke real

```bash
cd client
SMOKE_OUT=/tmp/opencode/anideck-smoke.png bash scripts/smoke.sh
```

O script sobe um servidor HTTP local com uma página marcadora (`#123456`), roda o binário release
sob `xvfb-run` com `ANIDECK_URL` apontando para ela, exige o GET no log do servidor com UA WebKit,
tira screenshot do X virtual (`import`) e confere o pixel de fundo (`magick`). Depende de
`xvfb-run`, `python3` e ImageMagick (`import`, `magick`). Saída medida: exit 0, GET
`/smoke.html` com UA `AppleWebKit/605.1.15`, screenshot `1400x900`, pixel `#123456`. O AppImage
também passou o mesmo smoke com `APPIMAGE_EXTRACT_AND_RUN=1` (sem FUSE neste host).

## Não coberto / riscos

- **HLS/player não validado**: não havia servidor AniDeck acessível daqui
  (`http://192.168.1.12:8482/health` recusou conexão e o sandbox estava parado), então só a
  página local foi carregada. A reprodução H.264/AAC no WebKitGTK depende dos plugins GStreamer
  do sistema; o `.deb` não os declara além de `libwebkit2gtk-4.1-0`/`libgtk-3-0`.
- **Assinatura/empacotamento**: sem assinatura, sem repositório apt, sem auto-update; AppImage
  grande (~109 MiB) por embutir bibliotecas; em sistemas sem FUSE pode exigir
  `APPIMAGE_EXTRACT_AND_RUN=1`.
- **Escopo**: sem IPC/Tauri JS API exposta à página remota, sem front offline, sem Android.
