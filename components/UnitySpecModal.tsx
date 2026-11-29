'use client';

import React, { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { UNITY_PIPELINE_SECTIONS } from '@/lib/rally/unityPipelineSpec';

interface UnitySpecModalProps {
  open: boolean;
  onClose: () => void;
}

export default function UnitySpecModal({ open, onClose }: UnitySpecModalProps) {
  const [activeId, setActiveId] = useState(UNITY_PIPELINE_SECTIONS[0].id);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!open) return null;

  const active =
    UNITY_PIPELINE_SECTIONS.find((s) => s.id === activeId) ?? UNITY_PIPELINE_SECTIONS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(active.code);
      setCopiedId(active.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Unity 6.3 URP and Blender Pipeline Toolkit"
    >
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-xl bg-[#1A1614] border border-white/12 text-[#F5EFEA] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-white/10">
          <div>
            <h2 className="font-display italic text-xl font-bold tracking-wide text-[#F5EFEA]">
              Unity 6.3 LTS (URP) &amp; Blender Pipeline Scripts
            </h2>
            <p className="text-xs text-[#B5AAA2] mt-0.5">
              Ready-to-drop C# Editor/Runtime scripts, bpy gap-fills, EditMode/PlayMode tests, and RenderDoc checklist
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[#B5AAA2] hover:text-white hover:bg-white/10 transition-colors"
            aria-label="Close Unity Spec"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-col md:flex-row flex-1 min-h-0">
          <div className="w-full md:w-72 border-b md:border-b-0 md:border-r border-white/10 p-3 flex md:flex-col gap-1.5 overflow-x-auto md:overflow-y-auto shrink-0 bg-[#14110F]">
            {UNITY_PIPELINE_SECTIONS.map((sec) => {
              const isActive = sec.id === active.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setActiveId(sec.id)}
                  className={`text-left px-3 py-2.5 rounded-lg text-xs transition-colors shrink-0 md:shrink ${
                    isActive
                      ? 'bg-[#B03A2E] text-white font-semibold'
                      : 'text-[#CFC6BE] hover:bg-white/6 hover:text-white'
                  }`}
                >
                  <div className="truncate">{sec.title}</div>
                  <div className="text-[11px] opacity-75 truncate mt-0.5 font-mono-tabular">
                    {sec.filename}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex-1 flex flex-col min-w-0 min-h-0">
            <div className="flex items-center justify-between gap-4 px-5 py-3 border-b border-white/10 bg-[#1F1A17]">
              <p className="text-xs text-[#D5CBC3] line-clamp-2">{active.summary}</p>
              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-xs font-medium text-white shrink-0 transition-colors"
              >
                {copiedId === active.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#52C46B]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Code</span>
                  </>
                )}
              </button>
            </div>
            <pre className="flex-1 p-5 overflow-auto text-xs leading-relaxed font-mono-tabular text-[#EAE2DA] bg-[#120F0E]">
              <code>{active.code}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
