import { describe, expect, it } from 'vitest';
import { toHubCommandResult } from '../../src/common/hub-command.client.js';
import { HubCommandError } from '../../src/common/hub-command.port.js';
import { parseEnvelope, parseSkipped, readSse } from '../../src/queue/queue.stream.frames.js';
import { createSseParser } from '../../src/common/sse.js';
import type { SseFrame } from '../../src/common/sse.js';
import { isValid, validate } from './schema.js';
import { readJson, readText } from './source.js';

/**
 * The api side of the hub wire, pinned by the documents in `contracts/hub/`.
 *
 * Two readers consume what the hub sends: `toHubCommandResult` reads the `POST /run` 200 body and
 * `parseEnvelope`/`parseSkipped` read the SSE frames of `GET /stream`. Both are tested here
 * against fixtures that first have to satisfy the contract, so a drift has two places to fail: the
 * fixture stops honouring the wire, or the reader stops accepting it.
 *
 * The failure this spec exists for is the silent one: a renamed field becoming `undefined` and a
 * downstream screen painting a made-up value. `toHubCommandResult` already refuses — every field
 * has one check and a bad one throws `HubCommandError` — and that is asserted field by field.
 */

const runSchema = readJson<Record<string, unknown>>('contracts/hub/run-response.v1.json');
const streamSchema = readJson<Record<string, unknown>>('contracts/hub/stream-frame.v1.json');

const runFixture = readJson<Record<string, unknown>>(
  'apps/api/test/contract/fixtures/run-response.json',
);
const timeoutFixture = readJson<Record<string, unknown>>(
  'apps/api/test/contract/fixtures/run-response-timeout.json',
);
const streamFixture = readText('apps/api/test/contract/fixtures/stream.sse');

/** Every `event:` frame of the fixture, through the same parser the live relay uses. */
const framesOf = (text: string): SseFrame[] => {
  const frames: SseFrame[] = [];
  const parser = createSseParser((frame) => frames.push(frame));
  parser.push(text);
  return frames;
};

const frame = (event: string): SseFrame => {
  const found = framesOf(streamFixture).find((entry) => entry.event === event);
  if (found === undefined) throw new Error(`the fixture has no ${event} frame`);
  return found;
};

describe('contracts/hub/run-response.v1.json', () => {
  it('pins the 200 body the hub answers, and the fixture is one of them', () => {
    expect(validate(runSchema, runFixture)).toEqual([]);
    // `result` is stdout already parsed by the hub: the api never re-parses it, so a fixture where
    // the two disagree would hide a reader that reparses.
    expect(JSON.parse(String(runFixture['stdout']))).toEqual(runFixture['result']);
  });

  it('pins a killed command as a 200 with exit_code null', () => {
    expect(validate(runSchema, timeoutFixture)).toEqual([]);
    expect(timeoutFixture['ok']).toBe(false);
    expect(timeoutFixture['exit_code']).toBeNull();
    expect(timeoutFixture['timed_out']).toBe(true);
  });

  it('requires stderr even though the port never reads it', () => {
    // The hub truncates stderr to its last 2000 chars and `HubCommandResult` has no such field.
    // It stays required here so a hub that stops sending it fails this contract instead of a
    // reader nobody wrote.
    expect(runSchema['required']).toContain('stderr');
    expect(toHubCommandResult(runFixture)).not.toHaveProperty('stderr');
  });

  it('maps every field of the accepted fixture', () => {
    expect(toHubCommandResult(runFixture)).toEqual({
      ok: true,
      exitCode: 0,
      timedOut: false,
      ms: 812,
      stdout: runFixture['stdout'],
      result: runFixture['result'],
    });
  });

  it('maps a killed command to exitCode null and timedOut true', () => {
    expect(toHubCommandResult(timeoutFixture)).toEqual({
      ok: false,
      exitCode: null,
      timedOut: true,
      ms: 30000,
      stdout: '',
      result: null,
    });
  });

  it('answers result null when the body omits it, and never repairs a verdict', () => {
    const { result: _result, ...withoutResult } = runFixture;
    expect(toHubCommandResult(withoutResult).result).toBeNull();
  });

  it.each(['ok', 'timed_out', 'ms', 'stdout'])(
    'refuses a renamed %s instead of reading undefined',
    (field) => {
      const broken = rename(runFixture, field, `${field.replace(/_/g, '')}x`);
      expect(() => toHubCommandResult(broken)).toThrow(HubCommandError);
      expect(() => toHubCommandResult(broken)).toThrow(new RegExp(field));
    },
  );

  it('refuses the exact drift docs/contracts.md would allow: timed_out -> timedout', () => {
    const broken = rename(runFixture, 'timed_out', 'timedout');
    let caught: unknown;
    try {
      toHubCommandResult(broken);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HubCommandError);
    expect((caught as HubCommandError).status).toBe(200);
    expect((caught as HubCommandError).reason).toContain('timed_out');
  });
});

describe('contracts/hub/stream-frame.v1.json', () => {
  it('parses the fixture into ready, message and lag — and no frame for the keep-alive', () => {
    const frames = framesOf(streamFixture);
    expect(frames.map((entry) => entry.event)).toEqual(['ready', 'message', 'lag']);
    for (const entry of frames) {
      expect(validate(streamSchema, JSON.parse(entry.data))).toEqual([]);
    }
  });

  it('pins the message as {topic,seq,received_em,payload} and the api relays it unchanged', () => {
    const message = JSON.parse(frame('message').data) as Record<string, unknown>;
    expect(message).toMatchObject({
      topic: 'download.progress',
      seq: 42,
      received_em: '2026-11-04T22:14:14.512Z',
    });
    // `id:` is the sequence number, so a client can order frames without parsing the body.
    expect(frame('message').id).toBe(String(message['seq']));

    expect(parseEnvelope(frame('message').data)).toEqual({
      topic: 'download.progress',
      seq: 42,
      receivedAt: '2026-11-04T22:14:14.512Z',
      payload: {
        source: 'transmission',
        sampledAt: '2026-11-04T22:14:14Z',
        count: 1,
        torrents: [
          {
            infoHash: '1111111111111111111111111111111111111111',
            name: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p) [ABCD1234]',
            percent: 42.7,
            rateDownload: 1250000,
            rateUpload: 34000,
            etaSeconds: 3600,
            status: 4,
            leftBytes: 500000000,
            totalBytes: 1200000000,
            downloadedBytes: 700000000,
            downloadDir: '/downloads/anime',
            error: 0,
            errorString: '',
          },
        ],
      },
    });
  });

  it('drops a sample whose torrent lost a field, instead of painting a default', () => {
    const message = JSON.parse(frame('message').data) as Record<string, unknown>;
    const payload = message['payload'] as Record<string, unknown>;
    const [torrent] = payload['torrents'] as Record<string, unknown>[];
    const { percent, ...rest } = torrent!;
    const renamed = { ...payload, torrents: [{ ...rest, progress: percent }] };

    expect(parseEnvelope(JSON.stringify({ ...message, payload: renamed }))).toBeNull();
    // Same for the envelope itself: no topic, no sample.
    expect(parseEnvelope(JSON.stringify({ ...message, topic: undefined }))).toBeNull();
  });

  it('is strict about received_em even though the reader degrades it to an empty string', () => {
    // The reader defaults `receivedAt` to '' so a clock-less hub still paints numbers; the contract
    // refuses the frame. Keeping both is deliberate: nothing renders the timestamp as data.
    const message = JSON.parse(frame('message').data) as Record<string, unknown>;
    const { received_em: _received, ...withoutStamp } = message;
    expect(isValid(streamSchema, withoutStamp)).toBe(false);
    expect(parseEnvelope(JSON.stringify(withoutStamp))?.receivedAt).toBe('');
  });

  it('never mistakes a control frame for a sample', () => {
    expect(parseEnvelope(frame('ready').data)).toBeNull();
    expect(parseSkipped(frame('ready').data)).toBeNull();
    expect(parseSkipped(frame('lag').data)).toBe(37);
    expect(parseSkipped('{"skipped":"37"}')).toBeNull();
  });

  it('drains the same body through readSse without losing a frame', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // Two chunks, split mid-frame: the parser has to keep the partial line.
        const bytes = new TextEncoder().encode(streamFixture);
        controller.enqueue(bytes.slice(0, 40));
        controller.enqueue(bytes.slice(40));
        controller.close();
      },
    });
    const seen: SseFrame[] = [];
    await readSse(body, new AbortController().signal, (entry) => seen.push(entry));
    expect(seen.map((entry) => entry.event)).toEqual(['ready', 'message', 'lag']);
  });
});

/** A copy of `source` where `field` is spelled differently — the drift a producer makes by accident. */
function rename(
  source: Record<string, unknown>,
  field: string,
  renamed: string,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    copy[key === field ? renamed : key] = value;
  }
  return copy;
}
