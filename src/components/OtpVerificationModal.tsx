import React, { useState } from 'react';
import {
  CheckCircle2,
  CornerDownLeft,
  Loader2,
  Lock,
  Play,
  ShieldAlert,
  SkipForward,
  X,
} from 'lucide-react';
import type { AgentSessionSnapshot } from '../lib/pipelineApi';
import type { JobApplication } from '../types/cadence';

interface OtpVerificationModalProps {
  open: boolean;
  job: JobApplication | null;
  session: AgentSessionSnapshot | null;
  busy: boolean;
  onInteract: (
    action:
      | { type: 'click'; x: number; y: number }
      | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
      | { type: 'key'; key: string }
      | { type: 'scroll'; direction: 'up' | 'down' }
  ) => Promise<void>;
  onContinue: (extraInstruction?: string) => Promise<void>;
  onMarkPortalDone: () => void;
  onSkipJob: () => void;
  onMinimize: () => void;
}

export const OtpVerificationModal: React.FC<OtpVerificationModalProps> = ({
  open,
  job,
  session,
  busy,
  onInteract,
  onContinue,
  onMarkPortalDone,
  onSkipJob,
  onMinimize,
}) => {
  const [inputText, setInputText] = useState('');
  const [maskInput, setMaskInput] = useState(true);

  if (!open || !session) return null;

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (busy) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = session.viewport.width / rect.width;
    const scaleY = session.viewport.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    void onInteract({ type: 'click', x, y });
  };

  const handleSendText = async (pressEnter: boolean) => {
    if (!inputText.trim() || busy) return;
    const value = inputText;
    setInputText('');
    await onInteract({
      type: 'type',
      text: value,
      pressEnter,
      sensitive: maskInput,
    });
  };

  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
      <div className="w-full max-w-4xl bg-white border border-[#E4E4E7] rounded-lg overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E4E4E7] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldAlert className="w-5 h-5 text-[#B45309] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#18181B] truncate">
                1-Time Verification Needed{job ? ` · ${job.company}` : ''}
              </h2>
              <p className="text-xs text-[#52525B] truncate">
                {session.pendingAction?.message ||
                  'Click on the portal screen below to enter your OTP or confirm sign-in, then click Continue Auto-Apply.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Hide verification window"
            className="p-1.5 text-[#71717A] hover:text-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Clickable Portal Screen */}
        <div className="relative bg-[#0B111C] flex-1 overflow-auto flex items-center justify-center p-3 min-h-[320px]">
          {session.screenshotDataUrl ? (
            <img
              src={session.screenshotDataUrl}
              alt="Portal verification screen"
              onClick={handleImageClick}
              className={`max-w-full max-h-[54vh] object-contain border border-[#263347] rounded cursor-pointer select-none ${
                busy ? 'opacity-65 pointer-events-none' : ''
              }`}
            />
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading portal screen...
            </div>
          )}

          {busy && (
            <div className="absolute bottom-4 right-4 px-3 py-1.5 rounded-md bg-black/80 text-white text-xs flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Updating screen...
            </div>
          )}
        </div>

        {/* Quick OTP / Input Bar + Action Buttons */}
        <div className="px-5 py-4 border-t border-[#E4E4E7] bg-white space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex-1 min-w-[220px] relative">
              <input
                type={maskInput ? 'password' : 'text'}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSendText(true);
                  }
                }}
                placeholder="Click a box on the screen above, then type OTP or password here..."
                className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
              />
            </div>
            <button
              type="button"
              onClick={() => setMaskInput((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs text-[#52525B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Lock className="w-3.5 h-3.5" />
              {maskInput ? 'Hidden' : 'Visible'}
            </button>
            <button
              type="button"
              disabled={busy || !inputText.trim()}
              onClick={() => void handleSendText(false)}
              className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
            >
              Type
            </button>
            <button
              type="button"
              disabled={busy || !inputText.trim()}
              onClick={() => void handleSendText(true)}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
            >
              <CornerDownLeft className="w-3.5 h-3.5" />
              Type &amp; Enter
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void onContinue()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Continue Auto-Apply
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onMarkPortalDone}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#15803D] border border-[#15803D]/30 rounded-md hover:bg-[#F8F9FA]"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                I Finished Applying — Send HR Email
              </button>
            </div>
            <button
              type="button"
              onClick={onSkipJob}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
            >
              <SkipForward className="w-3.5 h-3.5" />
              Skip This Job
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
