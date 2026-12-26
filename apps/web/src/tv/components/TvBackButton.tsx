import type { ButtonHTMLAttributes, ReactElement, Ref, ReactNode } from 'react';
import { ArrowLeftIcon } from '../logs/LogsIcons';

type TvBackButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  buttonRef?: Ref<HTMLButtonElement>;
  iconClassName?: string;
  iconProps?: Record<string, string | boolean | undefined>;
  label?: ReactNode;
  labelClassName?: string;
};

export function TvBackButton({
  buttonRef,
  className = '',
  iconClassName = 'tv-back-icon',
  iconProps,
  label,
  labelClassName = 'tv-back-label',
  'aria-label': ariaLabel = 'Voltar',
  type = 'button',
  ...props
}: TvBackButtonProps): ReactElement {
  return (
    <button ref={buttonRef} type={type} className={className} aria-label={ariaLabel} {...props}>
      <span className={iconClassName} aria-hidden="true" {...iconProps}>
        <ArrowLeftIcon />
      </span>
      {label ? <span className={labelClassName}>{label}</span> : null}
    </button>
  );
}
