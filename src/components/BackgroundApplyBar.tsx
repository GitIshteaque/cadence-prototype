import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CornerDownLeft,
  ExternalLink,
  Eye,
  EyeOff,
  FileCheck2,
  Loader2,
  Lock,
  Mail,
  OctagonX,
  Pause,
  Play,
  ShieldAlert,
  SkipForward,
  Square,
  X,
} from 'lucide-react';
import type { AutoApplyBanner, AutoApplyPhase } from '../hooks/useAutoApplyEngine';
import type { AgentSessionSnapshot, LlmUsageSnapshot } from '../lib/pipelineApi';
import type { JobApplication } from '../types/cadence';

interface BackgroundApplyBarProps {
  isRunning: boolean;
  isPaused: boolean;
  activeJob: JobApplication | null;
  phase: AutoApplyPhase;
  statusMessage: string;
  progress: { completed: number; total: number };
  banner: AutoApplyBanner | null;
  interactionError?: string | null;
  llmUsage?: LlmUsageSnapshot | null;
  activeSession: AgentSessionSnapshot | null;
  liveViewOpen: boolean;
  busy: boolean;
  onToggleLiveView: () => void;
  onTogglePause: () => void;
  onStop: () => void;
  onForceStop: () => void;
  onInteract: (
    action:
      | { type: 'click'; x: number; y: number }
      | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
      | { type: 'key'; key: string }
      | { type: 'scroll'; direction: 'up' | 'down' }
      | { type: 'back' }
  ) => Promise<void>;
  onContinue: (
    extraInstruction?: string,
    answers?: Array<{ elementIndex: number; value: string; label?: string }>
  ) => Promise<void>;
  onMarkPortalDone: () => void;
  onSkipJob: () => void;
  onDismissBanner: () => void;
  onDismissInteractionError?: () => void;
  onOpenLogs?: () => void;
}

function getStepLabel(phase: AutoApplyPhase): string {
  switch (phase) {
    case 'drafting_cv':
      return 'Preparing tailored CV';
    case 'portal_apply':
      return 'Step 1 of 2: Submitting on Portal';
    case 'otp_needed':
      return 'Action Needed on Screen';
    case 'finding_email':
      return 'Step 2 of 2: Finding HR Email';
    case 'sending_email':
      return 'Step 2 of 2: Sending HR Email & CV';
    default:
      return 'Working in Chromium';
  }
}

function formatCompactTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const BackgroundApplyBar: React.FC<BackgroundApplyBarProps> = ({
  isRunning,
  isPaused,
  activeJob,
  phase,
  statusMessage,
  progress,
  banner,
  interactionError,
  llmUsage,
  activeSession,
  liveViewOpen,
  busy,
  onToggleLiveView,
  onTogglePause,
  onStop,
  onForceStop,
  onInteract,
  onContinue,
  onMarkPortalDone,
  onSkipJob,
  onDismissBanner,
  onDismissInteractionError,
  onOpenLogs,
}) => {
  const [inputText, setInputText] = useState('');
  const [maskInput, setMaskInput] = useState(false);
  const [missingAnswers, setMissingAnswers] = useState<Record<number, string>>({});

  const missingFields = activeSession?.pendingAction?.missingFields || [];

  useEffect(() => {
    const initial: Record<number, string> = {};
    for (const f of missingFields) {
      initial[f.index] = f.currentValue || '';
    }
    setMissingAnswers(initial);
  }, [activeSession?.sessionId, activeSession?.pendingAction?.missingFields]);

  if (!isRunning && !banner) return null;

  if (!isRunning && banner) {
    const toneStyles =
      banner.tone === 'success'
        ? 'border-[#15803D]/30 bg-white text-[#15803D]'
        : banner.tone === 'error'
          ? 'border-[#B91C1C]/30 bg-white text-[#B91C1C]'
          : 'border-[#E4E4E7] bg-white text-[#18181B]';

    return (
      <div className="no-print border-b border-[#E4E4E7] bg-white px-4 sm:px-8 py-2.5">
        <div
          className={`w-full max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 rounded-md border text-xs font-medium ${toneStyles}`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {banner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : banner.tone === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#52525B]" />
            )}
            <span className="break-words">{banner.text}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenLogs && (
              <button
                type="button"
                onClick={() => {
                  onDismissBanner();
                  onOpenLogs();
                }}
                className="px-2.5 py-1 text-[11px] font-medium text-[#18181B] border border-[#E4E4E7] rounded hover:bg-[#F8F9FA]"
              >
                View &amp; Download Logs
              </button>
            )}
            <button
              type="button"
              onClick={onDismissBanner}
              aria-label="Dismiss notification"
              className="p-1 text-[#71717A] hover:text-[#18181B] shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!activeSession || busy) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const scaleX = activeSession.viewport.width / rect.width;
    const scaleY = activeSession.viewport.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    void onInteract({ type: 'click', x, y });
  };

  const handleSendText = async (pressEnter: boolean) => {
    if (!inputText.trim() || busy || !activeSession) return;
    const value = inputText;
    setInputText('');
    await onInteract({
      type: 'type',
      text: value,
      pressEnter,
      sensitive: maskInput,
    });
  };

  const handleSubmitMissingFields = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !activeSession) return;
    const answers = missingFields
      .map((field) => ({
        elementIndex: field.index,
        value: (missingAnswers[field.index] || '').trim(),
        label: field.label,
      }))
      .filter((a) => a.value.length > 0);
    await onContinue(undefined, answers);
  };

  const recentSteps = activeSession ? [...activeSession.steps].reverse() : [];
  const needsResume =
    activeSession?.status === 'awaiting_human' ||
    activeSession?.status === 'awaiting_permission' ||
    phase === 'otp_needed';

  const llmStatusLabel = (() => {
    if (!llmUsage) return null;
    if (!llmUsage.configured) return { text: 'LLM: Offline', cls: 'text-[#B91C1C]' };
    if (llmUsage.status === 'running') {
      return { text: `Free LLM: Running (${llmUsage.model})`, cls: 'text-[#15803D]' };
    }
    if (llmUsage.status === 'rate_limited') {
      return { text: `Free LLM: Rate Limited · ${llmUsage.totalCalls} calls`, cls: 'text-[#B45309]' };
    }
    if (llmUsage.status === 'error') {
      return { text: `Free LLM: Error · ${llmUsage.totalCalls} calls`, cls: 'text-[#B91C1C]' };
    }
    return {
      text: `Free LLM: Active · ${llmUsage.totalCalls} calls · ${formatCompactTokens(llmUsage.totalTokens)} tok`,
      cls: 'text-[#15803D]',
    };
  })();

  return (
    <div className="no-print border-b border-[#E4E4E7] bg-white">
      {/* Compact Top Control Strip */}
      <div className="px-4 sm:px-8 py-2.5">
        <div className="w-full max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {phase === 'otp_needed' ? (
              <ShieldAlert className="w-4 h-4 text-[#B45309] shrink-0" />
            ) : isPaused ? (
              <Pause className="w-4 h-4 text-[#B45309] shrink-0" />
            ) : (
              <Loader2 className="w-4 h-4 animate-spin text-[#0F172A] shrink-0" />
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="font-semibold text-[#18181B]">
                  {activeJob ? `Applying to ${activeJob.company}` : 'Auto-Apply Running'}
                </span>
                <span className="text-[#D4D4D8]" aria-hidden="true">
                  ·
                </span>
                <span
                  className={
                    phase === 'otp_needed' ? 'font-semibold text-[#B45309]' : 'text-[#52525B]'
                  }
                >
                  {isPaused ? 'Paused' : getStepLabel(phase)}
                </span>
                {activeSession && (
                  <>
                    <span className="text-[#D4D4D8]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-[#71717A]">
                      Step {activeSession.stepCount}/{activeSession.maxSteps}
                    </span>
                  </>
                )}
                {progress.total > 1 && (
                  <>
                    <span className="text-[#D4D4D8]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums text-[#71717A]">
                      Job {Math.min(progress.completed + 1, progress.total)} of {progress.total}
                    </span>
                  </>
                )}
                {llmStatusLabel && (
                  <>
                    <span className="text-[#D4D4D8]" aria-hidden="true">
                      ·
                    </span>
                    <span
                      title={llmUsage?.lastErrorMessage || `Active provider: ${llmUsage?.activeProvider}`}
                      className={`font-mono tabular-nums text-[11px] font-medium ${llmStatusLabel.cls}`}
                    >
                      {llmStatusLabel.text}
                    </span>
                  </>
                )}
              </div>
              {statusMessage && (
                <p className="text-[11px] text-[#71717A] truncate max-w-2xl">{statusMessage}</p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleLiveView}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                phase === 'otp_needed'
                  ? 'text-white bg-[#B45309] hover:bg-[#92400E]'
                  : liveViewOpen
                    ? 'text-[#18181B] bg-[#F1F5F9] border border-[#E4E4E7]'
                    : 'text-white bg-[#0F172A] hover:bg-[#1E293B]'
              }`}
            >
              {liveViewOpen ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {liveViewOpen ? 'Hide Live Screen' : 'Watch Live Screen'}
            </button>
            <button
              type="button"
              onClick={onTogglePause}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] transition-colors whitespace-nowrap shrink-0"
            >
              {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {isPaused ? 'Resume' : 'Pause'}
            </button>
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              Stop
            </button>
            <button
              type="button"
              onClick={onForceStop}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <OctagonX className="w-3.5 h-3.5" />
              Force Stop
            </button>
          </div>
        </div>
      </div>

      {/* Collapsible Live Chromium Screen + Backend Step-by-Step Visibility Panel */}
      {liveViewOpen && (
        <div className="border-t border-[#E4E4E7] bg-[#F8F9FA] px-4 sm:px-8 py-4 overflow-hidden">
          <div className="w-full max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Interactive Live Chromium Viewport */}
            <div className="lg:col-span-8 min-w-0 bg-white border border-[#E4E4E7] rounded-lg overflow-hidden flex flex-col">
              {/* Mini URL & Quick Controls Bar */}
              <div className="px-3 py-2 border-b border-[#E4E4E7] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className={`font-semibold shrink-0 ${needsResume ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                    {needsResume ? 'Paused' : 'Live'}
                  </span>
                  <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                  <span className="font-mono text-[11px] text-[#52525B] truncate">
                    {activeSession?.currentUrl || activeJob?.sourceUrl || 'Launching Chromium...'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {activeSession && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onInteract({ type: 'scroll', direction: 'up' })}
                        title="Scroll page up"
                        className="p-1 text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onInteract({ type: 'scroll', direction: 'down' })}
                        title="Scroll page down"
                        className="p-1 text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                  {(activeSession?.currentUrl || activeJob?.sourceUrl) && (
                    <a
                      href={activeSession?.currentUrl || activeJob?.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open this job in your main Chrome browser tab"
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded whitespace-nowrap"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Open Tab
                    </a>
                  )}
                </div>
              </div>

              {/* Amber alert banner whenever portal asks for OTP / login / manual review */}
              {needsResume && activeSession?.pendingAction && (
                <div className="px-3.5 py-2.5 bg-[#FEF3C7] dark:bg-[#451A03] border-b border-[#B45309]/30 flex items-center gap-2 text-xs text-[#92400E] dark:text-[#FDE68A]">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span className="font-medium">
                    {activeSession.pendingAction.message}
                  </span>
                </div>
              )}

              {/* Recoverable inline notice if live screen interaction failed */}
              {interactionError && (
                <div className="px-3.5 py-2 bg-white border-b border-[#B91C1C]/30 flex items-center justify-between gap-2 text-xs text-[#B91C1C]">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="break-words">{interactionError}</span>
                  </div>
                  {onDismissInteractionError && (
                    <button
                      type="button"
                      onClick={onDismissInteractionError}
                      aria-label="Dismiss screen error"
                      className="p-0.5 text-[#B91C1C] hover:opacity-75 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              {/* Live Chromium Screenshot (or clear 3-step live backend progress before browser opens) */}
              <div
                className={`relative flex items-center justify-center p-4 min-h-[260px] max-h-[430px] overflow-auto ${
                  activeSession?.screenshotDataUrl ? 'bg-[#0B111C]' : 'bg-[#F8F9FA]'
                }`}
              >
                {activeSession?.screenshotDataUrl ? (
                  <img
                    src={activeSession.screenshotDataUrl}
                    alt="Live Chromium auto-apply view"
                    onClick={handleImageClick}
                    className={`max-w-full max-h-[400px] object-contain border border-[#263347] rounded cursor-pointer select-none ${
                      busy ? 'opacity-65 pointer-events-none' : ''
                    }`}
                  />
                ) : (
                  <div className="w-full max-w-md bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-3 text-left">
                    <div className="flex items-center gap-2.5 text-xs font-semibold text-[#18181B]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#0F172A] shrink-0" />
                      <span className="truncate">
                        {activeJob ? `${activeJob.company} — ${activeJob.title}` : 'Preparing Application'}
                      </span>
                    </div>
                    <p className="text-xs text-[#52525B]">
                      {statusMessage || 'Launching visible Chromium session...'}
                    </p>
                    <ol className="space-y-1.5 pt-2 border-t border-[#E4E4E7] text-[11px]">
                      <li className={phase === 'drafting_cv' ? 'font-semibold text-[#0F172A]' : 'text-[#15803D]'}>
                        {phase === 'drafting_cv' ? '● ' : '✓ '}Step 1: Prepare Tailored CV &amp; Cover Letter
                      </li>
                      <li
                        className={
                          phase === 'portal_apply' || phase === 'otp_needed'
                            ? 'font-semibold text-[#0F172A]'
                            : phase === 'finding_email' || phase === 'sending_email'
                              ? 'text-[#15803D]'
                              : 'text-[#71717A]'
                        }
                      >
                        {phase === 'finding_email' || phase === 'sending_email'
                          ? '✓ '
                          : phase === 'portal_apply' || phase === 'otp_needed'
                            ? '● '
                            : '○ '}
                        Step 2: Apply Directly on Job Portal (Chromium)
                      </li>
                      <li
                        className={
                          phase === 'finding_email' || phase === 'sending_email'
                            ? 'font-semibold text-[#0F172A]'
                            : 'text-[#71717A]'
                        }
                      >
                        {phase === 'finding_email' || phase === 'sending_email' ? '● ' : '○ '}
                        Step 3: Send Two-Step Verification Email &amp; CV to HR
                      </li>
                    </ol>
                  </div>
                )}

                {activeSession?.screenshotDataUrl && (
                  <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded bg-black/75 text-[11px] text-[#E2E8F0] pointer-events-none">
                    Click anywhere on screen to interact directly
                  </div>
                )}

                {busy && (
                  <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded bg-black/80 text-white text-[11px] flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Updating...
                  </div>
                )}
              </div>

              {/* Batch Missing Custom Portal Fields (Answer all at once in 1 submit) */}
              {needsResume && missingFields.length > 0 && (
                <form
                  onSubmit={(e) => void handleSubmitMissingFields(e)}
                  className="px-3.5 py-3 border-t border-[#E4E4E7] bg-[#F8F9FA] space-y-2.5"
                >
                  <div className="text-xs font-semibold text-[#18181B]">
                    Fill {missingFields.length} custom portal question{missingFields.length > 1 ? 's' : ''} below in one step:
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {missingFields.map((field) => (
                      <div key={field.index} className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#52525B] truncate" title={field.label}>
                          {field.label}
                          {field.required ? ' *' : ''}
                        </label>
                        {field.tag === 'select' && field.options && field.options.length > 0 ? (
                          <select
                            value={missingAnswers[field.index] || ''}
                            onChange={(e) =>
                              setMissingAnswers((prev) => ({ ...prev, [field.index]: e.target.value }))
                            }
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B]"
                          >
                            <option value="">Select an option...</option>
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={field.type === 'number' ? 'number' : 'text'}
                            value={missingAnswers[field.index] || ''}
                            onChange={(e) =>
                              setMissingAnswers((prev) => ({ ...prev, [field.index]: e.target.value }))
                            }
                            placeholder={`Enter ${field.label}`}
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B]"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-50 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Submit Answers &amp; Continue
                    </button>
                  </div>
                </form>
              )}

              {/* Direct Input & Action Controls */}
              {activeSession && (
                <div className="p-3 border-t border-[#E4E4E7] space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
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
                      placeholder="Click any field on screen above, then type OTP, email, or answer here..."
                      className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-[#E4E4E7] rounded-md"
                    />
                    <button
                      type="button"
                      onClick={() => setMaskInput((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#52525B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                    >
                      <Lock className="w-3 h-3" />
                      {maskInput ? 'Hidden' : 'Visible'}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !inputText.trim()}
                      onClick={() => void handleSendText(false)}
                      className="px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                    >
                      Type
                    </button>
                    <button
                      type="button"
                      disabled={busy || !inputText.trim()}
                      onClick={() => void handleSendText(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                    >
                      <CornerDownLeft className="w-3 h-3" />
                      Enter
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {needsResume && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onContinue()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-50 whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Continue Auto-Apply
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={onMarkPortalDone}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#15803D] border border-[#15803D]/30 rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        I Finished Applying — Send HR Email
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={onSkipJob}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md whitespace-nowrap"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                      Skip Job
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Right: Live Backend Action & Error Log */}
            <div className="lg:col-span-4 min-w-0 bg-white border border-[#E4E4E7] rounded-lg flex flex-col max-h-[540px] overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-[#E4E4E7] flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#18181B] truncate">
                  Live Backend Activity
                </span>
                <span className="text-[11px] font-mono text-[#71717A] shrink-0">
                  {activeSession ? `${activeSession.steps.length} actions` : phase}
                </span>
              </div>

              {/* Quick facts: CV attached, fields filled, HR email */}
              {activeSession && (
                <div className="px-3.5 py-2 border-b border-[#E4E4E7] flex flex-wrap gap-2 text-[11px] text-[#52525B]">
                  <span className={activeSession.cvAttached ? 'text-[#15803D] font-medium inline-flex items-center gap-1' : 'inline-flex items-center gap-1'}>
                    <FileCheck2 className="w-3 h-3 shrink-0" />
                    {activeSession.cvAttached ? 'CV Attached' : 'CV Ready'}
                  </span>
                  <span>·</span>
                  <span>{activeSession.filledFields.length} fields filled</span>
                  {activeSession.discoveredEmail && (
                    <>
                      <span>·</span>
                      <span className="text-[#15803D] inline-flex items-center gap-1 break-all">
                        <Mail className="w-3 h-3 shrink-0" />
                        {activeSession.discoveredEmail}
                      </span>
                    </>
                  )}
                </div>
              )}

              {activeSession?.errorMessage && (
                <div className="mx-3 mt-2.5 p-2.5 rounded-md border border-[#B91C1C]/30 text-xs text-[#B91C1C] break-words">
                  {activeSession.errorMessage}
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {recentSteps.length === 0 ? (
                  <div className="text-xs text-[#71717A] py-4 text-center break-words px-2">
                    {statusMessage || 'Starting automated browser steps...'}
                  </div>
                ) : (
                  recentSteps.map((st) => (
                    <div
                      key={st.id}
                      className="p-2.5 rounded-md border border-[#E4E4E7] bg-[#F8F9FA] space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-wide text-[#52525B]">
                          #{st.step} · {st.actionType}
                        </span>
                        <span
                          className={`text-[10px] font-medium ${
                            st.status === 'error'
                              ? 'text-[#B91C1C]'
                              : st.status === 'paused'
                                ? 'text-[#B45309]'
                                : 'text-[#15803D]'
                          }`}
                        >
                          {st.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#18181B] leading-snug">{st.thought}</p>
                      {st.actionDetail && (
                        <p className="text-[11px] font-mono text-[#71717A] truncate">
                          {st.actionDetail}
                        </p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
