import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DeliveryVerifier } from '../src/delivery-verifier.js';
import { EventHubModule } from '../src/event-hub.module.js';
import { DEFAULT_HUB_URL, resolveEventHubOptions } from '../src/options.js';
import { rawBodyOptions } from '../src/raw-body.js';
import { EVENT_HUB_CLIENT, EVENT_HUB_OPTIONS, EVENT_PUBLISHER } from '../src/tokens.js';

const providerTokens = (module: ReturnType<typeof EventHubModule.forRoot>): unknown[] =>
  module.providers?.map((provider) => ('provide' in provider ? provider.provide : provider)) ?? [];

describe('resolveEventHubOptions', () => {
  it('prefers the forRoot argument, then APP_CONFIG, then the environment', () => {
    const resolved = resolveEventHubOptions(
      { hubUrl: 'http://explicit:1' },
      { hubUrl: 'http://app-config:2', hubSubscriberSecret: 'app-secret' },
      { HUB_URL: 'http://env:3', HUB_SUBSCRIBER_SECRET: 'env-secret' },
    );

    expect(resolved.hubUrl).toBe('http://explicit:1');
    expect(resolved.subscriberSecret).toBe('app-secret');
  });

  it('works before T1.3: falls back to the environment', () => {
    const resolved = resolveEventHubOptions({}, undefined, {
      HUB_URL: 'http://env:3',
      HUB_SUBSCRIBER_SECRET: 'env-secret',
    });

    expect(resolved.hubUrl).toBe('http://env:3');
    expect(resolved.subscriberSecret).toBe('env-secret');
  });

  it('uses the contract default and an empty secret when nothing is configured', () => {
    const resolved = resolveEventHubOptions({}, undefined, {});

    expect(resolved.hubUrl).toBe(DEFAULT_HUB_URL);
    expect(resolved.subscriberSecret).toBe('');
    expect(resolved.strict).toBe(false);
  });

  it('normalises trailing slashes and reads strict from the environment', () => {
    const resolved = resolveEventHubOptions({ hubUrl: 'http://hub.local:8095///' }, undefined, {
      HUB_STRICT: 'true',
    });

    expect(resolved.hubUrl).toBe('http://hub.local:8095');
    expect(resolved.strict).toBe(true);
  });
});

describe('EventHubModule.forRoot', () => {
  it('is global and exports the publisher, the port and the verifier', () => {
    const dynamic = EventHubModule.forRoot({ hubUrl: 'http://hub.test' });

    expect(dynamic.global).toBe(true);
    expect(dynamic.module).toBe(EventHubModule);
    expect(dynamic.exports).toEqual(expect.arrayContaining([EVENT_PUBLISHER, DeliveryVerifier]));
    expect(providerTokens(dynamic)).toEqual(
      expect.arrayContaining([EVENT_HUB_OPTIONS, EVENT_HUB_CLIENT, EVENT_PUBLISHER]),
    );
  });

  it('exposes the raw body option the api bootstraps into NestFactory.create', () => {
    expect(rawBodyOptions).toEqual({ rawBody: true });
  });
});

describe('DeliveryVerifier', () => {
  it('logs exactly one warning when verification is disabled', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const verifier = new DeliveryVerifier(resolveEventHubOptions({ subscriberSecret: '' }));

    expect(verifier.enabled).toBe(false);
    expect(verifier.verify(undefined, undefined)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('verification is disabled');
    warn.mockRestore();
  });

  it('enforces signatures when a secret is configured', () => {
    const verifier = new DeliveryVerifier(resolveEventHubOptions({ subscriberSecret: 'secret' }));

    expect(verifier.enabled).toBe(true);
    expect(verifier.verify('body', undefined)).toBe(false);
  });
});
