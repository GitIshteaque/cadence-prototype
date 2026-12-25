import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  pipelineApi,
  type BackendLogCategory,
  type BackendLogEntry,
  type BackendLogsResponse,
  type LlmUsageSnapshot,
} from '../lib/pipelineApi';

type LevelFilter = 'all' | 'success' | 'warning' | 'error';

const CATEGORY_LABELS: Record<'all' | BackendLogCategory, string> = {
  all: 'All Categories',
  portal_apply: 'Portal Apply',
  email_dispatch: 'HR Email',
  qualification: 'Qualification Check',
  safety_skip: 'Safety / Suspicion',
  master_agent: 'Master Agent',
  browser_error: 'Browser Errors',
  system: 'System',
};

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function getLevelAccent(level: BackendLogEntry['level']): string {
  switch (level) {
    case 'success':
      return 'text-[#15803D]';
    case 'warning':
      return 'text-[#B45309]';
    case 'error':
      return 'text-[#B91C1C]';
    default:
      return 'text-[#52525B]';
  }
}

export const LogsView: React.FC = () => {
  const [data, setData] = useState<BackendLogsResponse | null>(null);
  const [llmUsage, setLlmUsage] = useState<LlmUsageSnapshot | null>(null);
  const [checkingLlm, setCheckingLlm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState<'txt' | 'csv' | 'json' | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | BackendLogCategory>('all');
  const [query, setQuery] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const [logsRes, usageRes] = await Promise.all([
        pipelineApi.getBackendLogs({ limit: 300 }),
        pipelineApi.getLlmUsage().catch(() => null),
      ]);
      setData(logsRes.data);
      if (usageRes?.data) setLlmUsage(usageRes.data);
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not load server logs.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  async function handleCheckLlmApi() {
    setCheckingLlm(true);
    setFeedback(null);
    try {
      const { data: snapshot } = await pipelineApi.pingLlm();
      setLlmUsage(snapshot);
      setFeedback({
        tone: snapshot.status === 'error' || snapshot.status === 'rate_limited' ? 'err' : 'ok',
        text:
          snapshot.status === 'error' || snapshot.status === 'rate_limited'
            ? snapshot.lastErrorMessage || 'Free LLM API check returned an issue.'
            : `Free LLM API responded cleanly (${snapshot.lastModelUsed || snapshot.model}, ${snapshot.lastLatencyMs}ms).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not reach Free LLM API.',
      });
    } finally {
      setCheckingLlm(false);
    }
  }

  const filteredLogs = useMemo(() => {
    const list = data?.logs || [];
    const q = query.trim().toLowerCase();
    return list.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        entry.company,
        entry.title,
        entry.portal,
        entry.emailFrom || '',
        entry.emailTo || '',
        entry.emailMessageId || '',
        entry.summary,
        entry.backendDetail,
        entry.category,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [data, levelFilter, categoryFilter, query]);

  async function handleDownload(format: 'txt' | 'csv' | 'json') {
    setDownloading(format);
    setFeedback(null);
    try {
      const filename = await pipelineApi.downloadBackendLogs(format);
      setFeedback({ tone: 'ok', text: `Downloaded ${filename}.` });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : `Could not download .${format} logs.`,
      });
    } finally {
      setDownloading(null);
    }
  }

  async function handleClearLogs() {
    setClearing(true);
    setFeedback(null);
    try {
      const res = await pipelineApi.clearBackendLogs();
      setConfirmClear(false);
      await loadLogs();
      setFeedback({ tone: 'ok', text: `Cleared ${res.cleared} log entries.` });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not clear logs.',
      });
    } finally {
      setClearing(false);
    }
  }

  const counts = data?.counts || {
    total: 0,
    success: 0,
    warning: 0,
    error: 0,
    emailsSent: 0,
    portalsApplied: 0,
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Logs</h1>
          <p className="text-sm text-[#52525B] mt-1">
            Persistent backend audit trail of Chromium portal submissions, HR email dispatches, errors, and Master Agent decisions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadLogs()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          {(['txt', 'csv', 'json'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              disabled={downloading !== null || counts.total === 0}
              onClick={() => void handleDownload(fmt)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
            >
              {downloading === fmt ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Download .{fmt.toUpperCase()}
            </button>
          ))}

          {counts.total > 0 && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#B91C1C] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Logs
            </button>
          )}

          {confirmClear && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearLogs()}
                className="px-3 py-2 text-xs font-medium text-white bg-[#B91C1C] rounded-md disabled:opacity-45"
              >
                {clearing ? 'Clearing...' : 'Confirm Clear'}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClear(false)}
                className="px-2.5 py-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded-md"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Live Free LLM API Telemetry & Usage */}
      {llmUsage && (
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm">
                <h2 className="font-semibold text-[#18181B]">Free LLM API Live Usage</h2>
                <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                <span
                  className={`text-xs font-semibold ${
                    llmUsage.status === 'running' || llmUsage.status === 'healthy'
                      ? 'text-[#15803D]'
                      : llmUsage.status === 'rate_limited'
                        ? 'text-[#B45309]'
                        : llmUsage.status === 'error' || llmUsage.status === 'offline'
                          ? 'text-[#B91C1C]'
                          : 'text-[#52525B]'
                  }`}
                >
                  {llmUsage.status === 'running'
                    ? `Running (${llmUsage.inFlightRequests} active)`
                    : llmUsage.status === 'healthy'
                      ? 'Healthy'
                      : llmUsage.status === 'rate_limited'
                        ? 'Rate Limited'
                        : llmUsage.status === 'error'
                          ? 'Error'
                          : llmUsage.status === 'offline'
                            ? 'Not Configured'
                            : 'Ready (Idle)'}
                </span>
              </div>
              <div className="text-xs text-[#71717A] flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                <span>Provider: {llmUsage.activeProvider}</span>
                <span aria-hidden="true">·</span>
                <span>Model: {llmUsage.lastModelUsed || llmUsage.model}</span>
                {llmUsage.lastStage && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Last Stage: {llmUsage.lastStage}</span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={checkingLlm}
              onClick={() => void handleCheckLlmApi()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {checkingLlm ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {checkingLlm ? 'Checking API...' : 'Check API'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 py-3 border-y border-[#E4E4E7] text-xs">
            <div>
              <div className="text-[#71717A]">Total API Calls</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#18181B]">
                {llmUsage.totalCalls}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Succeeded / Failed</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#18181B]">
                <span className="text-[#15803D]">{llmUsage.succeededCalls}</span>
                <span className="text-[#A1A1AA]"> / </span>
                <span className={llmUsage.failedCalls > 0 ? 'text-[#B91C1C]' : 'text-[#52525B]'}>
                  {llmUsage.failedCalls}
                </span>
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Tokens Used</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#18181B]">
                {Number(llmUsage.totalTokens || 0).toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Avg / Last Latency</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#18181B]">
                {llmUsage.avgLatencyMs}ms
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Fallbacks / 429s</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#52525B]">
                {llmUsage.fallbackCalls} / {llmUsage.rateLimitedCalls}
              </div>
            </div>
          </div>

          {llmUsage.lastErrorMessage && (llmUsage.status === 'error' || llmUsage.status === 'rate_limited') && (
            <div className="text-xs text-[#B91C1C] font-mono break-words">
              Last API Error: {llmUsage.lastErrorMessage}
            </div>
          )}

          {llmUsage.recentCalls.length > 0 && (
            <div className="divide-y divide-[#E4E4E7] max-h-40 overflow-y-auto text-[11px] font-mono">
              {llmUsage.recentCalls.slice(0, 5).map((call) => (
                <div key={call.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[#18181B] min-w-0">
                    <span className={call.ok ? 'text-[#15803D] font-semibold' : 'text-[#B91C1C] font-semibold'}>
                      {call.ok ? 'OK' : 'ERR'}
                    </span>
                    <span className="text-[#52525B]">{call.stage}</span>
                    <span className="text-[#A1A1AA]">·</span>
                    <span className="text-[#52525B]">{call.model}</span>
                    {call.fallbackUsed && <span className="text-[#B45309]">(fallback)</span>}
                    {call.error && <span className="text-[#B91C1C] truncate max-w-xs">{call.error}</span>}
                  </div>
                  <div className="flex items-center gap-3 text-[#71717A] tabular-nums shrink-0">
                    <span>{call.totalTokens} tok</span>
                    <span>{call.latencyMs}ms</span>
                    <span>{formatTimestamp(call.timestamp)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 4 Summary Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Events', value: counts.total },
          { label: 'Portals Applied', value: counts.portalsApplied },
          { label: 'Emails Sent', value: counts.emailsSent },
          { label: 'Errors / Blocked', value: counts.error + counts.warning },
        ].map((metric) => (
          <div key={metric.label} className="bg-white border border-[#E4E4E7] rounded-lg px-4 py-3.5">
            <div className="text-xs text-[#71717A]">{metric.label}</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B] mt-1">
              {metric.value}
            </div>
          </div>
        ))}
      </div>

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['all', `All (${counts.total})`],
              ['success', `Success (${counts.success})`],
              ['warning', `Warnings (${counts.warning})`],
              ['error', `Errors (${counts.error})`],
            ] as Array<[LevelFilter, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLevelFilter(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                levelFilter === id
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'all' | BackendLogCategory)}
            aria-label="Filter logs by category"
            className="px-3 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B] focus:outline-none focus:border-[#0F172A]"
          >
            {(Object.keys(CATEGORY_LABELS) as Array<'all' | BackendLogCategory>).map((cat) => (
              <option key={cat} value={cat}>
                {CATEGORY_LABELS[cat]}
              </option>
            ))}
          </select>

          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search company, email, portal, or error..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B] placeholder:text-[#71717A] focus:outline-none focus:border-[#0F172A]"
            />
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-md border text-xs bg-white flex items-center gap-2 ${
            feedback.tone === 'ok'
              ? 'border-[#15803D]/30 text-[#15803D]'
              : 'border-[#B91C1C]/30 text-[#B91C1C]'
          }`}
        >
          {feedback.tone === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Persistent Log Entries */}
      {loading && !data ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 flex items-center justify-center gap-2 text-xs text-[#52525B]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading persistent backend logs...</span>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-2">
          <div className="text-base font-semibold text-[#18181B]">
            {counts.total === 0 ? 'No backend logs recorded yet' : 'No log entries match your current filter'}
          </div>
          <p className="text-sm text-[#52525B] max-w-md mx-auto">
            {counts.total === 0
              ? 'Run Auto-Apply or send an application email and every portal step, SMTP receipt, and error trace will automatically appear here.'
              : 'Try clearing your search or switching back to All Categories.'}
          </p>
        </div>
      ) : (
        <div className="bg-white border border-[#E4E4E7] rounded-lg divide-y divide-[#E4E4E7]">
          {filteredLogs.map((entry) => (
            <div key={entry.id} className="p-4 sm:p-5 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                    <span className={`font-semibold ${getLevelAccent(entry.level)}`}>
                      {entry.level.toUpperCase()}
                    </span>
                    <span className="text-[#D4D4D8]" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-xs font-medium text-[#52525B]">
                      {CATEGORY_LABELS[entry.category] || entry.category}
                    </span>
                    {entry.company && (
                      <>
                        <span className="text-[#D4D4D8]" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-semibold text-[#18181B]">{entry.company}</span>
                      </>
                    )}
                    {entry.title && (
                      <span className="text-xs text-[#52525B] truncate max-w-md">{entry.title}</span>
                    )}
                  </div>

                  <p className="text-xs text-[#18181B] break-words">{entry.summary}</p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[11px] font-mono tabular-nums text-[#71717A]">
                    {formatTimestamp(entry.timestamp)}
                  </span>
                  {entry.url && (
                    <a
                      href={entry.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[#52525B] hover:text-[#18181B]"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Link
                    </a>
                  )}
                </div>
              </div>

              <div className="text-[11px] text-[#52525B] flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  Portal ({entry.portal || 'Direct'}):{' '}
                  <strong className="font-medium text-[#18181B]">{entry.portalStatus}</strong>
                </span>
                <span>
                  Email:{' '}
                  <strong className="font-medium text-[#18181B]">
                    {entry.emailStatus}
                    {entry.emailTo ? ` -> ${entry.emailTo}` : ''}
                    {entry.emailFrom ? ` (from ${entry.emailFrom})` : ''}
                  </strong>
                </span>
                {entry.emailMessageId && (
                  <span className="font-mono text-[#71717A] break-all">
                    Msg ID: {entry.emailMessageId}
                  </span>
                )}
              </div>

              {entry.backendDetail && (
                <div className="pt-1 text-[11px] font-mono text-[#52525B] bg-[#F8F9FA] border border-[#E4E4E7] rounded px-3 py-2 break-words whitespace-pre-wrap">
                  {entry.backendDetail}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
