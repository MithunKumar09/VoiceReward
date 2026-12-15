// Headless Chrome driven through the DevTools Protocol, shared by the browser test suites.
// Each launch uses a fresh temporary profile that is removed on close. Only processes started here are stopped.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class Cdp {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(message.error.message));
        else waiter?.resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params ?? {});
      }
    });
  }
  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => { resolve(new Cdp(socket)); }, { once: true });
      socket.addEventListener('error', () => { reject(new Error('CDP connection failed')); }, { once: true });
    });
  }
  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.nextId;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve: value => { resolve(value as T); }, reject }); });
  }
  on(method: string, listener: (params: Record<string, unknown>) => void): void {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]);
  }
  close(): void {
    this.socket.close();
  }
}

export class Page {
  readonly cdp: Cdp;
  constructor(cdp: Cdp) {
    this.cdp = cdp;
  }
  async eval<T>(expression: string): Promise<T> {
    const result = await this.cdp.send<{ result: { value?: T }; exceptionDetails?: { text: string } }>('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error('Page evaluation failed: ' + result.exceptionDetails.text);
    return result.result.value as T;
  }
  async waitFor(description: string, expression: string, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`).catch(() => false)) return;
      await sleep(200);
    }
    const text = await this.eval<string>('document.body.innerText').catch(() => '<unavailable>');
    throw new Error(`Timed out waiting for ${description}. Page text:\n${text}`);
  }
  waitText(text: string, timeoutMs?: number): Promise<void> {
    return this.waitFor(JSON.stringify(text), `document.body.innerText.includes(${JSON.stringify(text)})`, timeoutMs);
  }
  hasText(text: string): Promise<boolean> {
    return this.eval(`document.body.innerText.includes(${JSON.stringify(text)})`);
  }
  async click(label: string): Promise<void> {
    const expression = `[...document.querySelectorAll('button')].find(b => !b.disabled && (b.textContent.trim().includes(${JSON.stringify(label)}) || b.getAttribute('aria-label') === ${JSON.stringify(label)}))`;
    await this.waitFor(`enabled button ${label}`, expression);
    await this.eval(`${expression}.click()`);
  }
  async reload(): Promise<void> {
    await this.cdp.send('Page.reload', { ignoreCache: true });
    await sleep(500);
    await this.waitFor('document ready', `document.readyState === 'complete'`);
  }
  userId(): Promise<string> {
    return this.eval(`JSON.parse(localStorage.getItem('voicereward-auth')).user.id`);
  }
  localRecordCount(): Promise<number> {
    return this.eval(`new Promise((resolve, reject) => {
      const open = indexedDB.open('voicereward');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(['drafts', 'submission_intents'], 'readonly');
        let total = 0, done = 0;
        for (const name of ['drafts', 'submission_intents']) {
          const request = tx.objectStore(name).count();
          request.onsuccess = () => { total += request.result; if (++done === 2) { open.result.close(); resolve(total); } };
        }
      };
    })`);
  }
}

export interface Browser {
  page: Page;
  /** Opens another tab in the same profile, so it shares origin storage with `page`. */
  newPage: (url: string) => Promise<Page>;
  close: () => Promise<void>;
}

export async function launch(): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'vr-e2e-chrome-'));
  const child: ChildProcess = spawn(CHROME, [
    '--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, '--window-size=430,932', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise<void>(resolve => { child.once('exit', () => { resolve(); }); });
  let port = '';
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try {
      port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]?.trim() ?? '';
    } catch {
      // not written yet
    }
  }
  if (!port) throw new Error('Chrome did not expose a DevTools port');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find(t => t.type === 'page');
  if (!target) throw new Error('No page target');
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  const extra: Cdp[] = [];
  return {
    page: new Page(cdp),
    newPage: async (url: string) => {
      const opened = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT' })).json() as { webSocketDebuggerUrl: string };
      const tab = await Cdp.connect(opened.webSocketDebuggerUrl);
      extra.push(tab);
      await tab.send('Page.enable');
      await tab.send('Runtime.enable');
      return new Page(tab);
    },
    close: async () => {
      for (const tab of extra) tab.close();
      cdp.close();
      if (child.exitCode === null) child.kill();
      await exited;
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(profile, { recursive: true, force: true });
          return;
        } catch {
          await sleep(300); // Chrome may hold profile files briefly after exit
        }
      }
    }
  };
}
