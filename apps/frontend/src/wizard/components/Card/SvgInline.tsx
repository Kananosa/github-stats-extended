import { loadConfigFromEnv } from "@stats-organization/github-readme-stats-core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX, Ref, RefCallback } from "react";
import { useDispatch } from "react-redux";

import { setShouldMock } from "../../../axios-override.js";
import { WORKERS } from "../../../constants.js";
import {
  useIsAuthenticated,
  useUserKey,
  useUserToken,
} from "../../../redux/selectors/userSelectors.js";
import { logout } from "../../../redux/slices/user.js";
import { renderCard } from "../../renderCard.js";
import {
  SessionExpired,
  fetchWorkerCard,
  renderWorkerPreview,
} from "../../workerPreview.js";

interface SvgInlineProps {
  url: string;
  stage: number;
  compact?: boolean;
  className?: string;
  forceLoading?: boolean;
  onReady?: ((ready: boolean) => void) | undefined;
  /** Receives the shadow-root host, so a caller can reach the rendered `<svg>`. */
  ref?: Ref<HTMLDivElement> | undefined;
}

export function SvgInline(props: SvgInlineProps): JSX.Element {
  const {
    url,
    stage,
    className,
    compact = false,
    forceLoading = false,
    ref,
    onReady,
  } = props;

  const [svg, setSvg] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retry, setRetry] = useState<"continue" | "failed" | "login" | null>(
    null,
  );
  const containerRef = useRef<HTMLDivElement>(null);

  const setContainer = useCallback<RefCallback<HTMLDivElement>>(
    (node) => {
      containerRef.current = node;
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );
  const dispatch = useDispatch();
  const userToken = useUserToken();
  const userKey = useUserKey();
  const isAuthenticated = useIsAuthenticated();

  // provide shouldMock to non-react code in axios-override.js
  useEffect(() => {
    setShouldMock(stage === 0 || !isAuthenticated);
  }, [isAuthenticated, stage]);

  useEffect(() => {
    let isCurrent = true;
    const controller = new AbortController();

    const loadSvg = async () => {
      const config: Record<string, string | undefined> = {
        FETCH_MULTI_PAGE_STARS: WORKERS ? "true" : "10",
        PAT_1: userToken as string, // even if it's null, core's retryer.js needs at least one PAT entry to run
      };

      loadConfigFromEnv(config);

      if (stage === 4) {
        setLoaded(false);
      }
      onReady?.(false);
      setRetry(null);

      let body: string;
      let success: boolean;

      if (
        !WORKERS &&
        isAuthenticated &&
        (!userToken || userToken === "placeholderPAT")
      ) {
        // waiting for backend call to private-access
        return;
      }

      if (stage === 4 && (!isAuthenticated || WORKERS)) {
        const headers = new Headers();
        if (isAuthenticated && userKey) {
          headers.set("X-User-Key", userKey);
        }
        const response = WORKERS
          ? await fetchWorkerCard(url, headers, controller.signal)
          : await fetch(url, {
              headers,
              cache: "no-store",
              signal: controller.signal,
            });
        if (response.status === 202 && WORKERS) {
          if (isCurrent) {
            setRetry("continue");
          }
          return;
        }
        if (!response.ok) {
          throw new Error("Could not load the card preview.");
        }
        body = await response.text();
        success = response.headers.get("X-GSE-Card-Status") !== "error";
      } else {
        const rendered =
          WORKERS && isAuthenticated && userKey && stage > 0
            ? await renderWorkerPreview(url, userKey)
            : await renderCard(url);
        body = rendered.content;
        success = rendered.status === "success";
      }

      if (!isCurrent) {
        return;
      }
      setSvg(body);
      setLoaded(true);
      onReady?.(success);
    };
    void loadSvg().catch((error: unknown) => {
      if (isCurrent) {
        setRetry(error instanceof SessionExpired ? "login" : "failed");
      }
    });

    return () => {
      isCurrent = false;
      controller.abort();
    };
  }, [userToken, userKey, isAuthenticated, url, stage, attempt, onReady]);

  useEffect(() => {
    if (loaded && svg && containerRef.current) {
      // Attach shadow root if not already present
      let shadow = containerRef.current.shadowRoot;
      if (!shadow) {
        shadow = containerRef.current.attachShadow({ mode: "open" });
      }
      // Clear previous content
      shadow.innerHTML = "";
      // Insert SVG
      const wrapper = document.createElement("div");
      wrapper.innerHTML = svg;
      const image = wrapper.querySelector("svg");
      if (image) {
        image.style.maxWidth = "100%";
        image.style.height = "auto";
      }
      shadow.appendChild(wrapper);
    }
  }, [loaded, svg]);

  if (retry === "login") {
    return (
      <p role="alert">
        Your login has expired.{" "}
        <a
          href="/frontend/"
          className="link"
          onClick={() => dispatch(logout({ userKey }))}
        >
          Sign in again
        </a>
        .
      </p>
    );
  }
  if (retry && !forceLoading) {
    const message =
      retry === "continue"
        ? "More data is needed to finish this card."
        : "Could not load the card preview.";
    // The selection and theme grids already wrap their previews in an action.
    if (stage === 1 || stage === 3) {
      return <p role="status">{message} Select to continue.</p>;
    }
    return (
      <div>
        <p role="status">{message}</p>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setAttempt((n) => n + 1);
          }}
        >
          {retry === "continue" ? "Continue generating" : "Retry preview"}
        </button>
      </div>
    );
  }
  if (forceLoading || !loaded) {
    if (compact) {
      return (
        <div
          key="compact-skeleton"
          className="skeleton w-full"
          style={{ paddingBottom: "58%" }}
        />
      );
    }
    // maximum dimensions of cards in SelectCard stage
    return (
      <div className="w-[450px] max-w-full">
        <div key="skeleton" className="skeleton h-[245px] w-full" />
      </div>
    );
  }

  // Render a container div for the shadow DOM
  // Using a different key than the skeletons above to ensure react doesn't reuse the node, which would keep its old shadow DOM content visible.
  return (
    <div
      key="svg-wrapper"
      ref={setContainer}
      id="svg-wrapper"
      className={className}
    />
  );
}
