/** The server answered, and said no. */
export class ConnectRefusedError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ConnectRefusedError';
    this.code = code;
  }
}

const FINAL_REASONS: Record<string, string> = {
  invite_required: 'This server only lets in players with an invite link',
  join_token_expired: 'This invite link has expired. Ask for a new one',
  invalid_token: 'The server did not accept this invite link',
  protocol_mismatch: 'The game was updated. Reload the page'
};

export interface ConnectFailure {
  message: string;
  /** False when trying again cannot help. */
  retry: boolean;
}

/** What to tell the player about a failed connection attempt. */
export const describeConnectFailure = (error: unknown): ConnectFailure => {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'server_full') {
    return { message: `Server full: ${message}`, retry: true };
  }
  const final = typeof code === 'string' ? FINAL_REASONS[code] : undefined;
  return final ? { message: final, retry: false } : { message, retry: true };
};
