# Spec 13 — diagnosticar o 502 do relay de stream no anime2

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: discovery, read-only. Não editar arquivo, não reiniciar container, não alterar nginx/hub, não commite, não faça push/merge.

## Contrato

Achar a causa do `502 proxy body error: error decoding response body` recebido pelo navegador em `GET /api/v1/queue/stream` no anime2. E2E mediu: o hub publicou amostras reais de `download.progress` até 99,9%, o `EventSource` foi instanciado, mas nenhum frame `queue`/`progress` chegou ao front — só um frame `error` com esse corpo. Sem isso, o botão nunca recebe o número mesmo com o fix do render.

## Owner paths (somente leitura)

- `/etc/nginx/nginx.conf` dentro de `anime2-nginx` (bloco `anime2.ravipc-cachy.local`, upstream `hub:9381`) e logs de acesso/erro do nginx.
- `anime2-hub`: processo/porta `9381`, implementação do relay, logs.
- `apps/api/src/queue/queue.stream.controller.ts`, `queue.stream.service.ts`, `docs/contracts.md` (contrato do SSE).
- `~/projects/media-stack/**` quando o relay morar lá.
- `/opt/stacks/anime2/**` compose e volumes.

## Ban-list

- Nenhuma escrita, restart, reload de nginx, deploy, push, merge.
- Nenhuma conclusão sem comando executado e saída real.
- Não confundir com a causa já descartada: o hub tem eventos e amostras; o corte é entre o relay/proxy e o navegador.

## Critério de aceite

1. Identificar o que escuta em `hub:9381` (processo, imagem, código) e o caminho exato: navegador → nginx → relay → API → hub.
2. Reproduzir o 502 por comando controlado e capturar: status, headers, corpo exato, e o log do nginx/relay no mesmo instante. Comparar com a mesma rota acessada diretamente na API (`http://127.0.0.1:8481/api/v1/queue/stream`), que respondia 200.
3. Explicar `error decoding response body`: o que o relay tenta decodificar, qual formato espera (JSON? SSE?) e qual formato a API envia; citar `arquivo:linha` do código do relay.
4. Dizer se o 502 é determinístico ou condicional (por exemplo, só quando há `event: progress`, só quando o corpo é grande, só na primeira conexão após o POST), com evidência.
5. Plano mínimo de correção com comandos, verificação e reversão — NÃO executar. Se a correção exigir restart/rebuild, dizer explicitamente e aguardar autorização.
6. Alternativa contornável sem mudar infraestrutura (ex.: o front usar outra rota), com prós/contras e `arquivo:linha`.

## Formato de saída

Curto: caminho do 502 com evidência, causa raiz, determinismo, plano mínimo (não executado) e alternativa.
