/**
 * The instant every TV contract is measured at: 12:00 in São Paulo on the day the fixtures were
 * captured.
 *
 * It is the same instant `tests/visual` pins the screenshots to and the same one the arrow suite
 * uses (`FIXED_NOW` in `../harness.ts`), restated here because the interaction suites need it as a
 * value: the season tabs name a cour, and "which cour is current" is a fact about this date only.
 * A calendar-driven screen measured at the wall clock would open a different cour in three months
 * and the graph would diverge with nothing having changed.
 */
export const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');
