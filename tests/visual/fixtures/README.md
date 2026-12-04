# Visual fixtures

Recorded API answers, served by `tests/visual/api-stub.ts` so the visual contract draws the same
screens the sandbox did on the day each capture was taken. The payloads are verbatim, with one
deliberate exception.

## The player token is redacted

`episode-playback.json` and `series-detail.json` are captures of playback state, and playback state
carries the sandbox player's `PLAYER_TOKEN` in `playerToken`, in `playerUrl` and in the `hls_url`
query string. The captures were recorded while that token was live, so the value arrived here
verbatim — a working credential for the LAN player at `192.168.1.12:8498`, published with the repo.

Every copy of it in the working tree is replaced by 48 zeros, the length of a generated token and an
obviously dead value. Tests never assert on the token, so the screens measure exactly as before.
The historical commits that still contain it are not rewritten; `../../.gitleaks.toml` carries a
path-scoped allowlist entry for that one retired value and nothing else.

If you re-record a fixture from a live sandbox, redact the token the same way before committing.
