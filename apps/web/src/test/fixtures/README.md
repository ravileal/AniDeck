# Fixtures gravadas da API

Duas respostas **verbatim** da api do sandbox, as mesmas que o contrato visual usa
(`tests/visual/fixtures/`, capturadas em 27 nov 2026 com o stack de pé):

| arquivo | origem | endpoint |
|---|---|---|
| `episodes.json` | array `episodes` de `tests/visual/fixtures/series-detail.json`, copiado sem edição | `GET /api/v1/series/2/episodes` (série Tokyo Revengers: Santen Sensou-hen, temporada 4) |
| `queue.json` | `tests/visual/fixtures/queue.json`, mesmo conteúdo (só reformatado pelo prettier) | `GET /api/v1/queue` |

Nada foi inventado nem "arrumado": os ids, hashes, estados e erros são os que a api respondeu.
O único ajuste da captura original está documentado lá (token do player zerado; não há token
nestes dois arquivos).

Quem consome: `rowDtoContract.test.tsx` — joga os dois payloads pelo mapeamento real
(`buildTransferFor`/`buildProgressFor` + `episodeRowView`) e afirma o que cada linha vira.
