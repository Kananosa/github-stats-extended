import { useEffect, useState } from "react";
import type { JSX } from "react";
import { FaGithub as GithubIcon } from "react-icons/fa";

import {
  GITHUB_PRIVATE_AUTH_URL,
  GITHUB_PUBLIC_AUTH_URL,
  WORKERS,
} from "../../../../constants";
import { Button } from "../../../components/Generic/Button";

import { LoginBox } from "./LoginBox";

interface LoginOptionsProps {
  onContinueAsGuest: () => void;
}

export function LoginOptions(props: LoginOptionsProps): JSX.Element {
  const { onContinueAsGuest } = props;

  const [enabled, setEnabled] = useState<boolean | null>(WORKERS ? null : true);
  useEffect(() => {
    if (!WORKERS) {
      return undefined;
    }
    const controller = new AbortController();
    void fetch("/api/oauth/availability", { signal: controller.signal })
      .then(async (response) => {
        const info = (await response.json()) as { enabled: boolean };
        if (!controller.signal.aborted) {
          setEnabled(response.ok && info.enabled);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setEnabled(false);
        }
      });
    return (): void => {
      controller.abort();
    };
  }, []);

  return (
    <LoginBox>
      {enabled === false && (
        <p className="mb-4" role="status">
          GitHub sign-in is unavailable on this instance. You can continue as a
          guest.
        </p>
      )}
      {enabled && (
        <>
          <div className="flex flex-wrap items-center gap-4 mb-4">
            <a className="max-w-full" href={GITHUB_PUBLIC_AUTH_URL}>
              <Button
                variant="primary"
                className="h-12 flex justify-center items-center w-[260px] max-w-full"
              >
                <GithubIcon className="w-6 h-6" />
                GitHub Public Access
              </Button>
            </a>
            <p className="text-sm text-base-content/80 flex-1">
              Generate stats based on your contributions in public repositories.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 mb-4">
            <a className="max-w-full" href={GITHUB_PRIVATE_AUTH_URL}>
              <Button
                variant="soft"
                className="h-12 flex justify-center items-center w-[260px] max-w-full"
              >
                <GithubIcon className="w-6 h-6" />
                GitHub Private Access
              </Button>
            </a>
            <p className="text-sm text-base-content/80 flex-1">
              Include contributions from private repositories for more complete
              and accurate stats.
            </p>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <Button
          variant="soft"
          className="h-12 flex justify-center items-center w-[260px] max-w-full"
          onClick={onContinueAsGuest}
        >
          Continue as Guest
        </Button>
        <p className="text-sm text-base-content/80 flex-1">
          Explore options using sample data. Insert your own username in the
          last step.
        </p>
      </div>
    </LoginBox>
  );
}
