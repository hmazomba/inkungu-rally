'use client';

import React, { useMemo } from 'react';
import { HOGSBACK_FREE_ROAM_NETWORK } from '@/lib/geo/hogsbackNetworkData';
import { OsmRallySurface } from '@/lib/geo/hogsbackGpkgLoader';

interface FreeRoamMiniMapProps {
  posX: number;
  posZ: number;
  yaw: number;
  surface: OsmRallySurface;
  stagePathXZ?: Array<[number, number]>;
}

const MAP_W = 148;
const MAP_H = 104;
const PAD = 8;

const SURFACE_COLORS: Record<OsmRallySurface, string> = {
  asphalt: '#E6E2DA',
  gravel: '#B8ADA0',
  soil: '#C48155',
  wet_mud: '#5BA0B8',
};

export default function FreeRoamMiniMap({
  posX,
  posZ,
  yaw,
  surface,
  stagePathXZ,
}: FreeRoamMiniMapProps) {
  const mapData = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const seg of HOGSBACK_FREE_ROAM_NETWORK.segments) {
      for (const p of seg.points) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
      }
    }
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const scale = Math.min((MAP_W - PAD * 2) / spanX, (MAP_H - PAD * 2) / spanZ);
    const offX = (MAP_W - spanX * scale) * 0.5;
    const offY = (MAP_H - spanZ * scale) * 0.5;

    const toPt = (x: number, z: number): [number, number] => [
      offX + (x - minX) * scale,
      offY + (z - minZ) * scale,
    ];

    const grouped: Record<OsmRallySurface, string[]> = {
      soil: [],
      gravel: [],
      wet_mud: [],
      asphalt: [],
    };
    for (const seg of HOGSBACK_FREE_ROAM_NETWORK.segments) {
      const d = seg.points
        .map((p, i) => {
          const [sx, sy] = toPt(p[0], p[2]);
          return `${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`;
        })
        .join(' ');
      grouped[seg.surface].push(d);
    }

    return {
      minX,
      minZ,
      scale,
      offX,
      offY,
      paths: {
        soil: grouped.soil.join(' '),
        gravel: grouped.gravel.join(' '),
        wet_mud: grouped.wet_mud.join(' '),
        asphalt: grouped.asphalt.join(' '),
      },
    };
  }, []);

  const stageOverlay = useMemo(() => {
    if (!stagePathXZ || stagePathXZ.length < 2) return null;
    let sMinX = Infinity;
    let sMaxX = -Infinity;
    let sMinZ = Infinity;
    let sMaxZ = -Infinity;
    for (const p of stagePathXZ) {
      if (p[0] < sMinX) sMinX = p[0];
      if (p[0] > sMaxX) sMaxX = p[0];
      if (p[1] < sMinZ) sMinZ = p[1];
      if (p[1] > sMaxZ) sMaxZ = p[1];
    }
    const spanX = Math.max(120, sMaxX - sMinX);
    const spanZ = Math.max(120, sMaxZ - sMinZ);
    const scale = Math.min((MAP_W - PAD * 2.4) / spanX, (MAP_H - PAD * 2.4) / spanZ);
    const offX = (MAP_W - spanX * scale) * 0.5;
    const offY = (MAP_H - spanZ * scale) * 0.5;
    const toPt = (x: number, z: number): [number, number] => [
      offX + (x - sMinX) * scale,
      offY + (z - sMinZ) * scale,
    ];
    const d = stagePathXZ
      .map((p, i) => {
        const [sx, sy] = toPt(p[0], p[1]);
        return `${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`;
      })
      .join(' ');
    const start = toPt(stagePathXZ[0][0], stagePathXZ[0][1]);
    const finish = toPt(stagePathXZ[stagePathXZ.length - 1][0], stagePathXZ[stagePathXZ.length - 1][1]);
    return { d, start, finish, minX: sMinX, minZ: sMinZ, scale, offX, offY };
  }, [stagePathXZ]);

  const activeFrame = stageOverlay ?? mapData;
  const cx = Math.min(MAP_W - 4, Math.max(4, activeFrame.offX + (posX - activeFrame.minX) * activeFrame.scale));
  const cy = Math.min(MAP_H - 4, Math.max(4, activeFrame.offY + (posZ - activeFrame.minZ) * activeFrame.scale));
  // Heading arrow in SVG space (yaw = 0 faces -Z -> up)
  const headingDeg = (-yaw * 180) / Math.PI;
  const dotColor = stageOverlay ? '#F5EFEA' : SURFACE_COLORS[surface];

  return (
    <div className="mt-2 pt-2 border-t border-white/10">
      <div className="flex items-center justify-between text-[10px] tracking-wider text-[#A89E95] mb-1">
        <span>{stageOverlay ? 'ISOLATED STAGE' : 'HOGSBACK NET'}</span>
        <span>N ↑</span>
      </div>
      <div className="rounded bg-[#100D0B]/80 border border-white/8 overflow-hidden">
        <svg
          viewBox={`0 0 ${MAP_W} ${MAP_H}`}
          className="block w-full h-[94px]"
          role="img"
          aria-label={stageOverlay ? 'Isolated rally stage map' : 'Hogsback free-roam road network mini-map'}
        >
          {!stageOverlay && (
            <g>
              <path d={mapData.paths.soil} fill="none" stroke="rgba(196,129,85,0.68)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d={mapData.paths.gravel} fill="none" stroke="rgba(202,192,178,0.82)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              <path d={mapData.paths.wet_mud} fill="none" stroke="#5BA0B8" strokeWidth="2.4" strokeLinecap="round" />
              <path d={mapData.paths.asphalt} fill="none" stroke="#F0ECE6" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          )}

          {stageOverlay && (
            <g>
              <path
                d={stageOverlay.d}
                fill="none"
                stroke="#3A3128"
                strokeWidth="5.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d={stageOverlay.d}
                fill="none"
                stroke={SURFACE_COLORS[surface]}
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx={stageOverlay.start[0]} cy={stageOverlay.start[1]} r="3.4" fill="#3FA36C" stroke="#14110F" strokeWidth="0.9" />
              <circle cx={stageOverlay.finish[0]} cy={stageOverlay.finish[1]} r="3.4" fill="#C43B2D" stroke="#F5EFEA" strokeWidth="0.9" />
            </g>
          )}

          <g transform={`translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) rotate(${headingDeg.toFixed(1)})`}>
            <polygon points="0,-4.8 3.3,3.5 0,1.9 -3.3,3.5" fill={dotColor} stroke="#14110F" strokeWidth="0.9" />
          </g>
        </svg>
      </div>
      <div className="mt-1 flex items-center justify-between text-[9px] text-[#A89E95]">
        {stageOverlay ? (
          <>
            <span>Start</span>
            <span aria-hidden="true">·</span>
            <span>Closed Stage</span>
            <span aria-hidden="true">·</span>
            <span>Finish</span>
          </>
        ) : (
          <>
            <span>Tar</span>
            <span aria-hidden="true">·</span>
            <span>Gravel</span>
            <span aria-hidden="true">·</span>
            <span>Soil</span>
            <span aria-hidden="true">·</span>
            <span>Mud</span>
          </>
        )}
      </div>
    </div>
  );
}
