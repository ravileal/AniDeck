# T73 — Assistir um EP baixado voltou a tocar o stream do torrent (sem legenda, duração só do carregado)

Branch: `fix/playback-uses-library-file`. Alvo: `apps/api/src/player/**` e `apps/api/src/series/**` (NÃO toque em `apps/web/**`; outra lane cuida da tela).

Regressão relatada pelo usuário depois do merge f1 (T71):

1. *"ao clicar pra assistir um EP, o EP abre, mas agora ele não tem legenda traduzida. Na verdade nem mostra legenda em inglês."*
2. *"ao clicar em assistir o EP começa a baixar, o player abre, mas o player fica direto mostrando como se tivesse apenas poucos segundos de EP, só o carregado. Aí quando chega perto do final, carrega mais tempo. Ele deveria mostrar desde o começo todo o tempo do EP e ir carregando progressivamente."*

## Medido agora no sandbox (api na main `f38934d`)

Episódios **com arquivo** na biblioteca:

```
S04E03 hasFile=true  playback: enabled=true mode="file" hls_url=http://192.168.1.12:8498/hls/b082773570c4b1373680f8189660b9d3ce67ba61/…
S04E05 hasFile=true  playback: enabled=true mode="file" hls_url=…/hls/58f13c688af1ec587f6d139338d0c1d0575af941/…
S04E06 hasFile=true  playback: enabled=true mode="file" hls_url=…/hls/4de9bfc5008087ad3069796ebe9dddff09ec167a/…
```

Ou seja: `mode` diz `file`, mas a URL é a do **torrent** (`/hls/<infoHash>/…`), não a do arquivo da biblioteca (`/hls/local/<ref>/…`). O stream do torrent remuxa o que está no disco do player, então (a) o segmentador de legenda não recebe as faixas embutidas do arquivo importado — daí não haver nem inglês — e (b) a duração vira "o que já foi produzido", crescendo aos saltos.

A causa provável é a mudança do `PlayerService` nesta rodada (a preferência entre a linha `imported` e o re-grab vivo). Antes de mexer, confirme no código qual caminho produz a URL.

## Regra

- Episódio **com arquivo** na biblioteca → playback do **arquivo** (`/hls/local/<ref>`, legenda embutida e duração total do arquivo), sempre. Nada de `/hls/<hash>` nesse caso.
- Episódio **sem arquivo** mas com torrent ativo → stream do torrent, como hoje.
- Episódio sem arquivo e sem torrent → `enabled:false` com motivo.
- O caminho "assistir enquanto baixa" continua funcionando: quando o arquivo ainda não existe, o stream é o do torrent, e é esperado que a duração cresça — mas isso é o caso *sem* arquivo, não o caso de um episódio já importado.
- A legenda traduzida volta como consequência (o segmentador recebe as faixas do arquivo), mas prove: listar as faixas do playback de um episódio importado e mostrar que existe a faixa PT (auto) quando o arquivo não tem PT.

## Aceite medido

- Para 3 episódios diferentes com `hasFile=true`: `hls_url` contém `/hls/local/`, e `GET /api/local/subtitle-info?ref=…` (player) devolve as faixas do arquivo (colar).
- Um episódio sem arquivo com torrent ativo continua devolvendo `/hls/<hash>/`.
- Teste que falha hoje: playback de episódio com arquivo aponta para `/hls/local/` mesmo existindo torrent `imported`/ativo para ele.
- Se o stream do torrent continuar sendo usado em algum caso legítimo, diga qual.

## Nota

O usuário disse "tudo bugado" e listou também dois itens de tela (anel no card inteiro em vez de no botão, e linhas parecendo não baixadas durante a remoção). Esses são de outra lane — não os trate aqui, mas se o seu diagnóstico explicar o segundo (linhas sem estado de download), escreva no relatório.
