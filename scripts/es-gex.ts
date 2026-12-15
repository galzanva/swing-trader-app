import { prisma } from '../lib/db/prisma';
import { reportJson, buildEsGex } from '../lib/plan/es-report';

function nyMinutes(date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  const [hour, minute] = parts.split(':').map(Number);
  return hour * 60 + minute;
}

async function waitUntil(hhmm: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) throw new Error('--run-at expects HH:MM in America/New_York, for example 09:10');
  const target = Number(match[1]) * 60 + Number(match[2]);
  if (target < 0 || target >= 24 * 60) throw new Error('--run-at expects HH:MM in America/New_York, for example 09:10');
  while (nyMinutes() < target) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
}

async function main() {
  const at = process.argv.indexOf('--run-at');
  if (at >= 0) await waitUntil(process.argv[at + 1] || '');
  const user = await prisma.schwabConnection.findFirst({
    select: { userId: true },
    orderBy: { updatedAt: 'desc' },
  });
  if (!user) throw new Error('Connect Schwab before running the GEX report.');
  const { report } = await buildEsGex(user.userId, {
    expiryScope: process.argv.includes('--0dte') ? '0dte' : process.argv.includes('--all-expirations') ? 'all' : 'monthly',
    gammaModel: process.argv.includes('--naive') ? 'naive' : 'intraday',
    proxy: process.argv.includes('--proxy'),
  });
  process.stdout.write(`${report.text}\n\n${JSON.stringify(reportJson(report), null, 2)}\n`);
}

main()
  .catch((error) => {
    const message = error instanceof Error ? error.message : 'GEX run failed';
    process.stdout.write(`${message}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
