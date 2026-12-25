import { WebClient } from "@slack/web-api";

import { config } from "./config.js";

/**
 * How long a request may take. Without a limit a connection that stalls holds
 * the nightly run open, and with it the lock that every later night waits for.
 */
const TIMEOUT_MS = 60_000;

let _webClient: WebClient;
export function getWebClient() {
  if (_webClient) return _webClient;

  const { token } = config;
  return (_webClient = new WebClient(token, {
    timeout: TIMEOUT_MS,
    // By default the error of a failed request carries the request, and the
    // request carries the token. An error nobody catches is printed whole, so
    // one evening without a network put the token in the log in plain text.
    attachOriginalToWebAPIRequestError: false,
  }));
}

export async function authTest() {
  return getWebClient().auth.test();
}
