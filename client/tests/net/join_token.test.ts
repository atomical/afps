import { describe, expect, it, vi } from 'vitest';
import { ConnectRefusedError, describeConnectFailure } from '../../src/net/connect_refused';
import { createTokenSource, readInviteToken } from '../../src/net/join_token';

const respond = (status: number, payload: unknown) =>
  vi.fn(async () => ({
    ok: status === 200,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload)
  }));

describe('join tokens', () => {
  it('reads the token from an invite link', () => {
    expect(readInviteToken('#join=v1.123.ab.cd')).toBe('v1.123.ab.cd');
    expect(readInviteToken('#other=1&join=abc')).toBe('abc');
    expect(readInviteToken('#join=')).toBeUndefined();
    expect(readInviteToken('')).toBeUndefined();
  });

  it('uses an invite without asking the server', async () => {
    const fetcher = respond(200, { joinToken: 'fresh' });
    const source = createTokenSource({ signalingUrl: 'https://game.test', hash: () => '#join=invite', fetcher });
    await expect(source()).resolves.toBe('invite');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('asks for a fresh token every time otherwise', async () => {
    const fetcher = respond(200, { joinToken: 'fresh' });
    const source = createTokenSource({ signalingUrl: 'https://game.test/', hash: () => '', fetcher });
    await expect(source()).resolves.toBe('fresh');
    await source();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledWith('https://game.test/join-token', { method: 'POST' });
  });

  it('uses the page address and the browser by default', async () => {
    window.location.hash = '';
    const fetchMock = respond(200, { joinToken: 'fresh' });
    vi.stubGlobal('fetch', fetchMock);
    const source = createTokenSource({ signalingUrl: 'https://game.test' });
    await expect(source()).resolves.toBe('fresh');
    window.location.hash = '#join=invite';
    await expect(source()).resolves.toBe('invite');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    window.location.hash = '';
    vi.unstubAllGlobals();
  });

  it('can use another issuer', async () => {
    const fetcher = respond(200, { joinToken: 'fresh' });
    await createTokenSource({
      signalingUrl: 'https://game.test',
      joinTokenUrl: 'https://site.test/token',
      hash: () => '',
      fetcher
    })();
    expect(fetcher).toHaveBeenCalledWith('https://site.test/token', { method: 'POST' });
  });

  it('says when the server only takes invited players', async () => {
    const source = createTokenSource({
      signalingUrl: 'https://game.test',
      hash: () => '',
      fetcher: respond(401, { error: 'missing_auth' })
    });
    const failure = describeConnectFailure(await source().catch((error: unknown) => error));
    expect(failure).toEqual({ message: 'This server only lets in players with an invite link', retry: false });
  });

  it('rejects other failures and malformed responses', async () => {
    const run = (status: number, payload: unknown) =>
      createTokenSource({ signalingUrl: 'https://game.test', hash: () => '', fetcher: respond(status, payload) })();
    await expect(run(500, {})).rejects.toThrow('Join token request failed: 500');
    await expect(run(200, {})).rejects.toThrow('Invalid join token response');
    await expect(run(200, null)).rejects.toThrow('Invalid join token response');
  });
});

describe('describeConnectFailure', () => {
  it('keeps trying when the server is full', () => {
    expect(
      describeConnectFailure(new ConnectRefusedError('server_full', 'all 16 player slots are taken'))
    ).toEqual({ message: 'Server full: all 16 player slots are taken', retry: true });
  });

  it('gives up when a retry cannot help', () => {
    for (const code of ['join_token_expired', 'invalid_token', 'protocol_mismatch', 'invite_required']) {
      expect(describeConnectFailure(new ConnectRefusedError(code, 'x')).retry).toBe(false);
    }
  });

  it('passes other errors through', () => {
    expect(describeConnectFailure(new Error('boom'))).toEqual({ message: 'boom', retry: true });
    expect(describeConnectFailure('boom')).toEqual({ message: 'boom', retry: true });
    expect(describeConnectFailure(null)).toEqual({ message: 'null', retry: true });
    expect(describeConnectFailure(new ConnectRefusedError('other', 'why'))).toEqual({ message: 'why', retry: true });
  });
});
