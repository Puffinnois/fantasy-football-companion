import { cn } from '@/lib/utils'

/** Small controls shared by the Playoffs panels, in the Rules screen's style. */

export function Pill({
  children,
  onClick,
  tone = 'line',
  disabled,
  pressed,
  title,
  label,
  className
}: {
  children: React.ReactNode
  onClick: () => void
  tone?: 'line' | 'brand' | 'bad' | 'quiet'
  disabled?: boolean
  pressed?: boolean
  title?: string
  /** Accessible name, when the text alone does not say which thing it acts on. */
  label?: string
  className?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={title}
      className={cn(
        'flex h-[30px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 font-cond text-[13px] leading-none tracking-[0.08em] whitespace-nowrap uppercase disabled:cursor-default disabled:opacity-40',
        tone === 'line' && 'border border-line font-bold text-fg enabled:hover:border-ink',
        tone === 'quiet' && 'px-2 font-bold text-fg-2 enabled:hover:text-fg',
        tone === 'brand' && 'bg-brand font-extrabold text-on-brand enabled:hover:brightness-105',
        tone === 'bad' && 'bg-bad font-extrabold text-on-pos',
        pressed && 'border-ink bg-ink text-paper',
        className
      )}
    >
      {children}
    </button>
  )
}

export function Segmented<V extends string | number>({
  options,
  value,
  onChange,
  label,
  disabled
}: {
  options: { value: V; label: string; title?: string }[]
  value: V
  onChange: (v: V) => void
  label: string
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div role="group" aria-label={label} className="flex rounded-full border border-line p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          disabled={disabled}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-6 cursor-pointer rounded-full px-2.5 font-cond text-[13px] leading-none font-bold tracking-[0.06em] whitespace-nowrap uppercase disabled:cursor-default',
            disabled && o.value !== value && 'opacity-40',
            o.value === value ? 'bg-ink text-paper' : 'text-fg-2 enabled:hover:text-fg'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Stepper({
  value,
  onChange,
  min,
  max,
  step = 1,
  label
}: {
  value: number
  onChange: (v: number) => void
  min: number
  max: number
  step?: number
  label: string
}): React.JSX.Element {
  const btn =
    'flex size-[24px] cursor-pointer items-center justify-center rounded-full border border-line text-[14px] leading-none font-semibold text-fg hover:border-ink disabled:cursor-default disabled:opacity-35'
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <button
        type="button"
        aria-label={`Lower: ${label}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - step))}
        className={btn}
      >
        −
      </button>
      <span className="min-w-8 text-center font-cond text-[22px] leading-none font-extrabold">
        {value}
      </span>
      <button
        type="button"
        aria-label={`Higher: ${label}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + step))}
        className={btn}
      >
        +
      </button>
    </div>
  )
}

/** A label on the left, its control on the right, on a hairline. */
export function Row({
  label,
  help,
  children
}: {
  label: string
  help?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-[46px] items-center justify-between gap-3 border-b border-line py-2">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-cond text-[14.5px] leading-none font-extrabold tracking-[0.08em] uppercase">
          {label}
        </span>
        {help && <span className="text-[11.5px] leading-[1.25] text-fg-3">{help}</span>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function OnOff({
  value,
  onChange,
  label
}: {
  value: boolean
  onChange: (v: boolean) => void
  label: string
}): React.JSX.Element {
  return (
    <Segmented
      label={label}
      options={[
        { value: 'off', label: 'Off' },
        { value: 'on', label: 'On' }
      ]}
      value={value ? 'on' : 'off'}
      onChange={(v) => onChange(v === 'on')}
    />
  )
}

export const textInput =
  'h-[30px] min-w-0 rounded-[3px] border border-line bg-panel px-2 text-[13px] font-medium text-fg outline-none focus:border-ink'

export function Problems({ messages }: { messages: string[] }): React.JSX.Element | null {
  if (messages.length === 0) return null
  return (
    <ul role="alert" className="flex flex-col gap-1 text-[12px] leading-[1.3] text-bad">
      {messages.map((m) => (
        <li key={m}>{m}</li>
      ))}
    </ul>
  )
}

/** A question over the screen before something is lost (as the Rules screen asks). */
export interface Confirmation {
  text: string
  action: string
  run: () => void | Promise<void>
}

export function ConfirmStrip({
  confirm,
  busy,
  onCancel,
  onConfirm
}: {
  confirm: Confirmation
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <div
      role="alertdialog"
      aria-label={confirm.text}
      className="flex min-h-[52px] shrink-0 items-center justify-between gap-4 border-b border-line bg-bad-s px-8 py-2"
    >
      <span className="font-cond text-[18px] leading-[1.05] font-extrabold uppercase">
        {confirm.text}
      </span>
      <div className="flex gap-2">
        <Pill onClick={onCancel}>Cancel</Pill>
        <Pill tone="bad" disabled={busy} onClick={onConfirm}>
          {confirm.action}
        </Pill>
      </div>
    </div>
  )
}
