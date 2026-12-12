import { useMemo } from "react";

import {
  DEMO_GIST,
  DEMO_REPO,
  DEMO_USER,
  DEMO_WAKATIME_USER,
  ORIGIN,
} from "../../constants";
import { CardType } from "../models/CardType";
import type { CardUrlBuilder } from "../models/CardUrl";

/** Per-card metadata for the final display stage. */
export interface CardDescriptor {
  /** Sample identity shown to guests (e.g. a sample username or repo). */
  guestHint: string;
  /** URL the card image links to when clicked. */
  link: string;
}

interface UseCardDescriptorOptions {
  selectedCard: CardType;
  /** Themed builder used to derive the stats/top-langs card link. */
  themeBuilder: CardUrlBuilder;
  repo: string;
  userId: string;
  wakatimeUser: string;
  gist: string;
}

/**
 * Resolve the per-card metadata (guest hint + link) for the display stage.
 */
export function useCardDescriptor({
  selectedCard,
  themeBuilder,
  repo,
  userId,
  wakatimeUser,
  gist,
}: UseCardDescriptorOptions): CardDescriptor {
  return useMemo<CardDescriptor>(() => {
    const pinRepo = repo.includes("/") ? repo : `${userId}/${repo}`;
    const statsCardLink = themeBuilder.toApiUrl(ORIGIN);

    const descriptors: Record<CardType, CardDescriptor> = {
      [CardType.STATS]: {
        guestHint: `username "${DEMO_USER}"`,
        link: statsCardLink,
      },
      [CardType.TOP_LANGS]: {
        guestHint: `username "${DEMO_USER}"`,
        link: statsCardLink,
      },
      [CardType.PIN]: {
        guestHint: `repo "${DEMO_REPO}"`,
        link: `https://github.com/${pinRepo}`,
      },
      [CardType.GIST]: {
        guestHint: `Gist ID "${DEMO_GIST}"`,
        link: `https://gist.github.com/${encodeURIComponent(gist)}`,
      },
      [CardType.WAKATIME]: {
        guestHint: `WakaTime username "${DEMO_WAKATIME_USER}"`,
        link: `https://wakatime.com/@${wakatimeUser}`,
      },
    };

    return descriptors[selectedCard];
  }, [selectedCard, themeBuilder, repo, userId, gist, wakatimeUser]);
}
