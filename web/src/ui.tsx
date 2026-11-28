import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { qrMatrix, qrPath } from '../../shared/qr';
import { ApiError } from './api';
import { kes } from './format';
import { go } from './router';
import { copyText } from './share';
import { t } from './strings';

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.code === 'offline' ? t.errors.offline : e.message;
  return t.errors.generic;
}

export function useInterval(fn: () => void, ms: number | null): void {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (ms === null) return;
    const id = setInterval(() => saved.current(), ms);
    return () => clearInterval(id);
  }, [ms]);
}

export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useInterval(() => setNow(Date.now()), ms);
  return now;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on);
    addEventListener('offline', off);
    return () => {
      removeEventListener('online', on);
      removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** True while the page is in the foreground. Polling pauses when it is not. */
export function useVisible(): boolean {
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

/** A link that changes the page without a reload, and still works as a normal link (new tab, copy address). */
export function A(props: {
  href: string;
  class?: string;
  children: ComponentChildren;
  'aria-label'?: string;
  'aria-current'?: 'page';
}) {
  return (
    <a
      href={props.href}
      class={props.class}
      aria-label={props['aria-label']}
      aria-current={props['aria-current']}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(props.href);
      }}
    >
      {props.children}
    </a>
  );
}

export function Money(props: { value: number; size?: 'xl' | 'lg' | 'md' }) {
  return (
    <span class={`money money-${props.size ?? 'md'}`}>
      <span class="cur">KES</span> {new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 }).format(props.value)}
    </span>
  );
}

export function ErrorNote(props: { error: string | null; id?: string }) {
  return (
    <p class="error" role="alert" id={props.id} hidden={!props.error}>
      {props.error ?? ''}
    </p>
  );
}

/** A labelled field with its hint and error tied to the input, so a screen reader reads all three. */
export function Field(props: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  optional?: boolean;
  children: (aria: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean;
  }) => ComponentChildren;
}) {
  const hintId = `${props.id}-hint`;
  const errId = `${props.id}-err`;
  const described = [props.hint ? hintId : null, props.error ? errId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div class={`field${props.error ? ' field-bad' : ''}`}>
      <label for={props.id}>
        {props.label}
        {props.optional && <span class="opt"> ({t.common.optional})</span>}
      </label>
      {props.hint && (
        <p class="hint" id={hintId}>
          {props.hint}
        </p>
      )}
      {props.children({ id: props.id, 'aria-describedby': described, 'aria-invalid': Boolean(props.error) })}
      {props.error && (
        <p class="error" id={errId} role="alert">
          {props.error}
        </p>
      )}
    </div>
  );
}

/** A modal confirm built on <dialog>, which traps focus, closes on Escape and returns focus to the opener. */
export function Confirm(props: {
  open: boolean;
  title: string;
  children?: ComponentChildren;
  yes: string;
  no: string;
  danger?: boolean;
  busy?: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) {
      opener.current = document.activeElement;
      d.showModal();
    }
    if (!props.open && d.open) {
      d.close();
      (opener.current as HTMLElement | null)?.focus?.();
    }
  }, [props.open]);
  return (
    <dialog
      ref={ref}
      class="dialog"
      aria-labelledby="dialog-title"
      onCancel={(e) => (e.preventDefault(), props.onNo())}
    >
      <h2 id="dialog-title">{props.title}</h2>
      {props.children}
      <div class="row">
        <button type="button" class="btn btn-quiet" onClick={props.onNo} disabled={props.busy}>
          {props.no}
        </button>
        <button
          type="button"
          class={props.danger ? 'btn btn-danger' : 'btn btn-primary'}
          onClick={props.onYes}
          disabled={props.busy}
        >
          {props.yes}
        </button>
      </div>
    </dialog>
  );
}

/** A status word with a shape, so colour is never the only signal. */
export function StatusMark(props: { kind: 'ok' | 'wait' | 'bad' | 'warn' | 'off'; children: ComponentChildren }) {
  const shape = { ok: '✓', wait: '…', bad: '×', warn: '!', off: '–' }[props.kind];
  return (
    <span class={`mark mark-${props.kind}`}>
      <span class="mark-shape" aria-hidden="true">
        {shape}
      </span>
      {props.children}
    </span>
  );
}

export function QrCode(props: { text: string; label: string; size?: number }) {
  const { d, size } = qrPath(qrMatrix(props.text));
  return (
    <svg
      class="qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={props.label}
      width={props.size ?? 220}
      height={props.size ?? 220}
      shape-rendering="crispEdges"
    >
      <rect width={size} height={size} class="qr-bg" />
      <path d={d} class="qr-fg" />
    </svg>
  );
}

export function CopyButton(props: { text: string; label: string; done: string; failed: string; class?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const id = setTimeout(() => setState('idle'), 2500);
    return () => clearTimeout(id);
  }, [state]);
  return (
    <>
      <button
        type="button"
        class={props.class ?? 'btn btn-secondary'}
        onClick={async () => setState((await copyText(props.text)) ? 'done' : 'failed')}
      >
        {props.label}
      </button>
      <span class="sr-only" role="status">
        {state === 'done' ? props.done : state === 'failed' ? props.failed : ''}
      </span>
      {state === 'done' && (
        <span class="copied" aria-hidden="true">
          {props.done}
        </span>
      )}
      {state === 'failed' && <span class="error">{props.failed}</span>}
    </>
  );
}

export function Loading() {
  return (
    <p class="muted" role="status">
      {t.states.loading}
    </p>
  );
}

export function Failed(props: { error: unknown; onRetry: () => void }) {
  return (
    <div class="notice notice-bad" role="alert">
      <p>{errorText(props.error)}</p>
      <button type="button" class="btn btn-secondary" onClick={props.onRetry}>
        {t.states.retry}
      </button>
    </div>
  );
}

export { kes };
