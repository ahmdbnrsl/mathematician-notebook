import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import * as SelectPrimitive from '@radix-ui/react-select';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Loader2,
  X,
} from 'lucide-react';
import {
  forwardRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentPropsWithoutRef,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import './tokens.css';

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly loading?: boolean;
  readonly fullWidth?: boolean;
  readonly leadingIcon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    fullWidth = false,
    leadingIcon,
    disabled,
    className,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cx(
        'ds-btn',
        `ds-btn-${variant}`,
        size === 'sm' && 'ds-btn-sm',
        fullWidth && 'ds-btn-full',
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 size={14} className="ds-spin" aria-hidden="true" /> : leadingIcon}
      {children}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly 'aria-label': string;
  readonly tooltip?: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { tooltip, className, type = 'button', children, ...rest },
  ref,
) {
  const button = (
    <button ref={ref} type={type} className={cx('ds-icon-btn', className)} {...rest}>
      {children}
    </button>
  );
  if (!tooltip) return button;
  return <Tooltip content={tooltip}>{button}</Tooltip>;
});

/** Local reviewed 4-color Google "G" mark aligned with Google Sign-In branding guidelines. */
export function GoogleGLogo({ size = 18 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export interface GoogleSignInButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly label?: string;
  readonly loading?: boolean;
  readonly fullWidth?: boolean;
}

export const GoogleSignInButton = forwardRef<HTMLButtonElement, GoogleSignInButtonProps>(
  function GoogleSignInButton(
    {
      label = 'Continue with Google',
      loading = false,
      fullWidth = false,
      disabled,
      className,
      ...rest
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled || loading}
        className={cx('ds-google-btn', fullWidth && 'ds-google-btn-full', className)}
        {...rest}
      >
        {loading ? (
          <Loader2 size={16} className="ds-spin" aria-hidden="true" />
        ) : (
          <GoogleGLogo size={18} />
        )}
        <span>{label}</span>
      </button>
    );
  },
);

export const SIGMATH_BRAND_ASSET_PATH = '/brand/sigmath-mark.webp' as const;
export const SIGMATH_BRAND_NATURAL_WIDTH = 1227 as const;
export const SIGMATH_BRAND_NATURAL_HEIGHT = 966 as const;

/**
 * Authoritative Sigmath Notebook brand mark using the exact owner-supplied
 * sigma/open-notebook artwork (`1227x966`, transparent WebP) without redrawing
 * or altering proportions.
 */
export function SigmathBrandMark({
  size = 24,
  decorative = true,
  alt = 'Sigmath Notebook',
  className,
}: {
  readonly size?: number;
  readonly decorative?: boolean;
  readonly alt?: string;
  readonly className?: string;
}) {
  const width = Math.round(
    (size * SIGMATH_BRAND_NATURAL_WIDTH) / SIGMATH_BRAND_NATURAL_HEIGHT,
  );
  return (
    <img
      src={SIGMATH_BRAND_ASSET_PATH}
      alt={decorative ? '' : alt}
      aria-hidden={decorative ? 'true' : undefined}
      width={width}
      height={size}
      decoding="async"
      className={cx('ds-brand-mark', className)}
    />
  );
}

/** @deprecated Legacy provisional geometric mark retained only for compatibility; use `SigmathBrandMark`. */
export function ProvisionalBrandMark({ size = 22 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M8.5 7.5H15.5L11.2 12L15.5 16.5H8.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly hideLabel?: boolean;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { id, label, hint, error, hideLabel = false, className, ...rest },
  ref,
) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cx('ds-field', className)}>
      <label htmlFor={id} className={hideLabel ? 'cloud-sr-only' : 'ds-label'}>
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        className="ds-input"
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
        {...rest}
      />
      {error ? (
        <p id={errorId} className="ds-field-error" role="alert">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p id={hintId} className="ds-field-hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  readonly id?: string;
  readonly label?: string;
  readonly wrapperClassName?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { id, label, wrapperClassName, className, children, ...rest },
  ref,
) {
  const control = (
    <div className={cx('ds-select-wrap', wrapperClassName)}>
      <select ref={ref} id={id} className={cx('ds-select', className)} {...rest}>
        {children}
      </select>
      <span className="ds-select-chevron" aria-hidden="true">
        <ChevronDown size={14} />
      </span>
    </div>
  );

  if (!label) return control;
  return (
    <div className="ds-field">
      <label htmlFor={id} className="ds-label">
        {label}
      </label>
      {control}
    </div>
  );
});

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent';

export function Badge({
  tone = 'neutral',
  className,
  children,
}: {
  readonly tone?: BadgeTone;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <span className={cx('ds-badge', tone !== 'neutral' && `ds-badge-${tone}`, className)}>{children}</span>;
}

export function StatusDot({
  tone = 'neutral',
}: {
  readonly tone?: 'neutral' | 'success' | 'warning' | 'danger';
}) {
  return <span className={cx('ds-status-dot', `tone-${tone}`)} aria-hidden="true" />;
}

export function Avatar({
  name,
  email,
  src,
}: {
  readonly name?: string | null;
  readonly email?: string | null;
  readonly src?: string | null;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const safeSrc = src && src.startsWith('https://') && !imgFailed ? src : null;
  const initial = ((name ?? email ?? 'G').trim()[0] ?? 'G').toUpperCase();

  return (
    <span className="ds-avatar" aria-hidden="true">
      {safeSrc ? (
        <img
          src={safeSrc}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
        />
      ) : (
        initial
      )}
    </span>
  );
}

export function AlertBanner({
  tone = 'info',
  role,
  children,
  action,
  testId,
}: {
  readonly tone?: 'info' | 'success' | 'warning' | 'error';
  readonly role?: 'alert' | 'status';
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly testId?: string;
}) {
  const Icon =
    tone === 'error'
      ? AlertCircle
      : tone === 'success'
        ? CheckCircle2
        : tone === 'warning'
          ? AlertCircle
          : Info;

  return (
    <div
      className={cx('ds-alert', `ds-alert-${tone}`)}
      role={role}
      aria-live={role === 'status' ? 'polite' : undefined}
      aria-atomic={role ? 'true' : undefined}
      data-testid={testId}
    >
      <Icon size={15} className="ds-alert-icon" aria-hidden="true" />
      <div className="ds-alert-body">
        <div>{children}</div>
        {action}
      </div>
    </div>
  );
}

export function Disclosure({
  summary,
  defaultOpen = false,
  className,
  children,
}: {
  readonly summary: string;
  readonly defaultOpen?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <details className={cx('ds-disclosure', className)} open={defaultOpen || undefined}>
      <summary className="ds-disclosure-summary">
        <ChevronRight size={14} className="ds-disclosure-chevron" aria-hidden="true" />
        <span>{summary}</span>
      </summary>
      <div className="ds-disclosure-content">{children}</div>
    </details>
  );
}

export function DialogHeader({
  headingId,
  title,
  subtitle,
  icon,
  closeLabel,
  closeDisabled,
  onClose,
}: {
  readonly headingId: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: ReactNode;
  readonly closeLabel: string;
  readonly closeDisabled?: boolean;
  readonly onClose: () => void;
}) {
  return (
    <div className="ds-dialog-header">
      <div className="ds-dialog-title-group">
        {icon}
        <div>
          <h2 id={headingId} className="ds-dialog-title">
            {title}
          </h2>
          {subtitle ? <p className="ds-dialog-subtitle">{subtitle}</p> : null}
        </div>
      </div>
      <IconButton aria-label={closeLabel} disabled={closeDisabled} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="ds-empty">
      {icon ? <span className="ds-empty-icon">{icon}</span> : null}
      <p className="ds-empty-title">{title}</p>
      <p className="ds-empty-desc">{description}</p>
      {action}
    </div>
  );
}

export function Separator() {
  return <hr className="ds-separator" />;
}

export function Spinner({ size = 14 }: { readonly size?: number }) {
  return <Loader2 size={size} className="ds-spin" aria-hidden="true" />;
}

/* ---------- Radix DropdownMenu ---------- */
export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  align = 'end',
  ...rest
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        sideOffset={sideOffset}
        align={align}
        className={cx('ds-menu-content', className)}
        {...rest}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  ...rest
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item>) {
  return <DropdownMenuPrimitive.Item className={cx('ds-menu-item', className)} {...rest} />;
}

export function DropdownMenuLabel({
  className,
  ...rest
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label>) {
  return <DropdownMenuPrimitive.Label className={cx('ds-menu-label', className)} {...rest} />;
}

export function DropdownMenuSeparator({
  className,
  ...rest
}: ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator className={cx('ds-menu-separator', className)} {...rest} />
  );
}

export interface MenuSelectOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface MenuSelectProps {
  readonly id?: string;
  readonly label?: string;
  readonly 'aria-label'?: string;
  readonly value: string;
  readonly options: readonly MenuSelectOption[];
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly wrapperClassName?: string;
  readonly triggerClassName?: string;
  readonly portalContainer?: HTMLElement | null;
  readonly onValueChange: (value: string) => void;
}

/**
 * Accessible, design-system-styled Select built on `@radix-ui/react-select`.
 * Supports `portalContainer` so popups render inside a native `<dialog>` top-layer
 * without clipping or backdrop occlusion, while preserving full keyboard navigation,
 * ARIA combobox/listbox semantics, and trigger focus restoration.
 */
export const MenuSelect = forwardRef<HTMLButtonElement, MenuSelectProps>(function MenuSelect(
  {
    id,
    label,
    'aria-label': ariaLabel,
    value,
    options,
    disabled = false,
    placeholder,
    wrapperClassName,
    triggerClassName,
    portalContainer,
    onValueChange,
  },
  ref,
) {
  const selectedOption = options.find((opt) => opt.value === value);

  const trigger = (
    <div className={cx('ds-menu-select-wrap', wrapperClassName)}>
      <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectPrimitive.Trigger
          ref={ref}
          id={id}
          aria-label={ariaLabel}
          className={cx('ds-menu-select-trigger', triggerClassName)}
        >
          <span className="ds-menu-select-value">
            <SelectPrimitive.Value placeholder={placeholder}>
              {selectedOption?.label}
            </SelectPrimitive.Value>
          </span>
          <SelectPrimitive.Icon className="ds-menu-select-chevron" aria-hidden="true">
            <ChevronDown size={14} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal container={portalContainer ?? undefined}>
          <SelectPrimitive.Content
            className="ds-menu-select-content"
            position="popper"
            sideOffset={5}
            collisionPadding={10}
            align="start"
          >
            <SelectPrimitive.Viewport className="ds-menu-select-viewport">
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className="ds-menu-select-item"
                >
                  <SelectPrimitive.ItemIndicator className="ds-menu-select-indicator">
                    <Check size={13} aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                  <span className="ds-menu-select-item-copy">
                    <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                    {option.description ? (
                      <span className="ds-menu-select-item-desc">{option.description}</span>
                    ) : null}
                  </span>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
    </div>
  );

  if (!label) return trigger;
  return (
    <div className="ds-field">
      <label htmlFor={id} className="ds-label">
        {label}
      </label>
      {trigger}
    </div>
  );
});

/* ---------- Radix Tooltip ---------- */
export const TooltipProvider = TooltipPrimitive.Provider;

export function Tooltip({
  content,
  children,
}: {
  readonly content: string;
  readonly children: ReactNode;
}) {
  return (
    <TooltipPrimitive.Root delayDuration={250}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content sideOffset={6} className="ds-tooltip-content">
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
