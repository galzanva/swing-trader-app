import { prisma } from '@/lib/db/prisma';
import { futuresRoot, isFuturesTicker } from '@/lib/journal-paste-import';
import { nyDate } from '@/lib/plan/dates';
import { journalStoredYmd } from '@/lib/trade-dates';

function journalDay(ymd: string) {
  return new Date(`${ymd}T00:00:00.000Z`);
}

/** A wording applies on a journal day from effectiveFrom through the day before retiredOn. */
export function ruleCoversDate(
  rule: { effectiveFrom: Date | null; retiredOn: Date | null },
  date: string,
) {
  if (rule.effectiveFrom && journalStoredYmd(rule.effectiveFrom) > date) return false;
  if (rule.retiredOn && journalStoredYmd(rule.retiredOn) <= date) return false;
  return true;
}

export async function replacePlaybookRules(playbookId: string, lines: string[], asOf?: string | null) {
  const stored = await prisma.playbookRule.findMany({
    where: { playbookId },
    orderBy: { sortOrder: 'asc' },
  });
  // Edit the wording in force on asOf. A rule that starts later stays scheduled.
  const existing = asOf
    ? stored.filter((rule) => ruleCoversDate(rule, asOf))
    : stored.filter((rule) => rule.retiredOn == null);
  const used = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const match = existing.find((r) => r.text === text && !used.has(r.id));
    if (match) {
      used.add(match.id);
      if (match.sortOrder !== i) {
        await prisma.playbookRule.update({ where: { id: match.id }, data: { sortOrder: i } });
      }
    } else {
      // Keep a scheduled end date when today's wording is edited before the next rule starts.
      const predecessor = existing.find((r) => r.sortOrder === i && r.retiredOn);
      const created = await prisma.playbookRule.create({
        data: {
          playbookId,
          text,
          sortOrder: i,
          effectiveFrom: asOf ? journalDay(asOf) : null,
          retiredOn: predecessor?.retiredOn ?? null,
        },
      });
      used.add(created.id);
    }
  }
  const drop = existing.filter((r) => !used.has(r.id));
  for (const rule of drop) {
    const priorChecks = asOf
      ? await prisma.playbookDayCheck.count({
          where: { ruleId: rule.id, day: { date: { lt: journalDay(asOf) } } },
        })
      : 0;
    if (priorChecks > 0 && asOf) {
      await prisma.playbookRule.update({
        where: { id: rule.id },
        data: { retiredOn: journalDay(asOf) },
      });
    } else {
      await prisma.playbookRule.delete({ where: { id: rule.id } });
    }
  }
}

export async function replacePlaybookStrategies(playbookId: string, userId: string, strategyIds: string[]) {
  const owned = strategyIds.length
    ? await prisma.strategy.findMany({
        where: { userId, id: { in: strategyIds } },
        select: { id: true },
      })
    : [];
  await prisma.playbookStrategy.deleteMany({ where: { playbookId } });
  if (owned.length) {
    await prisma.playbookStrategy.createMany({
      data: owned.map((s) => ({ playbookId, strategyId: s.id })),
    });
  }
}

export async function setActivePlaybook(userId: string, playbookId: string) {
  const row = await prisma.playbook.findFirst({ where: { id: playbookId, userId }, select: { id: true } });
  if (!row) return;
  await prisma.playbook.updateMany({ where: { userId }, data: { isActive: false } });
  await prisma.playbook.update({ where: { id: playbookId }, data: { isActive: true } });
}

const emptyBucket = () => ({ days: 0, totalPL: 0, avgPL: 0, ifFollowedPL: 0 });

export type RuleLimits = {
  dayStop: number | null;
  lossStreak: number | null;
  maxContracts: number | null;
  capsByRoot: Record<string, number>;
  riskPerTrade: number | null;
  dayStopAcrossAccounts: boolean;
  bannedRoots: string[];
  /** Max trades allowed in the first `minutes` after the 9:30 ET cash open. */
  openWindow: { maxTrades: number; minutes: number } | null;
};

/** Index-futures cash open. Journal entry times are stored in America/New_York. */
const RTH_OPEN_MINUTES = 9 * 60 + 30;

function amount(raw: string) {
  const n = Number(raw.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Pulls the numbers the replay can enforce out of free-text rules. */
export function ruleLimits(texts: string[]): RuleLimits {
  const limits: RuleLimits = {
    dayStop: null, lossStreak: null, maxContracts: null, capsByRoot: {}, riskPerTrade: null, dayStopAcrossAccounts: false, bannedRoots: [], openWindow: null,
  };
  for (const text of texts) {
    const dayStop = text.match(/day\s*stop[^\d$]*-?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i)
      || text.match(/(?:max(?:imum)?\s+)?daily\s+loss[^\d$]*-?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i);
    if (dayStop) limits.dayStop ??= amount(dayStop[1]);
    if (dayStop && /across all accounts/i.test(text)) limits.dayStopAcrossAccounts = true;
    const streak = text.match(/(\d+)\s+loss(?:es)?\s+in\s+a\s+row/i);
    if (streak) limits.lossStreak ??= amount(streak[1]);
    const splitCap = text.match(/hard\s+cap\s+(\d+)\s*MES\s+or\s+(\d+)\s*MNQ/i);
    if (splitCap) {
      const mes = amount(splitCap[1]);
      const mnq = amount(splitCap[2]);
      if (mes) limits.capsByRoot.MES ??= mes;
      if (mnq) limits.capsByRoot.MNQ ??= mnq;
    } else {
      const cap = text.match(/(?:hard\s+)?cap(?:\s+of)?\s+(\d+)\s*(?:contracts?|[A-Z]{2,4}\b)/i)
        || text.match(/max(?:imum)?\s+(\d+)\s+(?:contracts?|[A-Z]{2,4}\b)/i);
      if (cap) limits.maxContracts ??= amount(cap[1]);
    }
    const risk = text.match(/risk\s+\$\s*(\d[\d,]*(?:\.\d+)?)\s+(?:per|a|each)\s+trade/i);
    if (risk) limits.riskPerTrade ??= amount(risk[1]);
    const opening = text.match(/no more than\s+(\d+)\s+trades?\s+during\s+(?:the\s+)?first\s+(\d+)\s+minutes/i);
    if (opening && !limits.openWindow) {
      const maxTrades = amount(opening[1]);
      const minutes = amount(opening[2]);
      if (maxTrades && minutes) limits.openWindow = { maxTrades, minutes };
    }
    for (const m of text.matchAll(/never\s+trade\s+([A-Z]{2,4})\b/gi)) {
      const root = m[1].toUpperCase();
      if (isFuturesTicker(root) && !limits.bannedRoots.includes(root)) limits.bannedRoots.push(root);
    }
  }
  return limits;
}

function limitsActive(limits: RuleLimits) {
  return Boolean(
    limits.dayStop || limits.lossStreak || limits.maxContracts || Object.keys(limits.capsByRoot).length || limits.riskPerTrade
    || limits.bannedRoots.length || limits.openWindow,
  );
}

function minutesAfterRthOpen(entryTime: string | null): number | null {
  if (!entryTime) return null;
  const m = entryTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 60 : 0) - RTH_OPEN_MINUTES;
}

type ReplayTrade = { entryTime: string | null; profitLoss: number | null; ticker: string; filledQty: number | null; fundedAccounts?: number | null };

/** What the day would have paid if the limits passed in had been respected. The caller decides which rules those are. */
export function replayWithRules(trades: ReplayTrade[], limits: RuleLimits): number {
  const ordered = [...trades].sort((a, b) => (a.entryTime || '99').localeCompare(b.entryTime || '99'));
  let total = 0;
  let oneAccount = 0;
  let streak = 0;
  let windowCount = 0;
  for (const t of ordered) {
    if (limits.bannedRoots.includes(futuresRoot(t.ticker.toUpperCase()))) continue;
    const afterOpen = minutesAfterRthOpen(t.entryTime);
    if (limits.openWindow && afterOpen != null && afterOpen >= 0 && afterOpen < limits.openWindow.minutes) {
      if (windowCount >= limits.openWindow.maxTrades) continue;
      windowCount += 1;
    }
    let pnl = t.profitLoss ?? 0;
    const qty = t.filledQty ?? 0;
    const root = futuresRoot(t.ticker.toUpperCase());
    const cap = limits.capsByRoot[root] ?? limits.maxContracts;
    if (cap && qty > cap) pnl *= cap / qty;
    if (limits.riskPerTrade && pnl < -limits.riskPerTrade) pnl = -limits.riskPerTrade;
    const accounts = limits.dayStopAcrossAccounts ? Math.max(1, t.fundedAccounts ?? 1) : 1;
    let scaled = pnl * accounts;
    if (limits.dayStop && total + scaled < -limits.dayStop) scaled = -limits.dayStop - total;
    pnl = scaled / accounts;
    total += scaled;
    oneAccount += pnl;
    streak = pnl < 0 ? streak + 1 : 0;
    if (limits.dayStop && total <= -limits.dayStop) break;
    if (limits.lossStreak && streak >= limits.lossStreak) break;
  }
  return Math.round(oneAccount * 100) / 100;
}

export async function playbookDiscipline(
  userId: string,
  playbookId?: string | null,
  range?: { from?: string | null; to?: string | null },
) {
  const playbook = await prisma.playbook.findFirst({
    where: playbookId ? { id: playbookId, userId } : { userId, isActive: true },
    include: {
      strategies: { include: { strategy: { select: { id: true, name: true } } } },
      rules: {
        orderBy: { sortOrder: 'asc' },
        select: { id: true, text: true, effectiveFrom: true, retiredOn: true },
      },
    },
  });
  if (!playbook) {
    return { playbook: null, followed: emptyBucket(), missed: emptyBucket(), recent: [] as const, limits: null, totalDays: 0 };
  }
  const today = nyDate();
  const limits = ruleLimits(playbook.rules.filter((rule) => ruleCoversDate(rule, today)).map((rule) => rule.text));
  const canReplay = limitsActive(limits);

  const days = await prisma.playbookDay.findMany({
    where: { playbookId: playbook.id },
    orderBy: { date: 'desc' },
    include: { checks: { select: { ruleId: true, followed: true } } },
  });

  const tickers = (playbook.tickers || '')
    .split(',')
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean);
  const stratIds = new Set(playbook.strategies.map((s) => s.strategyId));
  const stratNames = new Set(playbook.strategies.map((s) => s.strategy.name.toLowerCase()));

  const matchesTicker = (ticker: string) => {
    const upper = ticker.toUpperCase();
    if (tickers.includes(upper)) return true;
    if (!isFuturesTicker(upper)) return false;
    const root = futuresRoot(upper);
    return tickers.some((item) => futuresRoot(item) === root);
  };
  const matchesStrategy = (trade: { strategy: string | null; strategyId: string | null; strategyLinks: { strategyId: string }[] }) => {
    if (!stratIds.size) return true;
    const linked = trade.strategyLinks.some((l) => stratIds.has(l.strategyId)) || (trade.strategyId != null && stratIds.has(trade.strategyId));
    const names = (trade.strategy || '').split('·').map((s) => s.trim().toLowerCase());
    return linked || names.some((n) => stratNames.has(n));
  };

  const ymds = days.map((d) => journalStoredYmd(d.date));
  let trades: {
    entryDate: Date;
    entryTime: string | null;
    filledQty: number | null;
    profitLoss: number | null;
    fundedAccounts: number | null;
    ticker: string;
    strategy: string | null;
    strategyId: string | null;
    strategyLinks: { strategyId: string }[];
  }[] = [];
  if (ymds.length) {
    const min = ymds.reduce((a, b) => (a < b ? a : b));
    const max = ymds.reduce((a, b) => (a > b ? a : b));
    trades = await prisma.tradeJournal.findMany({
      where: {
        userId,
        entryDate: {
          gte: new Date(`${min}T00:00:00.000Z`),
          lte: new Date(`${max}T23:59:59.999Z`),
        },
      },
      select: {
        entryDate: true,
        entryTime: true,
        filledQty: true,
        profitLoss: true,
        fundedAccounts: true,
        ticker: true,
        strategy: true,
        strategyId: true,
        strategyLinks: { select: { strategyId: true } },
      },
    });
  }

  const pnlByDay = new Map<string, number>();
  const tradesByDay = new Map<string, typeof trades>();
  for (const t of trades) {
    // Listed contracts are the session. Every fill on those tickers counts,
    // including setups that are not attached to the playbook.
    if (tickers.length) {
      if (!matchesTicker(t.ticker)) continue;
    } else if (!matchesStrategy(t)) {
      continue;
    }
    const day = journalStoredYmd(t.entryDate);
    pnlByDay.set(day, (pnlByDay.get(day) || 0) + (t.profitLoss ?? 0));
    tradesByDay.set(day, [...(tradesByDay.get(day) || []), t]);
  }

  // A rule is in force on a day once a check-in on or before that day includes it,
  // and only on dates its wording covers. Removing a rule later keeps it on earlier days.
  const ruleById = new Map(playbook.rules.map((rule) => [rule.id, rule]));
  const seen = new Set<string>();
  const inForceByDate = new Map<string, Set<string>>();
  for (const d of [...days].reverse()) {
    for (const c of d.checks) seen.add(c.ruleId);
    const date = journalStoredYmd(d.date);
    const force = new Set<string>();
    for (const id of seen) {
      const rule = ruleById.get(id);
      if (rule && ruleCoversDate(rule, date)) force.add(id);
    }
    inForceByDate.set(date, force);
  }

  const from = range?.from && /^\d{4}-\d{2}-\d{2}$/.test(range.from) ? range.from : null;
  const to = range?.to && /^\d{4}-\d{2}-\d{2}$/.test(range.to) ? range.to : null;
  const followed = emptyBucket();
  const missed = emptyBucket();
  const rows = days.flatMap((d) => {
    const date = journalStoredYmd(d.date);
    if ((from && date < from) || (to && date > to)) return [];
    const pnl = Math.round((pnlByDay.get(date) || 0) * 100) / 100;
    const inForce = inForceByDate.get(date) || new Set<string>();
    const missedTexts = playbook.rules
      .filter((r) => inForce.has(r.id) && !d.checks.some((c) => c.ruleId === r.id && c.followed))
      .map((r) => r.text);
    const dayLimits = ruleLimits(missedTexts);
    const ifFollowed = !d.followedAll && limitsActive(dayLimits)
      ? replayWithRules(tradesByDay.get(date) || [], dayLimits)
      : null;
    const bucket = d.followedAll ? followed : missed;
    bucket.days += 1;
    bucket.totalPL += pnl;
    bucket.ifFollowedPL += ifFollowed ?? pnl;
    return [{ date, followed: d.followedAll, pnl, ifFollowed, note: d.note }];
  });
  for (const bucket of [followed, missed]) {
    bucket.totalPL = Math.round(bucket.totalPL * 100) / 100;
    bucket.avgPL = bucket.days ? Math.round((bucket.totalPL / bucket.days) * 100) / 100 : 0;
    bucket.ifFollowedPL = Math.round(bucket.ifFollowedPL * 100) / 100;
  }

  return {
    playbook: {
      id: playbook.id,
      name: playbook.name,
      strategyCount: playbook.strategies.length,
      tickers: playbook.tickers,
    },
    followed,
    missed,
    recent: rows,
    limits: canReplay ? limits : null,
    totalDays: days.length,
  };
}
