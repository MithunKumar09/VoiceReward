'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../../components/AppHeader.tsx';
import { BottomNav, type Tab } from '../../components/BottomNav.tsx';
import { StatusMessage } from '../../components/StatusMessage.tsx';
import { ENABLED_RESPONSE_LANGUAGES, type ErrorCode, type LanguageCode } from '../../lib/contracts.ts';
import { formatCalendarDate } from '../../lib/format.ts';
import { readPreferences, writePreferences, type Preferences } from '../../lib/preferences.ts';
import type { Messages } from '../../locales/en.ts';
import { ENABLED_UI_LANGUAGES, I18nProvider, useMessages, useUiLanguage } from '../../locales/i18n.tsx';
import { Home, type HomeAction } from '../challenge/Home.tsx';
import { useDashboard } from '../challenge/useDashboard.ts';
import { Onboarding } from '../onboarding/Onboarding.tsx';
import { useIdentity } from '../onboarding/useIdentity.ts';
import { Profile, type LocalItem } from '../profile/Profile.tsx';
import { Progress } from '../progress/Progress.tsx';
import type { FinishedRecording } from '../recorder/recorder-state.ts';
import { Recording } from '../recorder/Recording.tsx';
import { useRecorder } from '../recorder/useRecorder.ts';
import { Review } from '../review/Review.tsx';
import { Confirmation } from '../rewards/Confirmation.tsx';
import { mayResend } from '../submission/decisions.ts';
import { useSubmission, type Notice } from '../submission/useSubmission.ts';
import { useBackGuard } from './useBackGuard.ts';
import { useOnline } from './useOnline.ts';

function noticeText(t: Messages, notice: Notice): string {
  switch (notice.key) {
    case 'offline': return t.submission.offline;
    case 'saveFailed': return t.review.saveFailed;
    case 'historical': return t.confirmation.historical(notice.date ?? '');
    case 'expiredOther': return t.submission.expired;
    case 'generic': return t.submission.errors.generic;
    default: {
      const errors: Partial<Record<ErrorCode, string>> = t.submission.errors;
      return errors[notice.key] ?? t.submission.errors.generic;
    }
  }
}

function Skeleton() {
  const t = useMessages();
  return (
    <div className="skeleton-stack" aria-busy="true" aria-label={t.loading}>
      <div className="skeleton skeleton-heading" />
      <div className="skeleton skeleton-stats" />
      <div className="skeleton skeleton-card" />
    </div>
  );
}

function OfflineBanner() {
  const t = useMessages();
  return useOnline() ? null : <StatusMessage tone="warn">{t.offline}</StatusMessage>;
}

type Screen = Tab | 'recording' | 'review';

interface ScreensProps {
  userId: string;
  preferences: Preferences;
  onPreferences: (next: Preferences) => void;
}

/** Everything for one signed-in account, rendered inside that account's interface language. */
function AccountScreens({ userId, preferences, onPreferences }: ScreensProps) {
  const t = useMessages();
  const uiLanguage = useUiLanguage();
  const dashboard = useDashboard(userId);
  const ready = dashboard.state.status === 'ready' ? dashboard.state : null;
  const snapshot = ready?.dashboard ?? null;
  const submission = useSubmission(userId, snapshot?.today ?? null, dashboard.invalidate);
  const [screen, setScreen] = useState<Screen>('home');
  const [replaces, setReplaces] = useState<string | null>(null);
  // Fixed when capture starts and carried by the draft afterwards: interface changes never relabel audio.
  const [recordingLanguage, setRecordingLanguage] = useState<LanguageCode>(preferences.responseLanguage);

  const { flow, saveRecording } = submission;
  const today = snapshot?.today ?? null;
  const challengeId = snapshot?.challenge?.id ?? null;
  const onFinished = useCallback((recording: FinishedRecording) => {
    if (today === null || challengeId === null) return;
    saveRecording(recording, { today, challengeId }, recordingLanguage, replaces);
    setScreen('review');
  }, [today, challengeId, recordingLanguage, replaces, saveRecording]);
  const recorder = useRecorder(onFinished);

  const view: Screen | 'confirmation' = flow.kind === 'confirmed' ? 'confirmation'
    : screen === 'recording' ? 'recording'
    : (flow.kind === 'review' && screen === 'review') || flow.kind === 'busy' ? 'review'
    : screen === 'progress' || screen === 'profile' ? screen
    : 'home';

  const leaveRecording = () => {
    recorder.reset();
    setScreen(flow.kind === 'review' ? 'review' : 'home');
  };
  // Android and browser Back: step back inside the app, confirming before abandoning an active capture.
  useBackGuard(view !== 'home', () => {
    if (view === 'confirmation') {
      submission.acknowledge();
      setScreen('home');
    } else if (view === 'recording') {
      const capturing = recorder.state.phase === 'recording' || recorder.state.phase === 'finalizing';
      if (capturing && !window.confirm(t.recording.confirmLeave)) return;
      leaveRecording();
    } else if (view !== 'review' || flow.kind !== 'busy') {
      setScreen('home'); // a send in progress keeps its screen
    }
  });

  if (dashboard.state.status === 'loading') return <Skeleton />;
  if (dashboard.state.status === 'error' || !snapshot || !ready) {
    return (
      <>
        <StatusMessage tone="error">{t.errors.dashboard}</StatusMessage>
        <button type="button" className="btn btn-primary" onClick={dashboard.refresh}>{t.errors.retry}</button>
      </>
    );
  }

  const beginRecording = (replacing: string | null) => {
    submission.clearNotice();
    setReplaces(replacing);
    // A re-recording keeps the language of the draft it replaces.
    setRecordingLanguage(flow.kind === 'review' && replacing !== null ? flow.draft.languageCode : preferences.responseLanguage);
    setScreen('recording');
    recorder.start(); // inside the click handler: capture always follows an explicit gesture
  };
  const promptIn = (language: LanguageCode) => snapshot.challenge?.prompt[language] ?? '';
  const notice = submission.notice
    ? <StatusMessage tone={submission.notice.tone} reference={submission.notice.reference}>{noticeText(t, submission.notice)}</StatusMessage>
    : null;

  if (view === 'confirmation' && flow.kind === 'confirmed') {
    const included = snapshot.recentRewards.some(reward => reward.submissionId === flow.receipt.submissionId);
    return (
      <Confirmation
        receipt={flow.receipt}
        message={flow.message}
        dashboard={included ? snapshot : null}
        clockOffsetMs={ready.clockOffsetMs}
        nextResetAt={snapshot.nextResetAt}
        onHome={() => {
          submission.acknowledge();
          setScreen('home');
        }}
      />
    );
  }

  if (view === 'recording') {
    return (
      <Recording
        prompt={promptIn(recordingLanguage)}
        language={recordingLanguage}
        state={recorder.state}
        onStop={recorder.stop}
        onCancel={leaveRecording}
        onRetry={() => {
          recorder.reset();
          recorder.start();
        }}
      />
    );
  }

  const intakeReason = !snapshot.intake.open
    ? (snapshot.intake.reason === 'capacity_reached' ? t.home.capacityReached : t.home.intakeClosed)
    : null;

  if (view === 'review' && (flow.kind === 'review' || flow.kind === 'busy')) {
    const { draft } = flow;
    const blockedReason = snapshot.todayReceipt !== null ? t.review.completedToday
      : draft.date !== snapshot.today || draft.challengeId !== snapshot.challenge?.id ? t.review.staleDate
      : intakeReason;
    return (
      <>
        {notice}
        <Review
          key={draft.requestId}
          prompt={promptIn(draft.languageCode)}
          draft={draft}
          save={flow.kind === 'review' ? flow.save : 'saved'}
          busy={flow.kind === 'busy' ? flow.step : null}
          blockedReason={blockedReason}
          canReplace={flow.kind === 'review' && draft.date === snapshot.today && snapshot.todayReceipt === null && snapshot.intake.open}
          xpAmount={snapshot.xpAmount}
          onBack={() => { setScreen('home'); }}
          onRerecord={() => {
            if (flow.kind === 'review') beginRecording(flow.save === 'saved' ? draft.requestId : flow.replaces);
          }}
          onDiscard={() => {
            submission.discard();
            setScreen('home');
          }}
          onRetrySave={submission.retrySave}
          onSubmit={() => { submission.submit(snapshot.consentVersion); }}
        />
      </>
    );
  }

  const tab: Tab = view === 'progress' || view === 'profile' ? view : 'home';
  const nav = <BottomNav active={tab} onSelect={setScreen} />;
  const refreshWarning = ready.refreshFailed ? <StatusMessage tone="warn">{t.errors.dashboard}</StatusMessage> : null;

  if (tab === 'progress') {
    return (
      <>
        {refreshWarning}
        <Progress dashboard={snapshot} onGoHome={() => { setScreen('home'); }} />
        {nav}
      </>
    );
  }

  if (tab === 'profile') {
    const localItems: LocalItem[] = [];
    if (flow.kind === 'review') {
      localItems.push({ kind: 'draft', draft: flow.draft, onDiscard: () => { if (window.confirm(t.review.confirmDiscard)) submission.discard(); } });
    } else if (flow.kind === 'reconciling') {
      localItems.push({
        kind: 'pending',
        date: flow.intent.date,
        onRemoveCopy: flow.status !== 'checking' && flow.draft !== null
          ? () => { if (window.confirm(t.submission.discardCopyConfirm)) submission.discardCopy(); }
          : null
      });
    }
    for (const draft of submission.staleDrafts) {
      localItems.push({ kind: 'stale', draft, onDiscard: () => { if (window.confirm(t.review.confirmDiscard)) submission.discardStale(draft); } });
    }
    return (
      <>
        {refreshWarning}
        {notice}
        <Profile
          userId={userId}
          dashboard={snapshot}
          responseLanguage={preferences.responseLanguage}
          responseLocked={flow.kind === 'review' || flow.kind === 'busy' || flow.kind === 'reconciling'}
          onUiLanguage={language => { onPreferences({ ...preferences, uiLanguage: language }); }}
          onResponseLanguage={language => { onPreferences({ ...preferences, responseLanguage: language }); }}
          localItems={localItems}
          onDeleted={dashboard.invalidate}
        />
        {nav}
      </>
    );
  }

  // ---------- Home ----------
  let action: HomeAction;
  let statusText: string = t.home.statusOpen;
  if (snapshot.todayReceipt) {
    action = { kind: 'completed' };
    statusText = t.home.statusDone;
  } else if (flow.kind === 'loading') {
    action = { kind: 'busy', label: t.loading };
  } else if (flow.kind === 'reconciling') {
    action = { kind: 'busy', label: t.home.statusChecking };
    statusText = t.home.statusChecking;
  } else if (flow.kind === 'review') {
    action = { kind: 'resume' };
    statusText = t.home.statusSaved;
  } else if (!snapshot.challenge) {
    action = { kind: 'unavailable', reason: t.home.unavailable };
  } else if (intakeReason) {
    action = { kind: 'unavailable', reason: intakeReason };
  } else {
    action = { kind: 'start' };
  }

  // A saved draft shows its own language; otherwise the account's response language.
  const homeLanguage = flow.kind === 'review' ? flow.draft.languageCode : preferences.responseLanguage;
  const currentConsent = snapshot.consentVersion;
  return (
    <>
      <Home dashboard={snapshot} responseLanguage={homeLanguage} action={action} statusText={statusText}
        onStart={() => { beginRecording(null); }} onResume={() => { setScreen('review'); }}>
        {refreshWarning}
        {notice}
        {flow.kind === 'reconciling' ? (
          <section className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }} aria-live="polite">
            <p>
              {flow.status === 'checking' ? t.submission.checking
                : flow.status === 'conflict' ? t.submission.conflict
                : flow.status === 'unknown' ? t.submission.unknown
                : flow.intent.consentVersion !== currentConsent ? t.submission.consentChanged
                : t.submission.open}
            </p>
            {flow.draft === null ? <p className="note">{t.submission.missingBytes}</p> : null}
            {flow.status === 'checking' ? null : (
              <button type="button" className="btn btn-dark" onClick={submission.checkAgain}>{t.submission.checkAgain}</button>
            )}
            {flow.status === 'open' && mayResend(flow.intent, flow.draft, currentConsent) ? (
              <button type="button" className="btn btn-primary" onClick={() => { submission.sendAgain(currentConsent); }}>{t.submission.sendAgain}</button>
            ) : null}
            {flow.status !== 'checking' && flow.draft !== null ? (
              <button type="button" className="btn btn-dark" onClick={() => { if (window.confirm(t.submission.discardCopyConfirm)) submission.discardCopy(); }}>
                {t.submission.discardCopy}
              </button>
            ) : null}
          </section>
        ) : null}
        {submission.staleDrafts.map(draft => (
          <section key={draft.requestId} className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p>{t.home.staleDraft(formatCalendarDate(draft.date, uiLanguage))}</p>
            <button type="button" className="btn btn-dark" onClick={() => { if (window.confirm(t.review.confirmDiscard)) submission.discardStale(draft); }}>
              {t.home.discardStale}
            </button>
          </section>
        ))}
        {flow.kind === 'expired' ? (
          <section className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p>{t.submission.expired}</p>
            <button type="button" className="btn btn-dark" onClick={submission.acknowledge}>{t.confirmation.home}</button>
          </section>
        ) : null}
      </Home>
      {nav}
    </>
  );
}

/** One account's application. Keyed by user ID, so an identity change discards all prior account state. */
function AccountApp({ userId }: { userId: string }) {
  const [preferences, setPreferences] = useState(() => readPreferences(userId, ENABLED_UI_LANGUAGES));
  const update = useCallback((next: Preferences) => {
    const safe: Preferences = {
      uiLanguage: ENABLED_UI_LANGUAGES.includes(next.uiLanguage) ? next.uiLanguage : 'en',
      responseLanguage: ENABLED_RESPONSE_LANGUAGES.includes(next.responseLanguage) ? next.responseLanguage : 'en'
    };
    writePreferences(userId, safe); // storage refusal keeps the choice for this page only
    setPreferences(safe);
  }, [userId]);
  useEffect(() => {
    document.documentElement.lang = preferences.uiLanguage;
  }, [preferences.uiLanguage]);
  return (
    <I18nProvider language={preferences.uiLanguage}>
      <AppHeader onLanguageChange={language => { update({ ...preferences, uiLanguage: language }); }} />
      <OfflineBanner />
      <AccountScreens userId={userId} preferences={preferences} onPreferences={update} />
    </I18nProvider>
  );
}

function ConfigurationError() {
  const t = useMessages();
  return <StatusMessage tone="error">{t.errors.configuration}</StatusMessage>;
}

export function AppShell({ nonce }: { nonce: string | undefined }) {
  const identity = useIdentity();
  return (
    <main className="shell">
      {identity.status === 'ready' ? <AccountApp key={identity.userId} userId={identity.userId} /> : (
        <I18nProvider language="en">
          <AppHeader />
          <OfflineBanner />
          {identity.status === 'loading' ? <Skeleton />
            : identity.status === 'misconfigured' ? <ConfigurationError />
            : <Onboarding nonce={nonce} />}
        </I18nProvider>
      )}
    </main>
  );
}
