import { describe, expect, it, vi } from 'vitest';
import { showUpdateBanner, watchForUpdate } from '../web/src/swUpdate';

function fakes(controlled: boolean) {
  const listeners: Record<string, (() => void)[]> = {};
  const on = (type: string, l: () => void) => (listeners[type] ??= []).push(l);
  let updates = 0;
  const doc = { visibilityState: 'visible' as DocumentVisibilityState, addEventListener: on };
  const container = { controller: controlled ? ({} as ServiceWorker) : null, addEventListener: on };
  const reg = { update: async () => void updates++ };
  return { listeners, doc, container, reg, updates: () => updates };
}

describe('update bar trigger (reused from duka-storefront)', () => {
  it('announces once when a new worker replaces the one that controlled the page', () => {
    const f = fakes(true);
    let n = 0;
    watchForUpdate(f.container, f.reg, () => n++, f.doc);
    f.listeners.controllerchange!.forEach((l) => l());
    f.listeners.controllerchange!.forEach((l) => l());
    expect(n).toBe(1);
  });

  it('does not treat a first install as an update, and checks again when the tab is shown', () => {
    const f = fakes(false);
    let n = 0;
    watchForUpdate(f.container, f.reg, () => n++, f.doc);
    f.listeners.controllerchange!.forEach((l) => l());
    expect(n).toBe(0);
    f.listeners.visibilitychange!.forEach((l) => l());
    expect(f.updates()).toBe(1);
  });

  it('does not check for an update while the tab is hidden', () => {
    const f = fakes(true);
    f.doc.visibilityState = 'hidden';
    watchForUpdate(f.container, f.reg, () => undefined, f.doc);
    f.listeners.visibilitychange!.forEach((l) => l());
    expect(f.updates()).toBe(0);
  });
});

describe('the "new version ready" bar', () => {
  function fakeDoc() {
    type El = {
      tag: string;
      className: string;
      textContent: string;
      type: string;
      attrs: Record<string, string>;
      children: El[];
      handlers: Record<string, () => void>;
      removed: boolean;
      setAttribute(k: string, v: string): void;
      append(...c: El[]): void;
      addEventListener(t: string, h: () => void): void;
      remove(): void;
    };
    const make = (tag: string): El => ({
      tag,
      className: '',
      textContent: '',
      type: '',
      attrs: {},
      children: [],
      handlers: {},
      removed: false,
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      append(...c) {
        this.children.push(...c);
      },
      addEventListener(t, h) {
        this.handlers[t] = h;
      },
      remove() {
        this.removed = true;
      },
    });
    let bar: El | null = null;
    const doc = { body: { prepend: (e: El) => (bar = e) }, createElement: make };
    return { doc: doc as unknown as Document, bar: () => bar! };
  }

  it('is a live region that gets its message a moment later, with Reload and Not now', () => {
    vi.useFakeTimers();
    const { doc, bar } = fakeDoc();
    const reload = vi.fn();
    showUpdateBanner(doc, reload, { message: 'A new version is ready.', reload: 'Reload', later: 'Not now' });
    const [message, reloadBtn, laterBtn] = bar().children;
    expect(message!.attrs.role).toBe('status');
    expect(message!.textContent).toBe('');
    vi.advanceTimersByTime(150);
    expect(message!.textContent).toBe('A new version is ready.');
    expect(reloadBtn!.textContent).toBe('Reload');
    reloadBtn!.handlers.click!();
    expect(reload).toHaveBeenCalledOnce();
    laterBtn!.handlers.click!();
    expect(bar().removed).toBe(true);
    vi.useRealTimers();
  });
});
