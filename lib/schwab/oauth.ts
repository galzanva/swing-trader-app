import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { PlanSourceError } from '@/lib/plan/errors';

const AUTHORIZE_URL = 'https://api.schwabapi.com/v1/oauth/authorize';
const TOKEN_URL = 'https://api.schwabapi.com/v1/oauth/token';
const PRODUCTION_CALLBACK = 'https://tradingdzen.com/api/schwab/callback';
const LOCAL_CALLBACK = 'https://127.0.0.1:8182/api/schwab/callback';
const STATE_TTL_MS = 15 * 60 * 1000;
const REFRESH_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const RETURN_ORIGINS = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://tradingdzen.com',
  'https://www.tradingdzen.com',
]);

export function schwabCredentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.SCHWAB_CLIENT_ID;
  const clientSecret = process.env.SCHWAB_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PlanSourceError('SCHWAB_CLIENT_ID and SCHWAB_CLIENT_SECRET are not set.');
  }
  return { clientId, clientSecret };
}

function signingSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET;
  if (!secret) throw new PlanSourceError('NEXTAUTH_SECRET is not set.');
  return secret;
}

/** The redirect must be one of the URLs registered on the Schwab app, byte for byte. */
export function schwabRedirectUri(host: string): string {
  const hostname = host.split(':')[0];
  if (hostname === 'tradingdzen.com' || hostname === 'www.tradingdzen.com') return PRODUCTION_CALLBACK;
  const configured = (process.env.SCHWAB_CALLBACK_URL || '').split(',')[0]?.trim();
  if (!configured) return LOCAL_CALLBACK;
  const url = new URL(configured);
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/api/schwab/callback';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function schwabAuthorizeUrl(host: string, userId: string, returnTo: string): string {
  const redirectUri = schwabRedirectUri(host);
  const { clientId } = schwabCredentials();
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', signState({ userId, returnTo, redirectUri }));
  return url.toString();
}

interface LoginState {
  userId: string;
  returnTo: string;
  redirectUri: string;
}

export function signState(state: LoginState): string {
  const body = Buffer.from(JSON.stringify({ ...state, exp: Date.now() + STATE_TTL_MS })).toString('base64url');
  const signature = createHmac('sha256', signingSecret()).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function readState(state: string): LoginState {
  const [body, signature] = state.split('.');
  if (!body || !signature) throw new PlanSourceError('Schwab returned an invalid login state.');
  const expected = createHmac('sha256', signingSecret()).update(body).digest('base64url');
  const actual = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
    throw new PlanSourceError('Schwab login state did not match.');
  }
  const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LoginState & { exp: number };
  if (!parsed.exp || parsed.exp < Date.now()) throw new PlanSourceError('Schwab login expired. Connect again.');
  const returnUrl = new URL(parsed.returnTo);
  if (!RETURN_ORIGINS.has(returnUrl.origin) || (returnUrl.pathname !== '/gex' && returnUrl.pathname !== '/plan')) {
    throw new PlanSourceError('Schwab login returned to an unknown page.');
  }
  if (parsed.redirectUri !== PRODUCTION_CALLBACK && parsed.redirectUri !== schwabRedirectUri('127.0.0.1:8182')) {
    throw new PlanSourceError('Schwab login used an unregistered callback.');
  }
  return { userId: parsed.userId, returnTo: parsed.returnTo, redirectUri: parsed.redirectUri };
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(body: URLSearchParams): Promise<TokenResponse> {
  const { clientId, clientSecret } = schwabCredentials();
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
    cache: 'no-store',
  });
  const text = await response.text();
  let parsed: TokenResponse = {};
  try {
    parsed = text ? JSON.parse(text) as TokenResponse : {};
  } catch {
    parsed = {};
  }
  if (!response.ok || !parsed.access_token) {
    const detail = parsed.error_description || parsed.error || text.slice(0, 180) || response.statusText;
    throw new PlanSourceError(`Schwab did not return a token (${response.status}): ${detail}`);
  }
  return parsed;
}

async function saveTokens(userId: string, token: TokenResponse, previousRefresh: string | null): Promise<void> {
  if (!token.access_token) throw new PlanSourceError('Schwab did not return an access token.');
  const refreshToken = token.refresh_token || previousRefresh;
  if (!refreshToken) throw new PlanSourceError('Schwab did not return a refresh token. Connect again.');
  const accessMs = Math.max(60, token.expires_in || 1800) * 1000;
  await prisma.schwabConnection.upsert({
    where: { userId },
    create: {
      userId,
      accessToken: token.access_token,
      refreshToken,
      accessExpiresAt: new Date(Date.now() + accessMs),
      refreshExpiresAt: new Date(Date.now() + REFRESH_LIFETIME_MS),
      scope: token.scope || null,
    },
    update: {
      accessToken: token.access_token,
      refreshToken,
      accessExpiresAt: new Date(Date.now() + accessMs),
      refreshExpiresAt: new Date(Date.now() + REFRESH_LIFETIME_MS),
      scope: token.scope || null,
    },
  });
}

export async function exchangeSchwabCode(userId: string, code: string, redirectUri: string): Promise<void> {
  const token = await tokenRequest(new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  }));
  await saveTokens(userId, token, null);
}

export async function schwabAccessToken(userId: string): Promise<string> {
  const row = await prisma.schwabConnection.findUnique({ where: { userId } });
  if (!row) throw new PlanSourceError('Connect Schwab before running the plan.');
  if (row.refreshExpiresAt.getTime() <= Date.now()) {
    await prisma.schwabConnection.delete({ where: { userId } });
    throw new PlanSourceError('Schwab access expired. Connect again.');
  }
  if (row.accessExpiresAt.getTime() - Date.now() > 60_000) return row.accessToken;
  return refreshSchwabAccess(userId);
}

export async function refreshSchwabAccess(userId: string): Promise<string> {
  const row = await prisma.schwabConnection.findUnique({ where: { userId } });
  if (!row) throw new PlanSourceError('Connect Schwab before running the plan.');
  try {
    const token = await tokenRequest(new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: row.refreshToken,
    }));
    await saveTokens(userId, token, row.refreshToken);
    return token.access_token as string;
  } catch (error) {
    await prisma.schwabConnection.delete({ where: { userId } }).catch(() => undefined);
    throw error;
  }
}

export async function schwabConnected(userId: string): Promise<boolean> {
  const row = await prisma.schwabConnection.findUnique({
    where: { userId },
    select: { refreshExpiresAt: true },
  });
  return Boolean(row && row.refreshExpiresAt.getTime() > Date.now());
}
