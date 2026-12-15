// Browser smoke test of the Phase 1 vertical slice through the Chrome DevTools Protocol.
// INPUT IS SIMULATED: headless Chrome with --use-fake-device-for-media-stream (a generated tone), not a person
// speaking into a physical microphone. Turnstile uses Cloudflare's always-pass test site key.
//
// Journey A: onboarding, 11 s recording, reload restores the saved draft, playback, consent, an upload that never
// reaches the server, durable-intent recovery after reload, explicit identical retry, confirmation, reload shows
// the completed state. Journey B: the server commits but the response is lost; status reconciliation confirms.
// Journey C: an identity change hides the previous account's draft; capacity fills between recording and upload,
// so the draft is kept with no reward and succeeds once a slot frees; an unsent earlier-date draft is discarded.
// Journey D: during an unresolved upload the user removes the local copy; status checks continue, no resend.
// Journey A also covers Progress, Profile deletion of uploaded audio, the language menu and the Back button.
import { launch, sleep, type Browser, type Page } from './browser.ts';
import assert from 'node:assert/strict';
import {
  deleteUsers, insertFixtureUsers, insertHistory, loadLocalEnv, removeFixtureUsers, retainedCount, sql, startServer
} from '../integration/helpers.ts';

const PORT = 3200;
const RECORD_MS = 11_200;

/** Fails POST /api/submissions either before it leaves the browser or after the server responded. */
async function interceptUploads(page: Page, stage: 'Request' | 'Response'): Promise<() => Promise<void>> {
  let intercepted = 0;
  page.cdp.on('Fetch.requestPaused', params => {
    const requestId = params.requestId as string;
    const request = params.request as { method: string };
    if (request.method === 'POST') {
      intercepted++;
      void page.cdp.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
    } else {
      void page.cdp.send('Fetch.continueRequest', { requestId });
    }
  });
  await page.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/submissions', requestStage: stage }] });
  return async () => {
    await page.cdp.send('Fetch.disable');
    if (intercepted !== 1) throw new Error(`Expected exactly one intercepted upload, saw ${String(intercepted)}`);
  };
}

async function onboardAndRecord(page: Page, origin?: string): Promise<string> {
  if (origin) {
    await page.cdp.send('Page.navigate', { url: origin + '/' });
    await page.waitText('Welcome to VoiceReward');
    await page.click('Get started'); // enabled only after the Turnstile test widget issues a token
  }
  await page.waitText('Start recording');
  for (const text of ['0 XP', '0 day', 'Level 1', 'Not completed yet']) {
    if (!(await page.hasText(text))) throw new Error('Fresh dashboard is missing ' + text);
  }
  const userId = await page.userId();
  await page.click('Start recording');
  await page.waitFor('recording to start', `document.querySelector('.rec-dot')`);
  if (!origin) await checkLayoutAndAccessibility(page, 'Record response');
  await sleep(RECORD_MS);
  await page.click('Stop recording');
  await page.waitText('Saved on this device');
  return userId;
}

function row(userId: string): string[][] {
  return sql(`select xp_amount, duration_ms, byte_count, octet_length(audio_data) from vr_private.submissions where user_id = '${userId}'`);
}

async function checkLayoutAndAccessibility(page: Page, title: string): Promise<void> {
  for (const [width, zoom] of [[320, 1], [360, 1], [390, 1], [430, 1], [1280, 1], [640, 2]] as const) {
    await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const overflow = await page.eval<number>(`(() => {
      document.documentElement.style.zoom = '${String(zoom)}';
      return document.documentElement.scrollWidth - document.documentElement.clientWidth;
    })()`);
    if (overflow > 1) {
      const overflowing = await page.eval<string[]>(`[...document.querySelectorAll('main *')].filter(
        e => e.getBoundingClientRect().right > innerWidth).slice(0, 8).map(e => e.getAttribute('class') || e.tagName)`);
      throw new Error(`${title}: ${String(overflow)} px overflow at ${String(width)} px and ${String(zoom * 100)}% zoom (${overflowing.join(', ')})`);
    }
  }
  await page.eval("document.documentElement.style.zoom = ''");
  await page.cdp.send('Emulation.clearDeviceMetricsOverride');
  type AxValue = { value?: string };
  const { nodes } = await page.cdp.send<{ nodes: { ignored: boolean; role: AxValue; name?: AxValue }[] }>('Accessibility.getFullAXTree');
  const exposed = nodes.filter(node => !node.ignored);
  assert.ok(exposed.some(node => node.role.value === 'heading' && node.name?.value?.includes(title)), `Missing accessible heading: ${title}`);
  for (const node of exposed.filter(node => ['button', 'checkbox', 'combobox'].includes(node.role.value ?? ''))) {
    assert.ok(node.name?.value?.trim(), `${title}: unnamed ${node.role.value ?? 'control'}`);
  }
}

async function network(page: Page, offline: boolean, weak = false): Promise<void> {
  await page.cdp.send('Network.emulateNetworkConditions', {
    offline, latency: weak ? 450 : 0, downloadThroughput: weak ? 50_000 : -1, uploadThroughput: weak ? 16_000 : -1
  });
}

async function main(): Promise<void> {
  const env = loadLocalEnv();
  const server = await startServer(PORT, { SUBMISSIONS_ENABLED: 'true' });
  const users: string[] = [];
  const browsers: Browser[] = [];
  const steps: string[] = [];
  const pass = (step: string) => { steps.push(step); console.log('PASS', step); };
  try {
    const first = await fetch(server.origin);
    const second = await fetch(server.origin);
    const firstPolicy = first.headers.get('Content-Security-Policy') ?? '';
    const secondPolicy = second.headers.get('Content-Security-Policy') ?? '';
    const nonce = /'nonce-([^']+)'/.exec(firstPolicy)?.[1];
    assert.ok(nonce && /'nonce-[^']+'/.test(secondPolicy) && firstPolicy !== secondPolicy);
    assert.ok(firstPolicy.includes("'strict-dynamic'") && firstPolicy.includes("frame-ancestors 'none'"));
    assert.doesNotMatch(firstPolicy, /unsafe-inline|unsafe-eval/);
    assert.ok((await first.text()).includes(`nonce="${nonce}"`));
    assert.match(first.headers.get('Cache-Control') ?? '', /no-store/);
    pass('CSP: per-response nonce on framework scripts, no shared HTML caching or unsafe production allowances');

    // ---------- Journey A ----------
    const a = await launch();
    browsers.push(a);
    await a.page.cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.voiceRewardCspViolations = []; addEventListener('securitypolicyviolation', event => {
        window.voiceRewardCspViolations.push(event.effectiveDirective);
      });`
    });
    await a.page.cdp.send('Page.navigate', { url: server.origin });
    const otherTab = await a.newPage(server.origin);
    const enabled = `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Get started') && !b.disabled)`;
    await Promise.all([a.page.waitFor('first Turnstile token', enabled), otherTab.waitFor('second Turnstile token', enabled)]);
    await checkLayoutAndAccessibility(a.page, 'Welcome to VoiceReward');
    const beforeSignup = Number(sql('select count(*) from auth.users')[0]?.[0]);
    await Promise.all([a.page.eval(`${enabled}?.click(); true`), otherTab.eval(`${enabled}?.click(); true`)]);
    await Promise.all([a.page.waitText('Start recording'), otherTab.waitText('Start recording')]);
    const aIdentity = await a.page.userId();
    users.push(aIdentity);
    assert.equal(await otherTab.userId(), aIdentity);
    assert.equal(Number(sql('select count(*) from auth.users')[0]?.[0]), beforeSignup + 1);
    await otherTab.cdp.send('Page.navigate', { url: 'about:blank' });
    await a.page.cdp.send('Page.bringToFront');
    pass('RC13: two interactive Turnstile tabs signed up concurrently and adopted exactly one Auth user');
    await checkLayoutAndAccessibility(a.page, "Today's Challenge");
    const userA = await onboardAndRecord(a.page);
    assert.deepEqual(await a.page.eval('window.voiceRewardCspViolations'), []);
    pass('A1 explicit Turnstile onboarding, fresh zero dashboard, 11 s recording saved locally');

    await a.page.reload();
    await a.page.click('Review saved recording');
    await a.page.waitText('Saved on this device');
    await a.page.eval('history.back(); true');
    await a.page.waitText('Review saved recording');
    await a.page.click('Review saved recording');
    await a.page.waitText('Saved on this device');
    pass('A2 reload restores the saved draft; Back from Review returns to Home inside the app');

    await a.page.click('Play recording');
    const playback = `document.querySelector('audio')`;
    await a.page.waitFor('playback advances or reports an error', `${playback}.currentTime > 0.5 || ${playback}.error`, 10_000);
    const played = await a.page.eval<number>(`${playback}.currentTime`);
    assert.ok(played > 0.5, JSON.stringify(await a.page.eval(`({
      error: ${playback}.error?.code, ready: ${playback}.readyState, visibility: document.visibilityState,
      violations: window.voiceRewardCspViolations
    })`)));
    await a.page.click('Pause recording');
    await checkLayoutAndAccessibility(a.page, 'Review recording');
    pass(`A3 local playback advanced to ${played.toFixed(2)} s`);

    if (!(await a.page.eval<boolean>(`!document.querySelector('.consent input').checked && [...document.querySelectorAll('button')].find(b => b.textContent.includes('Submit')).disabled`))) {
      throw new Error('Consent must start unchecked and block submission');
    }
    const restoreA = await interceptUploads(a.page, 'Request');
    await a.page.eval(`document.querySelector('.consent input').click()`);
    await a.page.click('Submit & earn 100 XP');
    await a.page.waitText('We have not received this recording yet', 30_000);
    await restoreA();
    if (row(userA).length !== 0) throw new Error('Upload should not have reached the server');
    pass('A4 consent required; upload lost before the server leaves a durable intent and an open status');

    await a.page.reload();
    await a.page.waitText('We have not received this recording yet', 30_000);
    await a.page.click('Send the same recording again');
    await a.page.waitText('Reward confirmed');
    await a.page.waitText('+100 XP');
    await a.page.waitText('Total XP');
    await checkLayoutAndAccessibility(a.page, 'Reward confirmed');
    if (!(await a.page.hasText('100 XP')) || !(await a.page.hasText('1 day'))) throw new Error('Confirmation totals missing');
    pass('A5 reload recovers the intent; explicit identical retry is accepted with refreshed totals');

    await a.page.click('Back to home');
    await a.page.waitText('Completed today');
    await a.page.reload();
    await a.page.waitText('Completed today');
    if (!(await a.page.hasText('100 XP'))) throw new Error('Completed dashboard missing 100 XP');
    if ((await a.page.localRecordCount()) !== 0) throw new Error('Local draft or intent was not settled');
    const rowsA = row(userA);
    const durationA = Number(rowsA[0]?.[1]);
    if (rowsA.length !== 1 || rowsA[0]?.[0] !== '100' || rowsA[0][2] !== rowsA[0][3] || durationA < 10_000 || durationA > 12_500) {
      throw new Error('Unexpected database state: ' + JSON.stringify(rowsA));
    }
    pass(`A6 reload shows the completed state; local state settled; one row, 100 XP, ${String(durationA)} ms, ${rowsA[0][2] ?? ''} bytes`);

    a.page.cdp.on('Page.javascriptDialogOpening', () => { void a.page.cdp.send('Page.handleJavaScriptDialog', { accept: true }); });
    await a.page.click('Progress');
    await a.page.waitText('Your progress');
    await checkLayoutAndAccessibility(a.page, 'Your progress');
    for (const text of ['Total XP', 'Best streak', 'Level 1', 'Last 7 days', '+100 XP — Daily challenge', '100 / 300 XP', 'Next level: 300 XP']) {
      if (!(await a.page.hasText(text))) throw new Error('Progress is missing ' + text);
    }
    const marks = await a.page.eval<string>(`[...document.querySelectorAll('.week .day')].map(d => d.className.replace('day day-', '')).join(',')`);
    if (!/^(missed,){6}completed$/.test(marks)) throw new Error('Unexpected seven-day marks: ' + marks);
    await a.page.eval('history.back(); true');
    await a.page.waitText('Completed today');
    pass('A7 Progress shows real totals, threshold bar, seven IST days with today completed and the reward; Back returns Home');

    await a.page.click('Profile');
    await a.page.waitText('Anonymous account');
    await checkLayoutAndAccessibility(a.page, 'Profile');
    const kannadaDisabled = await a.page.eval<boolean>(`[...document.querySelectorAll('option[value="kn"]')].length > 0 && [...document.querySelectorAll('option[value="kn"]')].every(o => o.disabled)`);
    if (!kannadaDisabled) throw new Error('Unreviewed Kannada must be listed as disabled');
    await a.page.waitText('Uploaded audio');
    await a.page.click('Delete audio');
    await a.page.waitText('Audio deleted. Your XP and completed days are kept.');
    await a.page.waitText('No uploaded audio is stored for this account.');
    const deletedA = sql(`select xp_amount, audio_data is null, audio_deleted_at is not null from vr_private.submissions where user_id = '${userA}'`);
    if (JSON.stringify(deletedA) !== JSON.stringify([['100', 't', 't']])) throw new Error('Unexpected deletion state: ' + JSON.stringify(deletedA));
    await a.page.eval('history.back(); true');
    await a.page.waitText('Completed today');
    if (!(await a.page.hasText('100 XP'))) throw new Error('XP must survive audio deletion');
    assert.deepEqual(await a.page.eval('window.voiceRewardCspViolations'), []);
    pass('A8 Profile lists the uploaded recording and deletes its audio; XP and completion stay; Kannada is listed but disabled');
    await a.close();

    // ---------- Journey B ----------
    const b = await launch();
    browsers.push(b);
    const userB = await onboardAndRecord(b.page, server.origin);
    users.push(userB);
    const restoreB = await interceptUploads(b.page, 'Response');
    await b.page.eval(`document.querySelector('.consent input').click()`);
    await b.page.click('Submit & earn 100 XP');
    await b.page.waitText('Reward confirmed', 30_000);
    await restoreB();
    await b.page.waitText('Total XP');
    const rowsB = row(userB);
    if (rowsB.length !== 1 || rowsB[0]?.[0] !== '100') throw new Error('Unexpected database state: ' + JSON.stringify(rowsB));
    if ((await b.page.localRecordCount()) !== 0) throw new Error('Local draft or intent was not settled');
    pass('B1 committed upload with a lost response is confirmed through status reconciliation, one row');
    await b.close();

    // ---------- Journey C ----------
    const c = await launch();
    browsers.push(c);
    c.page.cdp.on('Page.javascriptDialogOpening', () => { void c.page.cdp.send('Page.handleJavaScriptDialog', { accept: true }); });
    const userC1 = await onboardAndRecord(c.page, server.origin);
    users.push(userC1);
    await c.page.eval(`localStorage.removeItem('voicereward-auth'); true`);
    const userC2 = await onboardAndRecord(c.page, server.origin);
    users.push(userC2);
    if (userC2 === userC1) throw new Error('Identity did not change');
    if ((await c.page.localRecordCount()) !== 2) throw new Error('Each account should hold exactly its own draft');
    pass('C1 identity change: the new account starts clean and never sees the previous account\'s draft, which stays stored');

    const fill = insertFixtureUsers(1);
    const fillUser = fill[0] ?? '';
    try {
      insertHistory(fillUser, 250 - retainedCount());
      if (retainedCount() !== 250) throw new Error('Capacity fill failed');
      await c.page.eval(`document.querySelector('.consent input').click()`);
      await c.page.click('Submit & earn 100 XP');
      await c.page.waitText('Submissions are full right now', 30_000);
      await c.page.waitText('Saved on this device');
      if (row(userC2).length !== 0) throw new Error('No reward may be written when capacity is reached');
      if ((await c.page.localRecordCount()) !== 2) throw new Error('The draft must stay on the device');
    } finally {
      removeFixtureUsers(fill);
    }
    pass('C2 capacity reached between recording and upload: definitive refusal reopens review, draft kept, no XP');

    await c.page.eval(`document.querySelector('.consent input').checked || document.querySelector('.consent input').click(); true`);
    await c.page.click('Submit & earn 100 XP');
    await c.page.waitText('Reward confirmed', 30_000);
    const rowsC = row(userC2);
    if (rowsC.length !== 1 || rowsC[0]?.[0] !== '100') throw new Error('Unexpected database state: ' + JSON.stringify(rowsC));
    pass('C3 after a slot frees, the same saved recording is accepted once');

    await c.page.click('Back to home');
    await c.page.waitText('Completed today');
    await c.page.eval(`new Promise((resolve, reject) => {
      const open = indexedDB.open('voicereward');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('drafts', 'readwrite');
        tx.objectStore('drafts').put({ schemaVersion: 1, owner: ${JSON.stringify(userC2)}, date: '2026-12-01', challengeId: 1,
          requestId: crypto.randomUUID(), languageCode: 'en', blob: new Blob([new Uint8Array(64)], { type: 'audio/webm' }),
          mimeType: 'audio/webm;codecs=opus', byteCount: 64, recordedMs: 12000, consentVersion: null, createdAt: new Date().toISOString() });
        tx.oncomplete = () => { open.result.close(); resolve(true); };
        tx.onerror = () => reject(tx.error);
      };
    })`);
    await c.page.reload();
    await c.page.waitText('was never sent, and that challenge has closed');
    await c.page.click('Discard saved recording');
    await c.page.waitFor('stale draft removed', `!document.body.innerText.includes('was never sent')`);
    if ((await c.page.localRecordCount()) !== 1) throw new Error('Only the previous account\'s draft should remain');
    pass('C4 an unsent earlier-date draft is reported, never reassigned, and discarded after confirmation');
    await c.close();

    // ---------- Journey D ----------
    const d = await launch();
    browsers.push(d);
    d.page.cdp.on('Page.javascriptDialogOpening', () => { void d.page.cdp.send('Page.handleJavaScriptDialog', { accept: true }); });
    const userD = await onboardAndRecord(d.page, server.origin);
    users.push(userD);
    let uploads = 0;
    let statusChecks = 0;
    d.page.cdp.on('Network.requestWillBeSent', ({ request }) => {
      const { url, method } = request as { url: string; method: string };
      if (method === 'POST' && url === server.origin + '/api/submissions') uploads++;
      if (url.startsWith(server.origin + '/api/submissions/status?')) statusChecks++;
    });
    await d.page.cdp.send('Network.enable');
    await network(d.page, true);
    await d.page.waitText('You are offline');
    await d.page.eval(`document.querySelector('.consent input').click()`);
    await d.page.click('Submit & earn 100 XP');
    await d.page.waitText('You appear to be offline');
    await d.page.waitText('We could not confirm whether your recording arrived');
    assert.equal(await d.page.localRecordCount(), 2);
    assert.equal(row(userD).length, 0);
    const attemptsBeforeReconnect = uploads;
    const checksBeforeReconnect = statusChecks;
    await network(d.page, false, true);
    await d.page.waitFor('offline banner clears on reconnect', `!document.body.innerText.includes('You are offline')`);
    await d.page.waitFor('status-only recovery enables explicit retry', `[...document.querySelectorAll('button')].some(b => b.textContent.includes('Send the same recording again'))`);
    assert.ok(statusChecks > checksBeforeReconnect);
    assert.equal(uploads, attemptsBeforeReconnect);
    assert.equal(row(userD).length, 0);
    pass('RC15: offline upload retains draft and intent; weak reconnect checks status without resending audio');
    await d.page.click('Remove recording from this device');
    await d.page.waitText('This recording is no longer on this device');
    if (await d.page.hasText('Send the same recording again')) throw new Error('Resend must not be offered without the bytes');
    if ((await d.page.localRecordCount()) !== 1) throw new Error('Only the intent should remain');
    await d.page.reload();
    await d.page.waitText('We have not received this recording yet', 30_000);
    await d.page.waitText('This recording is no longer on this device');
    await d.page.click('Check again');
    await d.page.waitText('We have not received this recording yet');
    if (row(userD).length !== 0) throw new Error('Nothing should have reached the server');
    pass('D1 removing the local copy during uncertainty keeps the intent and status checks, and withdraws resend');
    await d.close();

    console.log(`\nE2E smoke PASS (${String(steps.length)} steps, simulated microphone input)`);
  } finally {
    for (const browser of browsers) await browser.close().catch(() => undefined);
    await server.stop();
    await deleteUsers(env, users);
  }
}

await main();
