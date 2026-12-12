import {
  api,
  gist,
  pin,
  topLangs,
  wakatime,
} from "@stats-organization/github-readme-stats-core";
import type { ApiResult } from "@stats-organization/github-readme-stats-core";

/** Core's API handlers are JavaScript, so their generated declarations mark query fields as required. */
type CardHandler = (
  query: Record<string, string>,
  pat?: null,
  resolveData?: () => Promise<unknown>,
) => Promise<ApiResult>;

/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- the runtime adapters below satisfy TypeScript's generated core declarations */
const CARD_HANDLERS: Record<string, CardHandler | undefined> = {
  "/api": api as unknown as CardHandler,
  "/api/gist": gist as unknown as CardHandler,
  "/api/pin": pin as unknown as CardHandler,
  "/api/top-langs": topLangs as unknown as CardHandler,
  "/api/wakatime": wakatime as unknown as CardHandler,
};
/* eslint-enable @typescript-eslint/no-unnecessary-type-assertion */

/**
 * Renders a card in the browser from the URL the wizard built for it.
 * The wizard's PAT arrives through `loadConfigFromEnv` instead.
 *
 * @param url - Absolute card URL, e.g. `https://host/api/top-langs?username=x`.
 * @param resolveData Supplies an authenticated Worker snapshot when available.
 * @returns The rendered card, or the rendered error card when a param is rejected.
 * @throws When `url` is not one of the card endpoints.
 */
export async function renderCard(
  url: string,
  resolveData?: () => Promise<unknown>,
): Promise<ApiResult> {
  const { pathname, searchParams } = new URL(url);

  const handler = CARD_HANDLERS[pathname];
  if (!handler) {
    throw new Error(`No card renderer for "${pathname}"`);
  }

  return handler(Object.fromEntries(searchParams), null, resolveData);
}
