export class TradeError extends Error {
  /** status: the upstream HTTP status of an UPSTREAM_HTTP_ERROR. */
  constructor(public readonly code: string, message: string, public readonly retryAfterSeconds?: number, public readonly status?: number) {
    super(message);
    this.name = 'TradeError';
  }
}
