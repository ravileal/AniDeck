import { describe, expect, it } from 'vitest';
import { createSseParser } from './sse.js';
import type { SseFrame } from './sse.js';

/**
 * T24.1 parser coverage: the hub's chunk boundaries fall wherever TCP puts them, and a relay that
 * only split whole chunks would drop or merge frames. Each test feeds the parser the exact bytes a
 * socket can deliver.
 */

const collect = () => {
  const frames: SseFrame[] = [];
  const parser = createSseParser((frame) => frames.push(frame));
  return { frames, parser };
};

describe('createSseParser', () => {
  it('emits a frame whose lines are split across chunks', () => {
    const { frames, parser } = collect();

    parser.push('event: mess');
    parser.push('age\nid: 7\ndata: {"seq":');
    parser.push('41}\n\n');

    expect(frames).toEqual([{ event: 'message', id: '7', data: '{"seq":41}' }]);
  });

  it('accepts CRLF separators, including a break between \\r and \\n', () => {
    const { frames, parser } = collect();

    parser.push('event: message\r\ndata: one\r');
    parser.push('\n\r\n');

    expect(frames).toEqual([{ event: 'message', data: 'one' }]);
  });

  it('joins repeated data lines with a newline', () => {
    const { frames, parser } = collect();

    parser.push('data: first\ndata: second\ndata: third\n\n');

    expect(frames).toEqual([{ data: 'first\nsecond\nthird' }]);
  });

  it('ignores a comment-only ping and keeps parsing the next frame', () => {
    const { frames, parser } = collect();

    parser.push(': ping\n\n');
    parser.push('data: after\n\n');

    expect(frames).toEqual([{ data: 'after' }]);
  });

  it('ignores unknown fields and a bare retry', () => {
    const { frames, parser } = collect();

    parser.push('event: message\nretry: 500\nfoo: bar\ndata: x\n\n');
    parser.push('retry: 1000\n\n');

    expect(frames).toEqual([{ event: 'message', data: 'x' }]);
  });

  it('lets the last event/id win and dispatches several frames per chunk', () => {
    const { frames, parser } = collect();

    parser.push('event: a\nevent: b\nid: 1\nid: 2\ndata: x\n\ndata: y\n\n');

    expect(frames).toEqual([{ event: 'b', id: '2', data: 'x' }, { data: 'y' }]);
  });

  it('buffers an incomplete trailing line until the next push', () => {
    const { frames, parser } = collect();

    parser.push('data: partial');
    expect(frames).toEqual([]);

    parser.push(' end\n\n');
    expect(frames).toEqual([{ data: 'partial end' }]);
  });
});
