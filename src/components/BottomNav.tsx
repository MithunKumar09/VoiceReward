import { ChartNoAxesColumn, Home as HomeIcon, User } from 'lucide-react';
import { useMessages } from '../locales/i18n.tsx';

export type Tab = 'home' | 'progress' | 'profile';

const ICONS = { home: HomeIcon, progress: ChartNoAxesColumn, profile: User } as const;
const TABS: readonly Tab[] = ['home', 'progress', 'profile'];

export function BottomNav({ active, onSelect }: { active: Tab; onSelect: (tab: Tab) => void }) {
  const t = useMessages();
  return (
    <nav className="bottom-nav" aria-label={t.nav.label}>
      {TABS.map(tab => {
        const Icon = ICONS[tab];
        return (
          <button key={tab} type="button" className="nav-item" aria-current={tab === active ? 'page' : undefined}
            onClick={() => { onSelect(tab); }}>
            <Icon size={26} aria-hidden="true" />
            <span>{t.nav[tab]}</span>
          </button>
        );
      })}
    </nav>
  );
}
