'use client';

import React from 'react';

interface RadarMiniMapProps {
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  progress: number;
  mistLevel: number;
  totalDistanceM: number;
  splitDistancesM?: readonly number[];
  showProgressStrip?: boolean;
  label?: string;
}

/**
 * Isolated Canvas 2D heading-up radar viewport (drawn directly from the animation loop
 * with zero per-frame React state re-renders) + thin stage progress strip beneath.
 */
export default function RadarMiniMap({
  canvasRef,
  progress,
  mistLevel,
  totalDistanceM,
  splitDistancesM = [],
  showProgressStrip = true,
  label = 'Stage Radar',
}: RadarMiniMapProps) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const fillColor = mistLevel > 0.35 ? '#B7D3E3' : '#E0A82E';

  return (
    <div className="mt-2 flex flex-col items-center">
      <div className="relative w-[168px] h-[168px] shrink-0">
        <canvas
          ref={canvasRef}
          width={168}
          height={168}
          className="block w-[168px] h-[168px]"
          role="img"
          aria-label={`Heading-up ${label} radar at ${Math.round(clamped * 100)} percent progress`}
        />
      </div>

      {showProgressStrip && (
        <div
          className="relative mt-2 h-[3.5px] w-full rounded-full bg-white/14 overflow-visible"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-full transition-[width] duration-100"
            style={{
              width: `${(clamped * 100).toFixed(2)}%`,
              backgroundColor: fillColor,
            }}
          />
          {splitDistancesM.map((distM) => {
            const frac = totalDistanceM > 0 ? Math.min(1, Math.max(0, distM / totalDistanceM)) : 0;
            const passed = clamped >= frac;
            return (
              <span
                key={distM}
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[2px] h-[7px] rounded-full"
                style={{
                  left: `${(frac * 100).toFixed(2)}%`,
                  backgroundColor: passed ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.34)',
                }}
              />
            );
          })}
          <span
            className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-[5px] h-[5px] rounded-full border border-[#181412]"
            style={{ backgroundColor: '#e0f2fe' }}
          />
        </div>
      )}
    </div>
  );
}
