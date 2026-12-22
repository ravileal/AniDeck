# Fake Transmission server (test double)

Deterministic in-memory HTTP double for the Transmission RPC, used by the contract suites in
`scripts/fake-transmission-*.test.mjs`, the API integration tests and the opt-in executor smoke.

It speaks RPC and simulates torrent metadata/state/swarm; it does **not** move bytes, does not talk
BitTorrent or a tracker, and does not replace the real Transmission/tracker E2E (`scripts/e2e-queue.sh`).

This README is completed by the documentation task of the plan.
