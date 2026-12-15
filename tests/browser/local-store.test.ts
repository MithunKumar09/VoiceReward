// The production IndexedDB adapter (src/lib/drafts.ts) running in real headless Chrome, with two tabs of one
// origin sharing one database. The module is transpiled in memory and served from a loopback server. No
// application server, account or microphone is involved, and nothing is written outside the temporary profile.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { launch, type Browser, type Page } from '../e2e/browser.ts';

function transpile(path: string): string {
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true }
  });
  return outputText.replace(/from '(\.\/[^']+)\.ts'/g, "from '$1.js'");
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>local store</title>
<script type="importmap">{"imports":{"idb":"/idb.js"}}</script>
<script type="module">
import * as store from '/lib/drafts.js';
const settled = promise => promise.then(value => ({ ok: true, value }), error => ({ ok: false, error: error.name }));
const view = async (owner, date) => {
  const { draft, intent } = await store.readLocalState(owner, date);
  return {
    draft: draft && { requestId: draft.requestId, consentVersion: draft.consentVersion },
    intent: intent && { requestId: intent.requestId, consentVersion: intent.consentVersion, uncertain: intent.uncertain, intendedAt: intent.intendedAt }
  };
};
const draft = (owner, date, requestId = crypto.randomUUID()) => ({
  schemaVersion: 1, owner, date, challengeId: 3, requestId, languageCode: 'en',
  blob: new Blob([new Uint8Array([26, 69, 223, 163])], { type: 'audio/webm' }), mimeType: 'audio/webm;codecs=opus',
  byteCount: 4, recordedMs: 12000, consentVersion: null, createdAt: new Date().toISOString()
});
const raw = (name, mode, act) => new Promise((resolve, reject) => {
  const open = indexedDB.open('voicereward');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction(name, mode);
    const request = act(tx.objectStore(name));
    tx.oncomplete = () => { open.result.close(); resolve(request.result); };
    tx.onerror = () => { open.result.close(); reject(tx.error); };
  };
});
// Both tabs wait on this channel, so their operations start within one event dispatch of each other.
const arm = operation => {
  window.armed = new Promise(ready => {
    const channel = new BroadcastChannel('go');
    window.armedReady = true;
    channel.onmessage = () => { channel.close(); ready(settled(operation())); };
  });
};
const fire = () => { const channel = new BroadcastChannel('go'); channel.postMessage(1); channel.close(); };
Object.assign(window, { store, settled, view, draft, raw, arm, fire });
await store.readLocalState('warm', '2026-01-01'); // open the connection before any race
window.ready = true;
</script>`;

let server: Server | undefined;
let browser: Browser | undefined;
let a: Page;
let b: Page;

before(async () => {
  const files = new Map<string, [string, string]>([
    ['/', ['text/html', PAGE]],
    ['/idb.js', ['text/javascript', readFileSync('node_modules/idb/build/index.js', 'utf8')]],
    ['/lib/drafts.js', ['text/javascript', transpile('src/lib/drafts.ts')]],
    ['/lib/contracts.js', ['text/javascript', transpile('src/lib/contracts.ts')]]
  ]);
  const started = createServer((request, response) => {
    const file = files.get(request.url ?? '');
    response.writeHead(file ? 200 : 404, { 'content-type': file?.[0] ?? 'text/plain', 'cache-control': 'no-store' });
    response.end(file?.[1] ?? '');
  });
  server = started;
  await new Promise<void>(resolve => { started.listen(0, '127.0.0.1', resolve); });
  const address = started.address();
  if (address === null || typeof address === 'string') throw new Error('No loopback address');
  const origin = `http://127.0.0.1:${String(address.port)}/`;
  browser = await launch();
  a = browser.page;
  await a.cdp.send('Page.navigate', { url: origin });
  await a.waitFor('adapter loaded in tab A', 'window.ready === true');
  b = await browser.newPage(origin);
  await b.waitFor('adapter loaded in tab B', 'window.ready === true');
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => { if (server) server.close(resolve); else resolve(undefined); });
});

interface Settled<T = unknown> { ok: boolean; value?: T; error?: string }
interface View {
  draft: { requestId: string; consentVersion: string | null } | null;
  intent: { requestId: string; consentVersion: string; uncertain: boolean; intendedAt: string } | null;
}

const id = () => crypto.randomUUID();
const js = (value: unknown) => JSON.stringify(value);
const run = <T = unknown>(page: Page, body: string) => page.eval<Settled<T>>(`settled((async () => { ${body} })())`);
const view = (page: Page, owner: string, date: string) => page.eval<View>(`view(${js(owner)}, ${js(date)})`);

/** Starts `bodyA` in tab A and `bodyB` in tab B together and returns both settled outcomes. */
async function race<T = unknown>(bodyA: string, bodyB: string): Promise<[Settled<T>, Settled<T>]> {
  for (const [page, body] of [[a, bodyA], [b, bodyB]] as const) {
    await page.eval(`window.armedReady = false; arm(async () => { ${body} }); true`);
    await page.waitFor('race armed', 'window.armedReady === true');
  }
  await a.eval('fire(); true');
  return Promise.all([a.eval<Settled<T>>('window.armed'), b.eval<Settled<T>>('window.armed')]);
}

const DATE = '2026-12-15';

test('AMT-01: commit binds consent and creates the intent in one step; idempotent for the same UUID; durable across reload', async () => {
  const owner = id();
  const request = id();
  assert.equal((await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(request)}), null)`)).ok, true);
  const first = await run<{ intendedAt: string }>(a, `return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1')`);
  const again = await run<{ intendedAt: string }>(b, `return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1')`);
  assert.equal(again.value?.intendedAt, first.value?.intendedAt, 'the same intent is returned, not recreated');
  assert.deepEqual(await run(a, `return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v2')`), { ok: false, error: 'LocalConflictError' });
  await a.reload();
  await a.waitFor('adapter reloaded', 'window.ready === true');
  const state = await view(a, owner, DATE);
  assert.deepEqual(state.draft, { requestId: request, consentVersion: 'v1' });
  assert.deepEqual(state.intent && [state.intent.requestId, state.intent.consentVersion, state.intent.uncertain], [request, 'v1', false]);
});

test('AMT-04: a failure after writes inside the shared transaction commits nothing to either store', async () => {
  const owner = id();
  const request = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(request)}), null)`);
  const injected = await run(a, `await store.localTransaction(${js(owner)}, ${js(DATE)}, 'probe', async (tx, state) => {
    await tx.objectStore('drafts').put({ ...state.draft, consentVersion: 'v1' });
    await tx.objectStore('submission_intents').put({ owner: ${js(owner)}, date: ${js(DATE)}, requestId: ${js(request)},
      consentVersion: 'v1', uncertain: false, intendedAt: new Date().toISOString() });
    throw new TypeError('injected failure after both writes');
  })`);
  assert.deepEqual(injected, { ok: false, error: 'TypeError' });
  assert.deepEqual(await view(a, owner, DATE), { draft: { requestId: request, consentVersion: null }, intent: null });
  assert.deepEqual(await run(a, `return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(id())}, 'v1')`), { ok: false, error: 'LocalConflictError' });
  assert.deepEqual(await view(a, owner, DATE), { draft: { requestId: request, consentVersion: null }, intent: null });
});

test('RC04: two tabs saving a first recording for one date: exactly one is stored, the other is refused', async () => {
  const owner = id();
  const [ra, rb] = [id(), id()];
  const outcomes = await race(`await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(ra)}), null)`,
    `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(rb)}), null)`);
  assert.deepEqual(outcomes.map(outcome => outcome.ok).sort(), [false, true]);
  assert.equal(outcomes.find(outcome => !outcome.ok)?.error, 'LocalConflictError');
  const winner = outcomes[0].ok ? ra : rb;
  assert.equal((await view(b, owner, DATE)).draft?.requestId, winner);
});

test('RC07: concurrent commits of one draft yield one intent; differing consent yields one winner bound to the draft', async () => {
  const owner = id();
  const request = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(request)}), null)`);
  const same = await race<{ intendedAt: string }>(`return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1')`,
    `return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1')`);
  assert.deepEqual(same.map(outcome => outcome.ok), [true, true]);
  assert.equal(same[0].value?.intendedAt, same[1].value?.intendedAt);

  const other = id();
  const otherRequest = id();
  await run(a, `await store.saveDraft(draft(${js(other)}, ${js(DATE)}, ${js(otherRequest)}), null)`);
  const differing = await race(`return store.commitIntent(${js(other)}, ${js(DATE)}, ${js(otherRequest)}, 'v1')`,
    `return store.commitIntent(${js(other)}, ${js(DATE)}, ${js(otherRequest)}, 'v2')`);
  assert.deepEqual(differing.map(outcome => outcome.ok).sort(), [false, true]);
  const state = await view(a, other, DATE);
  assert.equal(state.intent?.consentVersion, differing[0].ok ? 'v1' : 'v2');
  assert.equal(state.draft?.consentVersion, state.intent.consentVersion, 'draft consent matches the committed intent');
});

test('re-recording in one tab while the other commits: the intent always names the stored bytes', async () => {
  for (let round = 0; round < 5; round++) {
    const owner = id();
    const [first, second] = [id(), id()];
    await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(first)}), null)`);
    const [commit, rerecord] = await race(`return store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(first)}, 'v1')`,
      `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(second)}), ${js(first)})`);
    assert.equal(commit.ok !== rerecord.ok, true, 'exactly one operation wins');
    const state = await view(a, owner, DATE);
    if (state.intent) {
      assert.deepEqual(state.draft, { requestId: state.intent.requestId, consentVersion: state.intent.consentVersion });
    } else {
      assert.deepEqual(state.draft, { requestId: second, consentVersion: null });
    }
  }
});

test('RC02: uncertainty is monotonic; an uncertain intent cannot be released, discarded or replaced', async () => {
  const owner = id();
  const request = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(request)}), null);
    await store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1');`);
  const marks = await race(`await store.markUncertain(${js(owner)}, ${js(DATE)}, ${js(request)})`,
    `await store.markUncertain(${js(owner)}, ${js(DATE)}, ${js(request)})`);
  assert.deepEqual(marks.map(outcome => outcome.ok), [true, true]);
  assert.deepEqual(await run(a, `await store.releaseIntent(${js(owner)}, ${js(DATE)}, ${js(request)})`), { ok: false, error: 'LocalConflictError' });
  assert.deepEqual(await run(a, `await store.discardDraft(${js(owner)}, ${js(DATE)}, ${js(request)})`), { ok: false, error: 'LocalConflictError' });
  assert.deepEqual(await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}), ${js(request)})`), { ok: false, error: 'LocalConflictError' });
  const state = await view(b, owner, DATE);
  assert.equal(state.intent?.uncertain, true);
  assert.equal(state.draft?.requestId, request);

  // Before any uncertainty, a definitive rejection may release the intent and keep the draft for review.
  const clean = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, '2026-12-14', ${js(clean)}), null);
    await store.commitIntent(${js(owner)}, '2026-12-14', ${js(clean)}, 'v1');
    await store.releaseIntent(${js(owner)}, '2026-12-14', ${js(clean)});`);
  assert.deepEqual(await view(a, owner, '2026-12-14'), { draft: { requestId: clean, consentVersion: null }, intent: null },
    'consent is unbound and asked again');
});

test('removing the local copy during uncertainty keeps the intent; settlement removes only the settled UUID', async () => {
  const owner = id();
  const request = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(request)}), null);
    await store.commitIntent(${js(owner)}, ${js(DATE)}, ${js(request)}, 'v1');
    await store.markUncertain(${js(owner)}, ${js(DATE)}, ${js(request)});`);
  assert.deepEqual(await run(a, `await store.discardLocalCopy(${js(owner)}, ${js(DATE)}, ${js(id())})`), { ok: false, error: 'LocalConflictError' });
  assert.equal((await run(a, `await store.discardLocalCopy(${js(owner)}, ${js(DATE)}, ${js(request)})`)).ok, true);
  assert.equal((await run(b, `await store.discardLocalCopy(${js(owner)}, ${js(DATE)}, ${js(request)})`)).ok, true, 'repeatable');
  const kept = await view(b, owner, DATE);
  assert.equal(kept.draft, null);
  assert.deepEqual(kept.intent && [kept.intent.requestId, kept.intent.uncertain], [request, true]);
  assert.equal((await run(a, `await store.settle(${js(owner)}, ${js(DATE)}, ${js(request)})`)).ok, true);
  assert.deepEqual(await view(a, owner, DATE), { draft: null, intent: null });

  // A late settlement for an older UUID never removes a newer recording.
  const newer = id();
  await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(newer)}), null);
    await store.settle(${js(owner)}, ${js(DATE)}, ${js(request)});`);
  assert.deepEqual(await view(b, owner, DATE), { draft: { requestId: newer, consentVersion: null }, intent: null });
});

test('an unreadable record is refused: never treated as absent and never overwritten', async () => {
  const owner = id();
  await a.eval(`raw('drafts', 'readwrite', store => store.put({ ...draft(${js(owner)}, ${js(DATE)}), schemaVersion: 99 }))`);
  assert.deepEqual(await view(a, owner, DATE), { draft: null, intent: null }, 'not offered for review or upload');
  assert.deepEqual(await run(a, `await store.saveDraft(draft(${js(owner)}, ${js(DATE)}), null)`), { ok: false, error: 'LocalConflictError' });
  assert.equal(await a.eval<number>(`raw('drafts', 'readonly', store => store.get([${js(owner)}, ${js(DATE)}])).then(record => record.schemaVersion)`), 99);

  const other = id();
  const request = id();
  await run(a, `await store.saveDraft(draft(${js(other)}, ${js(DATE)}, ${js(request)}), null);`);
  await a.eval(`raw('submission_intents', 'readwrite', store => store.put({ owner: ${js(other)}, date: ${js(DATE)}, requestId: ${js(request)},
    consentVersion: 'v1', uncertain: 'maybe', intendedAt: '' }))`);
  assert.deepEqual(await run(a, `await store.discardDraft(${js(other)}, ${js(DATE)}, ${js(request)})`), { ok: false, error: 'LocalConflictError' });
  assert.deepEqual(await run(a, `await store.settle(${js(other)}, ${js(DATE)}, ${js(request)})`), { ok: false, error: 'LocalConflictError' });
});

test('owner isolation; old unsent drafts are listed as stale and old intents as pending reconciliation', async () => {
  const [owner, stranger] = [id(), id()];
  const [old, pending, current] = [id(), id(), id()];
  await run(a, `await store.saveDraft(draft(${js(owner)}, '2026-12-12', ${js(old)}), null);
    await store.saveDraft(draft(${js(owner)}, '2026-12-13', ${js(pending)}), null);
    await store.commitIntent(${js(owner)}, '2026-12-13', ${js(pending)}, 'v1');
    await store.saveDraft(draft(${js(owner)}, ${js(DATE)}, ${js(current)}), null);`);
  const stale = await run<{ requestId: string }[]>(b, `return store.readStaleDrafts(${js(owner)}, ${js(DATE)})`);
  assert.deepEqual(stale.value?.map(item => item.requestId), [old]);
  const others = await run<{ requestId: string }[]>(b, `return store.readOtherIntents(${js(owner)}, ${js(DATE)})`);
  assert.deepEqual(others.value?.map(item => item.requestId), [pending]);

  assert.deepEqual(await view(b, stranger, DATE), { draft: null, intent: null });
  assert.deepEqual((await run(b, `return store.readStaleDrafts(${js(stranger)}, ${js(DATE)})`)).value, []);
  assert.deepEqual((await run(b, `return store.readOtherIntents(${js(stranger)}, ${js(DATE)})`)).value, []);
  assert.deepEqual(await run(b, `await store.discardDraft(${js(stranger)}, ${js(DATE)}, ${js(current)})`), { ok: false, error: 'LocalConflictError' });
  assert.equal((await view(a, owner, DATE)).draft?.requestId, current, 'another account cannot remove it');

  assert.equal((await run(a, `await store.discardDraft(${js(owner)}, '2026-12-12', ${js(old)})`)).ok, true);
  assert.deepEqual((await run(a, `return store.readStaleDrafts(${js(owner)}, ${js(DATE)})`)).value, []);
});
