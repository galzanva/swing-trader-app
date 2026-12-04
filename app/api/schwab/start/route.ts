import { getServerSession } from 'next-auth';
import { NextRequest, NextResponse } from 'next/server';
import { authOptions } from '@/lib/auth';
import { schwabAuthorizeUrl } from '@/lib/schwab/oauth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    const login = new URL('/login', req.url);
    login.searchParams.set('callbackUrl', '/gex');
    return NextResponse.redirect(login);
  }
  const returnTo = new URL('/gex', req.nextUrl.origin).toString();
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || req.nextUrl.host;
  try {
    return NextResponse.redirect(schwabAuthorizeUrl(host, session.user.id, returnTo));
  } catch (error) {
    const plan = new URL('/gex', req.url);
    plan.searchParams.set('schwab', 'error');
    plan.searchParams.set('message', error instanceof Error ? error.message : 'Could not start Schwab login.');
    return NextResponse.redirect(plan);
  }
}
