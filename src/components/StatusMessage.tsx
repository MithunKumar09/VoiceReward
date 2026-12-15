import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../locales/i18n.tsx';

const ICONS = { info: Info, warn: AlertTriangle, error: XCircle, success: CheckCircle2 } as const;

interface Props {
  tone: keyof typeof ICONS;
  children: ReactNode;
  /** Support correlation ID, shown truncated. */
  reference?: string | undefined;
}

/** Inline status card. Errors and warnings are announced; informational updates are polite. */
export function StatusMessage({ tone, children, reference }: Props) {
  const t = useMessages();
  const Icon = ICONS[tone];
  return (
    <div className={`message message-${tone}`} role={tone === 'error' || tone === 'warn' ? 'alert' : 'status'}>
      <Icon size={20} aria-hidden="true" />
      <div>
        {children}
        {reference === undefined ? null : <small>{t.submission.reference(reference)}</small>}
      </div>
    </div>
  );
}
