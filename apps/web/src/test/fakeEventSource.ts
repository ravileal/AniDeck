/**
 * A minimal `EventSource` for jsdom, which ships none.
 *
 * Every screen and hook that consumes `/api/v1/queue/stream` needs the same double: a constructor
 * the code under test can reach through `EventSource.instances`, `addEventListener` in the shape
 * the platform uses, and an `emit` that dispatches a server-sent frame by name. Frames are JSON
 * bodies exactly as the api writes them (`event: <name>` + `data: <json>`).
 *
 * Test-only: nothing in the app imports this file.
 */

type Listener = (event: Event) => void;

export class FakeEventSource {
  static instances: FakeEventSource[] = [];

  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, listener: Listener): void {
    const current = this.listeners.get(name) ?? [];
    this.listeners.set(name, [...current, listener]);
  }

  close(): void {
    this.closed = true;
  }

  /** Dispatches one frame: `data` is serialised, `undefined` sends a bare event (as `error` is). */
  emit(name: string, data?: unknown): void {
    const event = { data: data === undefined ? undefined : JSON.stringify(data) };
    for (const listener of this.listeners.get(name) ?? []) {
      listener(event as unknown as Event);
    }
  }

  /** Dispatches a raw (possibly malformed) `data` payload. */
  emitRaw(name: string, data: string | undefined): void {
    const event = { data } as MessageEvent<string>;
    for (const listener of this.listeners.get(name) ?? []) {
      listener(event as unknown as Event);
    }
  }
}

/** Clears the registry; call it in `beforeEach` so each test sees only its own connections. */
export const resetFakeEventSource = (): void => {
  FakeEventSource.instances = [];
};

/** The most recently opened stream, which is what a single-effect hook or page owns. */
export const lastSource = (): FakeEventSource => {
  const source = FakeEventSource.instances[FakeEventSource.instances.length - 1];
  if (source === undefined) throw new Error('the code under test did not open an EventSource');
  return source;
};

export const sourceCount = (): number => FakeEventSource.instances.length;
