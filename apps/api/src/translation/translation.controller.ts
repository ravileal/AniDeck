import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Options,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { TranslationScheduler } from './translation.scheduler.js';
import { isAuthorizedTranslationToken, parseTranslationCallback } from './translation.callback.js';
import { TranslatorExecutorClient } from './translator-executor.client.js';
import {
  applyTranslatorCuesCors,
  isTranslatorCuesBody,
  TRANSLATOR_CUES_TIMEOUT_MS,
} from './translator-cues.http.js';

/**
 * `POST /api/v1/events/translation-job` — the translator executor's authenticated callback
 * (Task 4). The shared `TRANSLATION_JOB_TOKEN` travels only in `X-Translation-Token` and is
 * compared timing-safe against the configured value; an empty configured token rejects every
 * request. The route never logs the token, the header or the callback body.
 *
 * `POST /api/v1/translator/cues` — live player cues forwarded through AniDeck (Task 5): the
 * scheduler records live activity (waking the translator best effort and pausing batch dispatch
 * for 2 s), then the request is forwarded with a 30 s timeout. Statuses and bodies of the
 * translator pass through intact; client failures answer 503 `model_not_loaded` so the player
 * keeps the original subtitle.
 */
@Controller()
export class TranslationController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TranslationScheduler) private readonly scheduler: TranslationScheduler,
    @Inject(TranslatorExecutorClient) private readonly executor: TranslatorExecutorClient,
  ) {}

  @Post('api/v1/events/translation-job')
  @HttpCode(200)
  async translationJob(
    @Headers('x-translation-token') token: string | string[] | undefined,
    @Body() body: unknown,
  ): Promise<{ ok: true; accepted: boolean }> {
    if (!isAuthorizedTranslationToken(this.config.translationJobToken, token)) {
      throw new UnauthorizedException({ error: 'unauthorized' });
    }
    const callback = parseTranslationCallback(body);
    const result = await this.scheduler.complete(callback);
    return { ok: true, accepted: result.accepted };
  }

  @Post('api/v1/translator/cues')
  @HttpCode(200)
  async translatorCues(@Body() body: unknown, @Res() response: Response): Promise<void> {
    applyTranslatorCuesCors(response);
    if (!isTranslatorCuesBody(body)) {
      response.status(400).json({ error: 'cues required' });
      return;
    }
    try {
      await this.scheduler.noteLiveCue(Date.now());
    } catch {
      // Live activity is best effort; a scheduler hiccup must never block the player's cues.
    }
    try {
      const result = await this.executor.cues(body, TRANSLATOR_CUES_TIMEOUT_MS);
      applyTranslatorCuesCors(response);
      if (result.body === null || result.body === undefined) {
        response.status(result.status).end();
        return;
      }
      if (typeof result.body === 'string') {
        response.status(result.status).type('application/json; charset=utf-8').send(result.body);
        return;
      }
      response.status(result.status).json(result.body);
    } catch {
      response.status(503).json({ error: 'model_not_loaded' });
    }
  }

  @Options('api/v1/translator/cues')
  @HttpCode(204)
  translatorCuesOptions(@Res() response: Response): void {
    applyTranslatorCuesCors(response);
    response.status(204).end();
  }
}
