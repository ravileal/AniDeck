import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsBoolean, Min } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { VALIDATION_PIPE_OPTIONS, createValidationPipe } from '../src/common/validation.js';

/**
 * The global pipe policy is asserted here rather than through `@Body()`: the vitest/esbuild
 * pipeline cannot emit `design:paramtypes`, so a DTO parameter arrives as `Object` and class-validator
 * would skip it (see apps/api/vitest.config.ts). Driving `transform()` directly exercises the same
 * code path with the metatype the decorator would have supplied at runtime.
 */

class CreateSeriesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  anilistId!: number;

  @IsOptional()
  @IsBoolean()
  monitored?: boolean;
}

const pipe = createValidationPipe();

describe('global validation pipe', () => {
  it('declares the contract policy: whitelist, transform, forbid unknown keys', () => {
    expect(VALIDATION_PIPE_OPTIONS).toMatchObject({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
  });

  it('transforms the payload into the DTO (numbers coerced)', async () => {
    const result = (await pipe.transform(
      { anilistId: '104103', monitored: true },
      { type: 'body', metatype: CreateSeriesDto },
    )) as CreateSeriesDto;

    expect(result).toBeInstanceOf(CreateSeriesDto);
    expect(result.anilistId).toBe(104103);
    expect(result.monitored).toBe(true);
  });

  it('rejects unknown properties instead of stripping them', async () => {
    const outcome = pipe.transform(
      { anilistId: 104103, rootFolder: '/animes' },
      { type: 'body', metatype: CreateSeriesDto },
    );

    await expect(outcome).rejects.toBeInstanceOf(BadRequestException);
    await expect(outcome).rejects.toMatchObject({
      response: { message: [expect.stringContaining('rootFolder')] },
    });
  });

  it('rejects a value that fails its validator', async () => {
    await expect(
      pipe.transform({ anilistId: 'not-a-number' }, { type: 'body', metatype: CreateSeriesDto }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
