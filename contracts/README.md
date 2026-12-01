# Contract fixtures — who owns what

**The rule: a fixture written by its consumer proves nothing.** The file has to come out of the side
that owns the wire (the api's route, the player's handler, the hub's producer), and the other side
only reads it. That is why every regeneration command below runs a producer-side spec and writes the
file; no consumer suite is allowed to write one, and a consumer test that "fixes" a fixture is the
bug this directory exists to prevent.

Two halves make a contract: the producer writes the artifact and asserts it did, the consumer reads
the same bytes through its real parser. A rename is then red on one side, never silent on both.

| Artifact | Producer (writes) | Consumer (reads) | Re-bless |
|---|---|---|---|
| `http/queue-item.v1.json` | api — the body of `GET /api/v1/queue`, written by `apps/api/test/contract/queue-item-shape.spec.ts` | web — `apps/web/src/api/contract/fixtures.test.ts` (through `parseQueueSnapshot` and the row labels) | `cd apps/api && UPDATE_CONTRACT_FIXTURES=1 npx vitest run test/contract/queue-item-shape.spec.ts` |
| `http/sse-frames.v1.json` | api — the frames of `GET /api/v1/queue/stream`, written by `apps/api/src/queue/queue.stream.contract.spec.ts` | web — `apps/web/src/api/queueStream.contract.test.ts` | `cd apps/api && UPDATE_CONTRACT_FIXTURES=1 npx vitest run src/queue/queue.stream.contract.spec.ts` |
| `player/torrents.v1.json` | player — captured from `GET /api/torrents` of a liveplay build answering `CONTRACT 1` | api — `apps/api/src/player/player.contract.spec.ts`; the player also vendors a copy and asserts its own handler emits it (`test/test_contract.py`) | re-capture against a running player, then update the vendored `contracts/player/HEADER` (contract revision + digests) in the same commit — no generator in this repo |
| `player/subtitle-info.v1.json` | player — captured from `GET /api/torrents/{hash}/{index}/subtitle-info` | api — same spec (`parseSubtitleInfo`); player copy as above | same as above |
| `hub/run-response.v1.json` | hub — the `POST /run` 200 body. Hand-authored from the hub's answer, not generated | api — `apps/api/test/contract/hub-envelope.spec.ts` (`toHubCommandResult`) against `test/contract/fixtures/run-response*.json` | edit the schema by hand; the fixture it validates (`apps/api/test/contract/fixtures/run-response.json`) must still satisfy it |
| `hub/stream-frame.v1.json` | hub — the SSE frames of `GET /stream`, hand-authored the same way | api — `hub-envelope.spec.ts` (`parseEnvelope`/`parseSkipped`) over `test/contract/fixtures/stream.sse` | edit by hand, then run `cd apps/api && npx vitest run test/contract/hub-envelope.spec.ts` |
| `hub/topics/*.v1.schema.json` | hub contract — one JSON Schema per topic. **Seven are published by the api and validated from a real publish call; five are produced outside it** (`download.completed`, `download.progress`, `subtitle.status`, `airing.scan`, `torrent.watchdog.tick`) and their sample is the captured fixture under `test/contract/fixtures/payloads/` | api — `apps/api/test/contract/publish.spec.ts` (schema × the payloads a real path emitted) and `hub-topology.spec.ts` | no generator: a schema change is a hand edit, and the payload sample that has to survive it comes from the producer (a publish call, or the fixture a foreign producer sent) |
| `external/manifest.json` | the outside world — shape fingerprint of Nyaa RSS/browse/view, TokyoTosho RSS/details and the three AniList documents, recorded by `scripts/snapshot-contracts.mjs` | api — `apps/api/test/metadata/contract-manifest.spec.ts`; `--check` gates a re-capture in CI | `node scripts/snapshot-contracts.mjs --write` (then review the diff: it records elements, classes, href patterns and field coverage, never titles, ids, sizes or seeders) |

## Verifying without writing

- `cd apps/api && npx vitest run test/contract src/queue/queue.stream.contract.spec.ts src/player/player.contract.spec.ts` — every producer and reader on the api side.
- `cd apps/web && npx vitest run src/api/contract src/api/queueStream.contract.test.ts` — the consumer half.
- `node scripts/snapshot-contracts.mjs --check` — the committed external captures still match the manifest, before any network call; exit `2` means a request failed (an outage, not a shape change).

A regeneration commit changes the fixture **and** whatever the consumer had to learn from it. A
fixture diff with no consumer diff is either a live re-capture of an unchanged contract (say so in
the message) or a producer change nobody read.

## Deliberate loosening

`contracts-drift-baseline.json` carries five findings, and each one is a web mirror that is looser
than the api **on purpose**. They stay recorded instead of fixed; a sixth needs the same kind of
reason written here.

| finding | why the mirror stays looser |
|---|---|
| `ParsedRelease.resolution`, `.source`, `.codec`, `.subs` (`type`) | Since T12.1 the parser's attribute ids are **data**: a criterion added on `/scoring` makes the parser emit a value the four deprecated aliases can carry. The api therefore types them `string`, and the web narrows them to the default value sets only so its labels can be exhaustive — an unknown id falls through to the raw token. Closing the api's union would turn a user-added criterion into a type error. |
| `ScoringDto.profile.weights` (`type`) | The api types the weights as `Record<DefaultScoringWeightKey, number>`: a key set closed at build time but seeded at read time from the value sets (`mergeScoringWeights`). A criterion added on `/scoring` adds a key that type does not name, so the web mirror is `Record<string, number>`. |

`ScoringDto.profile.values` also prints as an `unresolved` intersection: the meter cannot read
`StoredValueSets` (a `Partial` of the value sets intersected with the four legacy arrays). That is a
blind spot of the meter, not drift, and `unresolved` never fails the ratchet.

Not a finding, but the same rule: `AnimeMetadata.genres`/`studios`/`averageScore`/`description` are
`?` **on the api** — a hand-built literal, a spec fixture or a row stored before the field existed
stays valid — so the web mirrors them as `?` too. `ParsedRelease.attributes`/`described`/`reasons`
are optional for the same reason and the web does not declare them at all (no screen reads them);
they print as `field-missing-optional`, which never fails the ratchet.

Where the api's mapper writes a field on every answer (`toSeriesDto`, `toEpisodeDto`, `downloadOf`,
`PlaybackAnswers`, `QUEUE_ITEM_FIELDS`, `resolveProfile`), the mirror is required, and the ratchet
charges for it: that is how 52 of the original 57 entries were removed.
