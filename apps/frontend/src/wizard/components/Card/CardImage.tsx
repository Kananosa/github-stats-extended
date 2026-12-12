import { clsx } from "clsx";
import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";

import { ORIGIN, WORKERS } from "../../../constants";
import type { CardUrlBuilder } from "../../models/CardUrl";

import { SvgInline } from "./SvgInline";

interface CardImageProps {
  card: CardUrlBuilder;
  stage: number;
  compact?: boolean;
  className?: string;
  onReady?: (ready: boolean) => void;
  /** Forwarded to `SvgInline`'s shadow-root host. */
  ref?: Ref<HTMLDivElement>;
}

export const CardImage = ({
  card,
  stage,
  compact = false,
  className,
  onReady,
  ref,
}: CardImageProps) => {
  // `client=wizard` marks requests coming from the wizard preview.
  const fullImageSrc = card.client("wizard").toApiUrl(ORIGIN);

  // Mount theme previews as they approach the viewport. A signed-in theme grid
  // can contain hundreds of distinct cards, each backed by a Worker invocation.
  const lazy = WORKERS && stage === 3;
  const [visible, setVisible] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = hostRef.current;
    if (!lazy || !node) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "150px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [lazy]);

  return (
    <div ref={hostRef} className={clsx("w-full relative", className)}>
      {lazy && !visible ? (
        <div
          aria-hidden="true"
          className="skeleton w-[450px] max-w-full h-[245px]"
        />
      ) : (
        <SvgInline
          className="object-cover max-w-full"
          onReady={onReady}
          url={fullImageSrc}
          compact={compact}
          stage={stage}
          ref={ref}
        />
      )}
    </div>
  );
};
