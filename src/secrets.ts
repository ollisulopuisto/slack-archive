/** A Slack token as it may be printed: recognisable, not reusable. */
export function redactToken(token: string | undefined | null): string {
  if (!token) return "(none)";

  if (token.length < 10) return "(redacted)";

  return `${token.slice(0, 5)}…${token.slice(-4)}`;
}

/**
 * Text with every Slack token in it made unusable.
 *
 * The last thing an error goes through on its way to a log. Nothing is meant
 * to put a token in one, and an HTTP library did.
 */
export function withoutTokens(text: string): string {
  return text.replace(/\bxox[a-z][.\w-]*/gi, (token) => redactToken(token));
}
