import { NextRequest, NextResponse } from 'next/server';
import { exchangeSchwabCode, readState } from '@/lib/schwab/oauth';

export const dynamic = 'force-dynamic';

function fail(returnTo: string, message: string) {
  const url = new URL(returnTo);
  url.searchParams.set('schwab', 'error');
  url.searchParams.set('message', message.slice(0, 240));
  return NextResponse.redirect(url);
}

export async function GET(req: NextRequest) {
  const fallback = 'http://localhost:3000/gex';
  const stateParam = req.nextUrl.searchParams.get('state') || '';
  let returnTo = fallback;
  try {
    const state = readState(stateParam);
    returnTo = state.returnTo;
    const denied = req.nextUrl.searchParams.get('error_description') || req.nextUrl.searchParams.get('error');
    if (denied) return fail(returnTo, `Schwab did not authorize the connection: ${denied}`);
    const code = req.nextUrl.searchParams.get('code');
    if (!code) return fail(returnTo, 'Schwab did not return an authorization code.');
    await exchangeSchwabCode(state.userId, code, state.redirectUri);
    const done = new URL(returnTo);
    done.searchParams.set('schwab', 'connected');
    return NextResponse.redirect(done);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not finish the Schwab connection.';
    return fail(returnTo, message);
  }
}
