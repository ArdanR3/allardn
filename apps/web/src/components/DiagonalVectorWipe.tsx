"use client";

import { useEffect } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

export interface DiagonalWipeState {
  active: boolean;
  label: string;
  accent: "crimson" | "cyan" | "amber";
  id: number;
}

interface DiagonalVectorWipeProps {
  wipe: DiagonalWipeState | null;
  onMidpoint?: () => void;
  onComplete?: () => void;
}

const ACCENT_PALETTE: Record<
  DiagonalWipeState["accent"],
  { fill: string; shadow: string }
> = {
  crimson: { fill: "#DC143C", shadow: "#811338" },
  cyan: { fill: "#56C7D7", shadow: "#3B9497" },
  amber: { fill: "#E59D35", shadow: "#B8741C" },
};

/**
 * Full-viewport diagonal broadcast vector wipe inspired by Sweet Justice Sound.
 * Sweeps bottom-left to top-right with a die-cut broadcast tape shuttle emblem.
 * Respects `prefers-reduced-motion` with a gentle 140ms opacity cross-fade.
 */
export function DiagonalVectorWipe({
  wipe,
  onMidpoint,
  onComplete,
}: DiagonalVectorWipeProps) {
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!wipe?.active) return;

    const midDelay = reducedMotion ? 70 : 280;
    const endDelay = reducedMotion ? 160 : 660;

    const midTimer = setTimeout(() => {
      onMidpoint?.();
    }, midDelay);

    const endTimer = setTimeout(() => {
      onComplete?.();
    }, endDelay);

    return () => {
      clearTimeout(midTimer);
      clearTimeout(endTimer);
    };
  }, [wipe, reducedMotion, onMidpoint, onComplete]);

  const colors = wipe ? ACCENT_PALETTE[wipe.accent] : ACCENT_PALETTE.crimson;

  return (
    <AnimatePresence>
      {wipe?.active && (
        <div
          key={wipe.id}
          aria-hidden="true"
          data-testid="diagonal-vector-wipe"
          className="pointer-events-none fixed inset-0 z-[90] overflow-hidden"
        >
          {reducedMotion ? (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 0.88, 0] }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className="absolute inset-0 bg-[#0C0709]"
            />
          ) : (
            <>
              {/* Diagonal Skewed Broadcast Curtain */}
              <motion.div
                initial={{ x: "-130%", y: "45%" }}
                animate={{
                  x: ["-130%", "0%", "130%"],
                  y: ["45%", "0%", "-45%"],
                }}
                transition={{
                  duration: 0.66,
                  times: [0, 0.45, 1],
                  ease: [0.22, 1, 0.36, 1],
                }}
                className="absolute -inset-x-[35vw] -inset-y-[35vh] -rotate-[18deg] bg-[#0C0709]"
              >
                {/* Leading White-Crimson-Accent Diagonal Edge Bars */}
                <div className="absolute inset-y-0 right-0 flex w-14 flex-row">
                  <div className="h-full w-4 bg-white" />
                  <div className="h-full w-6 bg-[#DC143C]" />
                  <div className="h-full w-4" style={{ backgroundColor: colors.fill }} />
                </div>
                <div className="absolute inset-y-0 left-0 flex w-10 flex-row">
                  <div className="h-full w-3 bg-[#DC143C]" />
                  <div className="h-full w-2 bg-white" />
                </div>
              </motion.div>

              {/* Center Broadcast Tape Reel / Media Shuttle Emblem Gliding Along Flight Axis */}
              <motion.div
                initial={{ x: "-48vw", y: "34vh", scale: 0.88, opacity: 0 }}
                animate={{
                  x: ["-48vw", "0vw", "52vw"],
                  y: ["34vh", "0vh", "-34vh"],
                  scale: [0.88, 1.04, 0.94],
                  opacity: [0, 1, 1, 0],
                }}
                transition={{
                  duration: 0.66,
                  times: [0, 0.42, 0.65, 1],
                  ease: [0.22, 1, 0.36, 1],
                }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <div className="relative flex items-center gap-4">
                  <svg
                    width="156"
                    height="104"
                    viewBox="0 0 156 104"
                    fill="none"
                    className="drop-shadow-[0_18px_36px_rgba(0,0,0,0.55)]"
                  >
                    {/* Die-cut white outer sticker shell */}
                    <path
                      d="M12 68L142 12L118 92L74 72L52 90L54 64L12 68Z"
                      fill="#FFFFFF"
                      stroke="#FFFFFF"
                      strokeWidth="12"
                      strokeLinejoin="round"
                    />
                    {/* Main shuttle wing */}
                    <path d="M12 68L142 12L118 92L74 72L12 68Z" fill={colors.fill} />
                    {/* Inner fold shadow */}
                    <path d="M54 64L142 12L74 72L52 90L54 64Z" fill={colors.shadow} />
                    {/* Broadcast tape reel emblem */}
                    <circle cx="88" cy="48" r="14" fill="#0C0709" stroke="#FFFFFF" strokeWidth="3" />
                    <circle cx="88" cy="48" r="5" fill="#DC143C" />
                    <circle cx="52" cy="57" r="7" fill="#0C0709" stroke="#FFFFFF" strokeWidth="2.5" />
                    <circle cx="52" cy="57" r="2.2" fill="#FFFFFF" />
                  </svg>

                  {wipe.label && (
                    <span className="font-mono-tech rounded border border-white/30 bg-[#0C0709]/95 px-3 py-1.5 text-xs font-semibold uppercase tracking-[0.22em] text-white shadow-lg">
                      {wipe.label}
                    </span>
                  )}
                </div>
              </motion.div>
            </>
          )}
        </div>
      )}
    </AnimatePresence>
  );
}
