# Anime Tracker — pacote webOS (TV)

App webOS fino que **não tem front próprio**: só resolve o endereço do tracker, testa se o host
responde e entrega a tela do navegador da TV para a rota do modo TV (`/?tv=1` hoje, `/tv` quando ela
existir). É o mesmo arranjo já validado na TV pelo liveplay — mesma ideia, id próprio.

```
webos/
  appinfo.json      # manifesto webOS, id com.ravileal.animetracker, título "Anime Tracker"
  index.html        # shell: ?server= > config.js, splash sem texto, probe no-cors, beacon /__tvdiag, location.replace
  config.js         # ANIME_TRACKER_SERVER + ANIME_TRACKER_TV_ROUTE
  icon-0.1.4.png    # 80x80
  largeIcon-0.1.4.png # 130x130
  install.sh        # toolchain / package / status (locais) + device / deploy (falam com a TV)
  .toolchain/       # Node 20 pinado + ares-cli 2.4.0 (gerado, ~240 MB, fora do .ipk)
  dist/             # .ipk gerado
```

## Aviso

`device` e `deploy` **conversam com a TV** (porta 9922). `toolchain`, `package` e `status` são
totalmente locais — nenhum socket para a TV. O empacotamento pode ser feito em qualquer máquina; a
instalação é decisão de quem está na frente do aparelho.

## Empacotar (local)

```bash
./webos/install.sh package     # baixa o toolchain na 1ª vez, gera webos/dist/*.ipk
./webos/install.sh status      # id, servidor, rota, versão do toolchain, ipk e conteúdo
./webos/install.sh toolchain   # só prepara/conserta o Node 20 + ares-cli
```

O `.ipk` é um pacote **Debian (`ar`)**, não um zip: `unzip -l` não serve. Para ver o conteúdo:

```bash
ar p webos/dist/com.ravileal.animetracker_0.1.4_all.ipk data.tar.gz | tar -tzf -
```

O `install.sh` copia só os arquivos do app (sem `install.sh`, `README.md`, `.toolchain/` e `dist/`)
para uma pasta de stage antes de chamar `ares package`, então o toolchain de 240 MB nunca entra no
pacote.

## Instalar depois, na TV (Dev Mode ligado)

```bash
# 1. registrar o aparelho (IP da TV muda a cada sessão de Dev Mode; a passphrase está no app Dev Mode)
./webos/install.sh device 192.168.1.50 <passphrase>

# 2. empacotar, instalar e lançar
./webos/install.sh deploy
```

`DEVICE=<alias>` troca o alias do aparelho (padrão `tv`).

## Travas do ares (medidas, não teóricas)

- **ares-cli 2.4 quebra com Node ≥ 22** (`TypeError: isDate is not a function`). Por isso o
  `install.sh` baixa `node-v20.19.5` para `webos/.toolchain/node` e usa esse `npm` para instalar
  o ares-cli. O Node do repo (≥ 22, exigência do `package.json`) não é usado para empacotar.
- **`ares-install` apaga `/media/developer/temp` antes de empurrar o ipk** e, no Dev Mode, o usuário
  `prisoner` não consegue recriar esse diretório (o pai é do root) → `rm: can't remove … Permission
  denied`. O script aplica o patch em `lib/install.js` (respeitar `config.changeTempDir`) e força
  `"changeTempDir": false` em `files/conf/config.json`, que é o arquivo que o CLI realmente lê.
- **A passphrase do Dev Mode vai em `ares-setup-device`**, atributo `passphrase` do `-i`. Não existe
  `ares-novacom` no ares 2.x. O `-a` pode gravar a entrada e ainda sair com "value already exists":
  confira com `-l` em vez de assumir falha.
- **`/tmp` da TV não é gravável**: qualquer coisa que escreva lá (`ares-device -c`, `ares-shell` com
  `source /etc/profile`) falha. O caminho é `/media/developer/temp`.
- **Sem `scp` e SSH antigo na TV** (`ssh-rsa` apenas): quando precisar copiar arquivo, é
  `ssh '<cat > /caminho'` com `-o HostKeyAlgorithms=+ssh-rsa -o PubkeyAcceptedAlgorithms=+ssh-rsa`.
- **`ares-launch` num app já aberto restaura a página antiga** — parece que o código novo não subiu.
  Sempre feche antes (ver abaixo).

## O que muda num redeploy

O shell é fino: **mudança de front/API não precisa de pacote novo**. O `.ipk` instalado aponta para o
host e carrega a página atual a cada abertura.

| o que mudou | o que rodar |
|---|---|
| front do tracker (`apps/web`), API, dados | `ares-launch -c -d tv com.ravileal.animetracker` e depois `ares-launch -d tv com.ravileal.animetracker` |
| servidor mudou de IP/porta | editar `webos/config.js` → `./webos/install.sh deploy` |
| algo dentro de `webos/` (shell, ícone, appinfo) | `./webos/install.sh deploy` |

## A tela de abertura (enquanto o shell resolve)

O shell não escreve texto nenhum enquanto resolve a URL e sonda o host: pinta a mesma linguagem
visual do splash do `/tv` — o lockup vetorial (`splash-lockup.svg`, o mesmo arquivo do app) com a
mesma entrada de palco, o mesmo brilho ambiente e a mesma varredura diagonal de `tv.css` — e entrega
direto para o app. O endereço leva o marcador `#splash`, que diz ao app que a abertura já foi
mostrada: ele abre naquele mesmo quadro em vez de repetir a entrada. Texto só aparece no beco sem
saída, onde ele é diagnóstico: servidor configurado mas inalcançável (endereço na tela e nova
tentativa a cada 5s) ou nenhum servidor em `config.js`. Endereço e dica de retry existem ali e em
nenhum outro lugar.

## Provar que a página nova carregou

O app não lê resposta cross-origin, então a prova vem do log do servidor: o shell manda
`GET /__tvdiag?stage=shell&…` e `GET /__tvdiag?stage=env&…` (UA, `MediaSource`, H.264, mp2t, HEVC,
`canPlayType`) antes do `location.replace`. Ver o IP da TV nessas linhas é o atestado de que shell →
servidor funcionou. Se o servidor não responde, a tela mostra o endereço configurado em vez de ficar
preta, e o shell tenta de novo a cada 5s.

## Rota do modo TV

`config.js` traz `ANIME_TRACKER_TV_ROUTE`. Hoje ele vale `"/?tv=1"` porque `apps/web/src/routes.tsx`
ainda não tem a rota `/tv`; apontar para uma rota inexistente mostraria a tela de "página não
encontrada" na TV. Quando o F2 entrar no build, troque para `"/tv"`, rode `./webos/install.sh package`
e reinstale — é a única linha a mudar. O shell também aceita `?server=` e `?route=` na URL do app
para testar outro host/rota sem reempacotar.

## Distribuição

Sideload do `.ipk` pelo Homebrew Channel (`com.webos.appInstallService`), sem conta LG e sem
certificação de parceiro; diferente do Dev Mode, a instalação persiste. O Dev Mode é necessário só
uma vez, para entrar com o Homebrew Channel.
