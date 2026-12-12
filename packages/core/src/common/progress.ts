import type { RepoInfoFragment } from "../graphql/generated/repo.js";
import type { UserInfoQuery } from "../graphql/generated/stats.js";

/** Resumable state for a single card, with credentials supplied afresh on each request. */
export interface RequestProgress {
  state: {
    stars?: {
      user: NonNullable<UserInfoQuery["user"]>;
      total: number;
      pages: number;
      next: string | null;
    };
    searches?: Record<string, number>;
    contributions?: number;
    ranges?: {
      pending: Array<[number, number]>;
      size: number;
      retries: number;
    };
    retry?: { startPAT: number; attempt: number; temporaryFailures: number };
    pinRepository?: RepoInfoFragment;
    patDetails?: Record<string, unknown>;
  };
  beforeAttempt(): void;
  pause(): never;
  addRepo(name: string): void;
  repoCount(): Promise<number>;
}
