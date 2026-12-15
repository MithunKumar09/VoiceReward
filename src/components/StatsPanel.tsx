import { Flame, Layers, Star } from 'lucide-react';
import { useMessages } from '../locales/i18n.tsx';

interface Props {
  totalXp: number;
  currentStreak: number;
  level: number;
}

export function StatsPanel({ totalXp, currentStreak, level }: Props) {
  const t = useMessages();
  return (
    <section className="panel stats" aria-label={t.progress.summary}>
      <div className="stat">
        <Star size={26} color="#ffc53d" fill="#ffc53d" aria-hidden="true" />
        <span className="stat-value">{t.stats.xpValue(totalXp)}</span>
        <span className="stat-label">{t.stats.xp}</span>
      </div>
      <div className="stat">
        <Flame size={26} color="#ff8a3d" aria-hidden="true" />
        <span className="stat-value">{t.stats.dayStreak(currentStreak)}</span>
        <span className="stat-label">{t.stats.streak}</span>
      </div>
      <div className="stat">
        <Layers size={26} color="#a9b1ff" aria-hidden="true" />
        <span className="stat-value">{`${t.stats.level} ${String(level)}`}</span>
        <span className="stat-label">{t.stats.level}</span>
      </div>
    </section>
  );
}
