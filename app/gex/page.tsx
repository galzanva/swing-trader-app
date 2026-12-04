import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import AppShell from '../components/app-shell';
import PlanClient from '../plan/plan-client';

export const maxDuration = 60;

export default async function GexPage() {
  const session = await getServerSession(authOptions);
  if (!session) redirect('/login');

  return (
    <AppShell session={session}>
      <PlanClient />
    </AppShell>
  );
}
