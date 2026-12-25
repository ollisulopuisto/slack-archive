/** Slack's own word for what went wrong, e.g. `channel_not_found`. */
export function slackErrorCode(error: unknown): string | undefined {
  const code = (error as any)?.data?.error;
  return typeof code === "string" ? code : undefined;
}
