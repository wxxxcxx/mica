import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Progressive Blur (Magic UI): stacked masked backdrop-filter layers,
 * weakest at the inner edge, strongest at the scrollport edge.
 *
 * The container must stay free of backdrop-filter / mask / opacity /
 * filter: any of those makes it a backdrop root, and the layers inside
 * would then only blur the (transparent) container interior instead of
 * the scrolled content beneath. Visibility is toggled with the `on`
 * class (visibility, not opacity) for the same reason.
 */
export interface ProgressiveBlurProps {
  className?: string;
  height?: string;
  position?: "top" | "bottom" | "both";
  blurLevels?: number[];
  children?: React.ReactNode;
}

export const ProgressiveBlur = React.forwardRef<HTMLDivElement, ProgressiveBlurProps>(
  function ProgressiveBlur(
    {
      className,
      height = "30%",
      position = "bottom",
      blurLevels = [0.5, 1, 2, 4, 8, 16, 32, 64],
      children,
    },
    ref,
  ) {
    const step = 100 / blurLevels.length;

    const maskFor = (index: number): string => {
      if (position === "both") {
        return "linear-gradient(rgba(0,0,0,0) 0%, rgba(0,0,0,1) 5%, rgba(0,0,0,1) 95%, rgba(0,0,0,0) 100%)";
      }
      const direction = position === "bottom" ? "to bottom" : "to top";
      if (index === 0) {
        return `linear-gradient(${direction}, rgba(0,0,0,0) 0%, rgba(0,0,0,1) ${step}%, rgba(0,0,0,1) ${step * 2}%, rgba(0,0,0,0) ${step * 3}%)`;
      }
      if (index === blurLevels.length - 1) {
        return `linear-gradient(${direction}, rgba(0,0,0,0) ${100 - step}%, rgba(0,0,0,1) 100%)`;
      }
      const start = index * step;
      return `linear-gradient(${direction}, rgba(0,0,0,0) ${start}%, rgba(0,0,0,1) ${start + step}%, rgba(0,0,0,1) ${start + step * 2}%, rgba(0,0,0,0) ${start + step * 3}%)`;
    };

    return (
      <div
        ref={ref}
        aria-hidden="true"
        className={cn(
          "progressive-blur pointer-events-none absolute inset-x-0 z-20",
          position === "top" ? "top-0" : position === "bottom" ? "bottom-0" : "inset-y-0",
          className,
        )}
        style={{ height: position === "both" ? "100%" : height }}
      >
        {blurLevels.map((blur, index) => (
          <div
            key={index}
            className="absolute inset-0"
            style={{
              zIndex: index + 1,
              backdropFilter: `blur(${blur}px)`,
              WebkitBackdropFilter: `blur(${blur}px)`,
              maskImage: maskFor(index),
              WebkitMaskImage: maskFor(index),
            }}
          />
        ))}
        {children}
      </div>
    );
  },
);
