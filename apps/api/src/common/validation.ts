import { ValidationPipe } from '@nestjs/common';
import type { ValidationPipeOptions } from '@nestjs/common';

/**
 * The one validation policy of the api (docs/contracts.md §HTTP conventions):
 *
 * - `whitelist` strips unknown properties, `forbidNonWhitelisted` turns them into a 400 instead of
 *   silently accepting them, and `transform` makes the handler receive the DTO instance (so
 *   `@Type(() => Number)`/`enableImplicitConversion` conversions actually land).
 * - `validateCustomDecorators` stays off; nothing in the api uses custom param decorators.
 *
 * Exported as options so the behaviour can be asserted without booting Nest (the vitest/esbuild
 * pipeline cannot emit `design:paramtypes`, so `@Body()` DTOs are not validated under test).
 */
export const VALIDATION_PIPE_OPTIONS: Readonly<ValidationPipeOptions> = Object.freeze({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

export const createValidationPipe = (): ValidationPipe =>
  new ValidationPipe(VALIDATION_PIPE_OPTIONS);
