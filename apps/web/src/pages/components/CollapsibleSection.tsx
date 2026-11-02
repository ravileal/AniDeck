import { useId } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Card, CardBody } from '@ravileal/ui';
import { ChevronIcon } from './icons';

/**
 * One criterion as an accordion item: the header line names the group and counts what it holds, and
 * clicking it opens the rules underneath.
 *
 * The screen used to stack every criterion fully expanded, so the value tab was five cards long
 * before the first rule could be read as a list of categories (T13.8). The header is the item, the
 * rules are its content: `aria-expanded` and `aria-controls` state the same thing the chevron draws,
 * and the buttons that add or remove a criterion sit outside the toggle so nothing nests a button in
 * a button.
 *
 * The collapsed header keeps the kit's own card header markup and typography (`ui-card-header`,
 * `ui-card-title`, `ui-card-actions`) — no `ui-` class is redefined here, and the only styles are the
 * button reset that turns the header line into the click target.
 */
export interface CollapsibleSectionProps {
  /** Criterion name as the reader knows it (`Legendas`, `Resolução`, `Seeders`). */
  title: string;
  /** Counts and source badge, always visible: they describe the group while it is closed. */
  meta?: ReactNode;
  /** Explained only once open, where the rules are. */
  subtitle?: ReactNode;
  /** Add/remove controls for the whole criterion; rendered beside the toggle. */
  actions?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export function CollapsibleSection({
  title,
  meta,
  subtitle,
  actions,
  open,
  onToggle,
  children,
}: CollapsibleSectionProps): ReactElement {
  const bodyId = useId();

  return (
    <Card padding="none">
      <div
        className="ui-card-header"
        style={{ alignItems: 'center', borderBottom: open ? undefined : 'none' }}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          style={{
            display: 'flex',
            flex: '1 1 auto',
            minWidth: 0,
            alignItems: 'center',
            gap: 8,
            padding: 0,
            border: 'none',
            background: 'transparent',
            font: 'inherit',
            color: 'inherit',
            textAlign: 'left',
            cursor: 'pointer',
          }}
        >
          <ChevronIcon open={open} />
          <span className="ui-card-title">{title}</span>
          {/* A real space so the accessible name reads "Legendas 5 regras", not "Legendas5 regras". */}
          {meta !== undefined && ' '}
          {meta}
        </button>
        {actions !== undefined && (
          <div className="ui-card-actions" style={{ flexWrap: 'wrap' }}>
            {actions}
          </div>
        )}
      </div>
      {open && (
        <div id={bodyId}>
          <CardBody>
            <div className="ui-section-stack">
              {subtitle !== undefined && <div className="ui-card-subtitle">{subtitle}</div>}
              {children}
            </div>
          </CardBody>
        </div>
      )}
    </Card>
  );
}
