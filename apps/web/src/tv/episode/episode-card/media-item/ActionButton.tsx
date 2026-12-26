import type { CSSProperties, ReactElement, ReactNode } from 'react';

/**
 * The generic action button (layer 1): one place for the button frame every media-item corner shares —
 * `type="button"`, `tabIndex=-1`, stop-propagation, `aria-*`/`data-*` wiring, the icon and the
 * optional decoration (a spinning ring or a determinate progress arc). It paints; it never decides
 * which verb exists (`actionsFor` does) and never owns the handler's meaning.
 */

export type ActionTone = 'default' | 'danger';

export type ActionDecoration =
  | { kind: 'none' }
  | { kind: 'spinner'; className: string }
  | { kind: 'progress'; className: string; percent: number };

export interface ActionButtonProps {
  className: string;
  ariaLabel: string;
  title?: string;
  onPress: (() => void) | undefined;
  icon: ReactNode;
  decoration?: ActionDecoration | ReactNode;
  disabled?: boolean;
  /** aria-busy value as rendered (`"true"`, `"false"`, or omitted). */
  ariaBusy?: 'true' | 'false';
  /** Extra data attributes (the `data-` prefix included), spread onto the button. */
  data: Record<string, string | undefined>;
  style?: CSSProperties;
}

/** A boolean as the `data-*`/`aria-*` value the sheet and the tests read. */
export const flag = (value: boolean): 'true' | undefined => (value ? 'true' : undefined);

function renderDecoration(decoration: ActionDecoration | ReactNode | undefined): ReactNode {
  if (decoration === undefined) return null;
  if (typeof decoration !== 'object' || decoration === null || !('kind' in decoration)) {
    return decoration as ReactNode;
  }
  const d = decoration as ActionDecoration;
  if (d.kind === 'none') return null;
  return <span className={d.className} aria-hidden="true" />;
}

/** Layer 1 base button. */
export function ActionButton({
  className,
  ariaLabel,
  title,
  onPress,
  icon,
  decoration,
  disabled,
  ariaBusy,
  data,
  style,
}: ActionButtonProps): ReactElement {
  return (
    <button
      type="button"
      className={className}
      {...data}
      style={style}
      disabled={disabled}
      aria-busy={ariaBusy}
      tabIndex={-1}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onPress?.();
      }}
      {...{ title, 'aria-label': ariaLabel }}
    >
      {icon}
      {renderDecoration(decoration)}
    </button>
  );
}

/** Layer 2 preset: default/accent tone. */
export function ButtonDefault(
  props: Omit<ActionButtonProps, 'className'> & { className: string },
): ReactElement {
  return <ActionButton {...props} data={{ 'data-tone': 'default', ...props.data }} />;
}

/** Layer 2 preset: danger tone. */
export function ButtonDanger(
  props: Omit<ActionButtonProps, 'className'> & { className: string },
): ReactElement {
  return <ActionButton {...props} data={{ 'data-tone': 'danger', ...props.data }} />;
}
