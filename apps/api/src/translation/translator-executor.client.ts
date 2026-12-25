import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { fetchWithTrace } from '../common/trace-fetch.js';

/** Timeouts of the executor calls (Task 4); the wake call waits for the hub gate. */
export const WAKE_TIMEOUT_MS = 70_000;
export const SUBMIT_TIMEOUT_MS = 10_000;
export const HEALTH_TIMEOUT_MS = 5_000;

export class TranslatorUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TranslatorUnavailableError';
  }
}

/** What the scheduler needs from the executor HTTP client; faked in scheduler specs. */
export interface TranslatorExecutorPort {
  wake(): Promise<'woken' | 'not_managed'>;
  submit(job: {
    jobId: string;
    leaseToken: string;
    path: string;
    fingerprint: string;
  }): Promise<'accepted' | 'busy'>;
  health(): Promise<boolean>;
  cues(body: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }>;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

/**
 * HTTP client of the translator executor (Task 4).
 *
 * The executor receives the job token through its own environment, so `submit` carries no
 * `X-Translation-Token`; the shared token is only compared on the inbound callback. Error messages
 * name the failed call and status, never the config object or a credential.
 */
@Injectable()
export class TranslatorExecutorClient implements TranslatorExecutorPort {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /**
   * Ask the hub to wake the ephemeral translator. A 404 means this hub has no ephemeral service
   * registered (`not_managed`), which is a valid fallback to calling the translator directly.
   */
  async wake(): Promise<'woken' | 'not_managed'> {
    const base = trimSlash(this.config.hubUrl);
    const name = encodeURIComponent(this.config.translationEphemeralName);
    const url = `${base}/ephemeral/services/${name}/wake`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'POST',
        signal: AbortSignal.timeout(WAKE_TIMEOUT_MS),
      });
      if (response.status === 200) return 'woken';
      if (response.status === 404) return 'not_managed';
      throw new TranslatorUnavailableError(`translator wake failed with HTTP ${response.status}`);
    } catch (error) {
      if (error instanceof TranslatorUnavailableError) throw error;
      throw new TranslatorUnavailableError(`translator wake failed: ${describe(error)}`);
    }
  }

  /** Submit one batch job; 202 is accepted and 409 means the executor is busy with another job. */
  async submit(job: {
    jobId: string;
    leaseToken: string;
    path: string;
    fingerprint: string;
  }): Promise<'accepted' | 'busy'> {
    const url = `${trimSlash(this.config.translatorUrl)}/jobs`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          job_id: job.jobId,
          lease_token: job.leaseToken,
          path: job.path,
          fingerprint: job.fingerprint,
        }),
        signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
      });
      if (response.status === 202) return 'accepted';
      if (response.status === 409) return 'busy';
      throw new TranslatorUnavailableError(`translator submit failed with HTTP ${response.status}`);
    } catch (error) {
      if (error instanceof TranslatorUnavailableError) throw error;
      throw new TranslatorUnavailableError(`translator submit failed: ${describe(error)}`);
    }
  }

  /** Heartbeat probe: true only for a healthy executor; any failure is `false`, never a throw. */
  async health(): Promise<boolean> {
    const url = `${trimSlash(this.config.translatorUrl)}/health`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'GET',
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      if (response.status !== 200) return false;
      const body = (await response.json()) as { status?: unknown } | null;
      return body?.status === 'ok';
    } catch {
      return false;
    }
  }

  /** Forward a live `/cues` request untouched and hand the status/body back to the caller. */
  async cues(body: unknown, timeoutMs: number): Promise<{ status: number; body: unknown }> {
    const url = `${trimSlash(this.config.translatorUrl)}/cues`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      if (text.trim() === '') return { status: response.status, body: null };
      try {
        return { status: response.status, body: JSON.parse(text) as unknown };
      } catch {
        return { status: response.status, body: text };
      }
    } catch (error) {
      if (error instanceof TranslatorUnavailableError) throw error;
      throw new TranslatorUnavailableError(`translator cues failed: ${describe(error)}`);
    }
  }
}
