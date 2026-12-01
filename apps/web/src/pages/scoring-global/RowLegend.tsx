import type { ReactElement } from 'react';

/** One hint block above a card's rows naming the columns they fill, in reading order. */
export const RowLegend = ({ lines }: { lines: readonly string[] }): ReactElement => (
  <div className="ui-form-hint" style={{ padding: '0 20px 6px' }}>
    {lines.map((line) => (
      <div key={line}>{line}</div>
    ))}
  </div>
);
