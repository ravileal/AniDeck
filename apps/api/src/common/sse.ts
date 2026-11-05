/**
 * Incremental Server-Sent Events parser (task T24.1).
 *
 * The api relays the hub's `GET /stream?topic=download.progress` answer to browsers, so it has to
 * read a byte stream that arrives in arbitrary chunks: a frame can be cut between the `\r` and the
 * `\n` of one separator, or across several TCP reads. Buffering one chunk and splitting on
 * `\n\n` would therefore lose or corrupt frames, so this parser keeps a partial line between calls
 * and dispatches a frame only when it sees a truly empty line.
 *
 * It implements the subset the hub speaks: `event`, `id` and repeated `data` lines, CRLF or LF
 * separators, `:` comments (the hub's keep-alive) and the `retry` field, which is ignored here
 * because the service declares its own backoff. Unknown fields are ignored rather than rejected:
 * a future hub annotation must not stop the numbers from flowing.
 */

export interface SseFrame {
  event?: string;
  id?: string;
  data: string;
}

export interface SseParser {
  push(chunk: string): void;
}

interface DraftFrame {
  event?: string;
  id?: string;
  data: string[];
}

const emptyDraft = (): DraftFrame => ({ data: [] });

export const createSseParser = (onFrame: (frame: SseFrame) => void): SseParser => {
  let pending = '';
  let draft = emptyDraft();
  /** `true` when the previous character was the `\r` of a CRLF whose `\n` has not arrived yet. */
  let afterCarriageReturn = false;

  const emit = (): void => {
    if (draft.data.length > 0) {
      const frame: SseFrame = { data: draft.data.join('\n') };
      if (draft.event !== undefined) frame.event = draft.event;
      if (draft.id !== undefined) frame.id = draft.id;
      onFrame(frame);
    }
    draft = emptyDraft();
  };

  const endLine = (): void => {
    const line = pending;
    pending = '';
    if (line === '') {
      emit();
      return;
    }
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const rawValue = colon === -1 ? '' : line.slice(colon + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;

    switch (field) {
      case 'event':
        draft.event = value;
        break;
      case 'id':
        draft.id = value;
        break;
      case 'data':
        draft.data.push(value);
        break;
      default:
        // `retry`, `: comment` and any future field: not part of the frame we forward.
        break;
    }
  };

  return {
    push(chunk: string): void {
      for (let index = 0; index < chunk.length; index += 1) {
        const character = chunk[index];
        if (afterCarriageReturn) {
          afterCarriageReturn = false;
          if (character === '\n') continue;
        }
        if (character === '\r') {
          endLine();
          afterCarriageReturn = true;
          continue;
        }
        if (character === '\n') {
          endLine();
          continue;
        }
        pending += character;
      }
    },
  };
};
