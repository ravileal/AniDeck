import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsArray, IsInt, IsOptional, Min } from 'class-validator';

/**
 * Request body of `POST /api/v1/queue` (task T4.2, contracts §Endpoints).
 *
 * `releaseId` selects the persisted release; `season`/`episodes` override what the parser read
 * from the title. The validation rules below are what the global pipe enforces in production.
 * The service repeats them because the vitest/esbuild pipeline cannot emit `design:paramtypes`,
 * so decorator validation does not run inside the test suite (same note as `series.dto.ts`).
 */
export class CreateGrabDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  releaseId!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  season?: number;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  episodes?: number[];
}
