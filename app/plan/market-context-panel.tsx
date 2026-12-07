'use client';

import { useCallback, useEffect, useState } from 'react';
import { loadMarketContext } from './actions';
import type { Headline, MarketContext, RowTone, Tone } from '@/lib/plan/market-context';

const PILL: Record<Tone | RowTone | Headline['tone'], string> = {
  'risk-off': 'bg-loss/15 text-loss',
  bearish: 'bg-loss/15 text-loss',
  'risk-on': 'bg-profit/15 text-profit',
  bullish: 'bg-profit/15 text-profit',
  watch: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  mixed: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  quiet: 'bg-surface-2 text-text-secondary',
  neutral: 'bg-surface-2 text-text-secondary',
};

const TONE_LABEL: Record<Tone, string> = {
  quiet: 'Quiet',
  'risk-off': 'Risk-off',
  'risk-on': 'Risk-on',
  mixed: 'Mixed',
};

const NEWS_LABEL: Record<Headline['tone'], string> = {
  bearish: 'Bearish',
  bullish: 'Bullish',
  neutral: 'Note',
};

export default function MarketContextPanel() {
  const [context, setContext] = useState<MarketContext | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const next = await loadMarketContext().catch(() => null);
    setContext(next);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <section className="bg-surface-1 border border-border rounded-2xl p-5 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-text-primary">Market context</h2>
          <p className="text-xs text-text-muted mt-0.5">
            {context ? `Quotes ${context.asOf}. ` : ''}What matters for ES and NQ into the next session.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="px-3 py-1.5 border border-border rounded-lg text-xs font-medium text-text-secondary hover:bg-surface-2 disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {loading && !context && <p className="text-sm text-text-muted">Loading the session context…</p>}
      {!loading && !context && <p className="text-sm text-text-muted">Session context did not load.</p>}

      {context && (
        <>
          <div className="flex items-start gap-3">
            <span className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-semibold ${PILL[context.tone]}`}>
              {TONE_LABEL[context.tone]}
            </span>
            <p className="text-sm text-text-secondary">{context.summary}</p>
          </div>
          <ul className="space-y-3">
            {context.rows.map((row) => (
              <li key={row.label} className="grid grid-cols-1 sm:grid-cols-[7.5rem_1fr] gap-x-4 gap-y-1 items-start">
                <span className={`justify-self-start px-2 py-0.5 rounded-full text-2xs font-semibold uppercase tracking-wide ${PILL[row.tone]}`}>
                  {row.label}
                </span>
                <p className="text-sm text-text-secondary leading-relaxed">{row.text}</p>
              </li>
            ))}
          </ul>
          <div className="border-t border-border pt-4 space-y-3">
            <h3 className="text-sm font-semibold text-text-primary">Key news</h3>
            {context.headlines.length === 0 && (
              <p className="text-sm text-text-muted">No market headline with a direct link cleared the filter.</p>
            )}
            <ul className="space-y-2">
              {context.headlines.map((item) => (
                <li key={item.url}>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block rounded-xl border border-border px-4 py-3 hover:bg-surface-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2 py-0.5 rounded-full text-2xs font-semibold uppercase tracking-wide ${PILL[item.tone]}`}>
                        {NEWS_LABEL[item.tone]}
                      </span>
                      {item.tags.map((tag) => (
                        <span key={tag} className="text-2xs uppercase tracking-wide text-text-muted">{tag}</span>
                      ))}
                      <span className="text-2xs text-text-muted sm:ml-auto">{item.source}{item.time ? ` · ${item.time}` : ''}</span>
                    </div>
                    <div className="mt-1.5 text-sm font-medium text-text-primary">{item.title}</div>
                    {item.summary && <p className="mt-1 text-xs text-text-muted line-clamp-2">{item.summary}</p>}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
