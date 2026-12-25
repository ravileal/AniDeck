import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { TranslationScheduler } from './translation.scheduler.js';
import { isAuthorizedTranslationToken, parseTranslationCallback } from './translation.callback.js';

/**
 * `POST /api/v1/events/translation-job` — the translator executor's authenticated callback
 * (Task 4). The shared `TRANSLATION_JOB_TOKEN` travels only in `X-Translation-Token` and is
 * compared timing-safe against the configured value; an empty configured token rejects every
 * request. The route never logs the token, the header or the callback body.
 */
@Controller('api/v1/events')
export class TranslationController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TranslationScheduler) private readonly scheduler: TranslationScheduler,
  ) {}

  @Post('translation-job')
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
}
