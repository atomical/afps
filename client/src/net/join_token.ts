import type { FetchLike } from './types';
import { ConnectRefusedError } from './connect_refused';

export type TokenSource = () => Promise<string | undefined>;

/** Token from an invite link: `https://play.example.com/#join=<token>`. The fragment never reaches web server logs. */
export const readInviteToken = (hash: string): string | undefined =>
  new URLSearchParams(hash.replace(/^#/, '')).get('join')?.trim() || undefined;

/**
 * Where a published page gets its permission to join, so that it does not have to contain the server's
 * auth token. An invite link wins; otherwise the server (or another issuer) is asked for a fresh token
 * before every connection.
 */
export const createTokenSource = ({
  signalingUrl,
  joinTokenUrl,
  hash = () => window.location.hash,
  fetcher = (input, init) => fetch(input, init)
}: {
  signalingUrl: string;
  joinTokenUrl?: string;
  hash?: () => string;
  fetcher?: FetchLike;
}): TokenSource => async () => {
  const invite = readInviteToken(hash());
  if (invite) {
    return invite;
  }
  const url = joinTokenUrl || `${signalingUrl.replace(/\/+$/, '')}/join-token`;
  const response = await fetcher(url, { method: 'POST' });
  if (response.status === 401 || response.status === 403) {
    throw new ConnectRefusedError('invite_required', 'the server did not issue a join token');
  }
  if (!response.ok) {
    throw new Error(`Join token request failed: ${response.status}`);
  }
  const payload = (await response.json()) as { joinToken?: unknown } | null;
  if (typeof payload?.joinToken !== 'string' || !payload.joinToken) {
    throw new Error('Invalid join token response');
  }
  return payload.joinToken;
};
