import fs from 'fs';
import os from 'os';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import { appendBackendLog } from './logService.ts';

export const PIPELINE_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'] as const;

let cachedClient: GoogleGenAI | null = null;

export interface LlmCallRecord {
  id: string;
  timestamp: string;
  provider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  stage: string;
  ok: boolean;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  fallbackUsed?: boolean;
  error?: string;
}

export interface LlmUsageSnapshot {
  configured: boolean;
  activeProvider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  baseUrl: string | null;
  status: 'running' | 'healthy' | 'rate_limited' | 'error' | 'idle' | 'offline';
  inFlightRequests: number;
  totalCalls: number;
  succeededCalls: number;
  failedCalls: number;
  fallbackCalls: number;
  rateLimitedCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  lastLatencyMs: number;
  avgLatencyMs: number;
  lastCallAt: string;
  lastSuccessAt: string;
  lastErrorAt: string;
  lastErrorMessage: string;
  lastStage: string;
  lastModelUsed: string;
  recentCalls: LlmCallRecord[];
}

const TELEMETRY_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'cadence-user-data')
  : path.resolve(process.cwd(), '.cadence-user-data');
const TELEMETRY_FILE = path.join(TELEMETRY_DIR, 'llm-usage-stats.json');

interface PersistedTelemetryState {
  totalCalls: number;
  succeededCalls: number;
  failedCalls: number;
  fallbackCalls: number;
  rateLimitedCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalLatencyMs: number;
  lastLatencyMs: number;
  lastCallAt: string;
  lastSuccessAt: string;
  lastErrorAt: string;
  lastErrorMessage: string;
  lastStage: string;
  lastModelUsed: string;
  lastStatusOk: boolean | null;
  lastStatusRateLimited: boolean;
  recentCalls: LlmCallRecord[];
}

function loadInitialTelemetry(): PersistedTelemetryState {
  try {
    if (fs.existsSync(TELEMETRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TELEMETRY_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          totalCalls: Number(parsed.totalCalls) || 0,
          succeededCalls: Number(parsed.succeededCalls) || 0,
          failedCalls: Number(parsed.failedCalls) || 0,
          fallbackCalls: Number(parsed.fallbackCalls) || 0,
          rateLimitedCalls: Number(parsed.rateLimitedCalls) || 0,
          promptTokens: Number(parsed.promptTokens) || 0,
          completionTokens: Number(parsed.completionTokens) || 0,
          totalTokens: Number(parsed.totalTokens) || 0,
          totalLatencyMs: Number(parsed.totalLatencyMs) || 0,
          lastLatencyMs: Number(parsed.lastLatencyMs) || 0,
          lastCallAt: String(parsed.lastCallAt || ''),
          lastSuccessAt: String(parsed.lastSuccessAt || ''),
          lastErrorAt: String(parsed.lastErrorAt || ''),
          lastErrorMessage: String(parsed.lastErrorMessage || ''),
          lastStage: String(parsed.lastStage || ''),
          lastModelUsed: String(parsed.lastModelUsed || ''),
          lastStatusOk: typeof parsed.lastStatusOk === 'boolean' ? parsed.lastStatusOk : null,
          lastStatusRateLimited: Boolean(parsed.lastStatusRateLimited),
          recentCalls: Array.isArray(parsed.recentCalls) ? parsed.recentCalls.slice(0, 15) : [],
        };
      }
    }
  } catch {
    // ignore corrupt telemetry file
  }
  return {
    totalCalls: 0,
    succeededCalls: 0,
    failedCalls: 0,
    fallbackCalls: 0,
    rateLimitedCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    totalLatencyMs: 0,
    lastLatencyMs: 0,
    lastCallAt: '',
    lastSuccessAt: '',
    lastErrorAt: '',
    lastErrorMessage: '',
    lastStage: '',
    lastModelUsed: '',
    lastStatusOk: null,
    lastStatusRateLimited: false,
    recentCalls: [],
  };
}

const telemetryState: PersistedTelemetryState = loadInitialTelemetry();
let inFlightRequests = 0;
let freeLlmUnreachableUntil = 0;
const recentApiErrorLogAt = new Map<string, number>();

function logApiFailureToBackend(entry: {
  provider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  stage: string;
  error: string;
  accountEmail?: string;
  rateLimited?: boolean;
}) {
  try {
    const key = `${entry.provider}:${entry.stage}:${entry.error.slice(0, 60)}`;
    const now = Date.now();
    const last = recentApiErrorLogAt.get(key) || 0;
    if (now - last < 15000) return;
    recentApiErrorLogAt.set(key, now);

    appendBackendLog(entry.accountEmail || '', {
      category: entry.stage.includes('browser') ? 'browser_error' : 'system',
      level: 'error',
      company: entry.provider === 'freellmapi' ? 'Free LLM API' : entry.provider === 'openrouter' ? 'OpenRouter' : 'Gemini API',
      title: `API Failure (${entry.stage || 'pipeline'})`,
      portal: entry.model || entry.provider,
      portalStatus: 'none',
      emailStatus: 'none',
      summary: `${entry.provider.toUpperCase()} error on ${entry.stage}: ${entry.error}`.slice(0, 480),
      backendDetail: `Provider=${entry.provider} | Model=${entry.model} | Stage=${entry.stage} | RateLimited=${Boolean(entry.rateLimited)} | Detail=${entry.error}`,
    });
  } catch {
    // non-fatal
  }
}

function persistTelemetry(): void {
  try {
    fs.mkdirSync(TELEMETRY_DIR, { recursive: true });
    fs.writeFileSync(TELEMETRY_FILE, JSON.stringify(telemetryState), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

function recordLlmCall(entry: {
  provider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  stage: string;
  ok: boolean;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  rateLimited?: boolean;
  fallbackUsed?: boolean;
  error?: string;
  accountEmail?: string;
}): void {
  const now = new Date().toISOString();
  const promptTokens = Math.max(0, Number(entry.promptTokens) || 0);
  const completionTokens = Math.max(0, Number(entry.completionTokens) || 0);
  const totalTokens = Math.max(promptTokens + completionTokens, Number(entry.totalTokens) || 0);
  const latencyMs = Math.max(0, Math.round(entry.latencyMs));

  telemetryState.totalCalls += 1;
  if (entry.ok) {
    telemetryState.succeededCalls += 1;
    telemetryState.lastSuccessAt = now;
    telemetryState.lastErrorMessage = '';
    telemetryState.lastStatusRateLimited = false;
  } else {
    telemetryState.failedCalls += 1;
    telemetryState.lastErrorAt = now;
    telemetryState.lastErrorMessage = String(entry.error || 'Request failed').slice(0, 240);
    telemetryState.lastStatusRateLimited = Boolean(entry.rateLimited);
    if (entry.rateLimited) {
      telemetryState.rateLimitedCalls += 1;
    }
  }
  if (entry.fallbackUsed) {
    telemetryState.fallbackCalls += 1;
  }
  telemetryState.promptTokens += promptTokens;
  telemetryState.completionTokens += completionTokens;
  telemetryState.totalTokens += totalTokens;
  telemetryState.totalLatencyMs += latencyMs;
  telemetryState.lastLatencyMs = latencyMs;
  telemetryState.lastCallAt = now;
  telemetryState.lastStage = entry.stage || 'general';
  telemetryState.lastModelUsed = entry.model;
  telemetryState.lastStatusOk = entry.ok;

  const rec: LlmCallRecord = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    provider: entry.provider,
    model: entry.model,
    stage: entry.stage || 'general',
    ok: entry.ok,
    latencyMs,
    promptTokens,
    completionTokens,
    totalTokens,
    ...(entry.fallbackUsed ? { fallbackUsed: true } : {}),
    ...(entry.error ? { error: String(entry.error).slice(0, 160) } : {}),
  };
  telemetryState.recentCalls = [rec, ...telemetryState.recentCalls].slice(0, 15);
  persistTelemetry();

  if (!entry.ok && entry.error) {
    logApiFailureToBackend({
      provider: entry.provider,
      model: entry.model,
      stage: entry.stage || 'general',
      error: entry.error,
      accountEmail: entry.accountEmail,
      rateLimited: entry.rateLimited,
    });
  }
}

export function getLlmUsageSnapshot(): LlmUsageSnapshot {
  const freeCfg = getFreeLlmConfig();
  const openRouterCfg = getOpenRouterConfig();
  const activeInfo = getActiveProviderInfo();
  const configured = Boolean(freeCfg || openRouterCfg || (!activeInfo.geminiDisabled && hasGeminiKey()));

  let status: LlmUsageSnapshot['status'] = 'idle';
  if (!configured) {
    status = 'offline';
  } else if (inFlightRequests > 0) {
    status = 'running';
  } else if (telemetryState.lastStatusRateLimited && telemetryState.lastStatusOk === false) {
    status = 'rate_limited';
  } else if (telemetryState.lastStatusOk === false) {
    status = 'error';
  } else if (telemetryState.lastStatusOk === true) {
    status = 'healthy';
  }

  return {
    configured,
    activeProvider: activeInfo.primaryProvider,
    model: activeInfo.model,
    baseUrl: activeInfo.freeLlmBaseUrl,
    status,
    inFlightRequests,
    totalCalls: telemetryState.totalCalls,
    succeededCalls: telemetryState.succeededCalls,
    failedCalls: telemetryState.failedCalls,
    fallbackCalls: telemetryState.fallbackCalls,
    rateLimitedCalls: telemetryState.rateLimitedCalls,
    promptTokens: telemetryState.promptTokens,
    completionTokens: telemetryState.completionTokens,
    totalTokens: telemetryState.totalTokens,
    lastLatencyMs: telemetryState.lastLatencyMs,
    avgLatencyMs:
      telemetryState.totalCalls > 0
        ? Math.round(telemetryState.totalLatencyMs / telemetryState.totalCalls)
        : 0,
    lastCallAt: telemetryState.lastCallAt,
    lastSuccessAt: telemetryState.lastSuccessAt,
    lastErrorAt: telemetryState.lastErrorAt,
    lastErrorMessage: telemetryState.lastErrorMessage,
    lastStage: telemetryState.lastStage,
    lastModelUsed: telemetryState.lastModelUsed || activeInfo.model,
    recentCalls: telemetryState.recentCalls,
  };
}

export async function pingFreeLlmHealth(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  latencyMs: number;
  message: string;
  usage: LlmUsageSnapshot;
}> {
  const started = Date.now();
  try {
    const res = await callPrimaryLlmText({
      systemInstruction: 'Reply with ONLY the JSON object {"ok":true}.',
      userPrompt: 'Health check ping.',
      expectJson: true,
      stage: 'health_ping',
    });
    return {
      ok: true,
      provider: res.provider,
      model: getLlmUsageSnapshot().lastModelUsed || getActiveProviderInfo().model,
      latencyMs: Date.now() - started,
      message: `${res.provider === 'freellmapi' ? 'Free LLM API' : res.provider} responded in ${Date.now() - started}ms.`,
      usage: getLlmUsageSnapshot(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'LLM gateway unreachable.';
    return {
      ok: false,
      provider: getActiveProviderInfo().primaryProvider,
      model: getActiveProviderInfo().model,
      latencyMs: Date.now() - started,
      message: msg,
      usage: getLlmUsageSnapshot(),
    };
  }
}

export class PipelineError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 500, code = 'PIPELINE_ERROR') {
    super(message);
    this.name = 'PipelineError';
    this.status = status;
    this.code = code;
  }
}

export interface FreeLlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function getFreeLlmConfig(): FreeLlmConfig | null {
  const apiKey = (
    process.env.FREE_LLM_API_KEY ||
    process.env.FREELLMAPI_KEY ||
    process.env.FREE_LLM_KEY
  )?.trim();
  if (!apiKey) {
    return null;
  }

  const rawBase =
    (
      process.env.FREE_LLM_API_BASE_URL ||
      process.env.FREELLMAPI_BASE_URL ||
      process.env.FREE_LLM_BASE_URL
    )?.trim() || 'https://api.freellmapi.com/v1';

  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  // Block cloud metadata hosts; on Vercel cloud, localhost/127.0.0.1 is unreachable so skip it to allow OpenRouter/Gemini
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    (process.env.VERCEL === '1' && (host === '127.0.0.1' || host === 'localhost'))
  ) {
    return null;
  }

  const normalizedBase = parsed.toString().replace(/\/+$/, '');
  const model =
    (process.env.FREE_LLM_API_MODEL || process.env.FREELLMAPI_MODEL || process.env.FREE_LLM_MODEL)?.trim() ||
    'auto';
  return { apiKey, baseUrl: normalizedBase, model };
}

export interface OpenRouterConfig {
  apiKey: string;
  model: string;
}

export function getOpenRouterConfig(): OpenRouterConfig | null {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;
  const model = process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free';
  return { apiKey, model };
}

export function hasGeminiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function isGeminiDisabled(): boolean {
  if (String(process.env.DISABLE_GEMINI_FALLBACK || '').trim().toLowerCase() === 'true') {
    return true;
  }
  return Boolean(getFreeLlmConfig());
}

export type PrimaryLlmPreference = 'auto' | 'freellmapi' | 'openrouter' | 'gemini';

export function getPrimaryProviderPreference(): PrimaryLlmPreference {
  const raw = String(process.env.PRIMARY_LLM_PROVIDER || 'auto').trim().toLowerCase();
  if (raw === 'freellmapi' || raw === 'openrouter' || raw === 'gemini') return raw;
  return 'auto';
}

export function getActiveProviderInfo() {
  const freeCfg = getFreeLlmConfig();
  const openRouterCfg = getOpenRouterConfig();
  const geminiOff = isGeminiDisabled();
  const pref = getPrimaryProviderPreference();

  const useOpenRouter =
    (pref === 'openrouter' && Boolean(openRouterCfg)) ||
    (pref === 'auto' && !freeCfg && Boolean(openRouterCfg));

  const useGemini =
    (pref === 'gemini' && hasGeminiKey()) ||
    (pref === 'auto' && !freeCfg && !openRouterCfg && !geminiOff && hasGeminiKey());

  if (useOpenRouter && openRouterCfg) {
    return {
      primaryProvider: 'openrouter' as const,
      model: openRouterCfg.model,
      openRouterConfigured: true,
      groundingProvider: !geminiOff && hasGeminiKey() ? ('gemini' as const) : ('none' as const),
      geminiDisabled: geminiOff,
      freeLlmBaseUrl: freeCfg?.baseUrl || null,
    };
  }

  if (useGemini) {
    return {
      primaryProvider: 'gemini' as const,
      model: PIPELINE_MODEL,
      openRouterConfigured: Boolean(openRouterCfg),
      groundingProvider: hasGeminiKey() ? ('gemini' as const) : ('none' as const),
      geminiDisabled: false,
      freeLlmBaseUrl: freeCfg?.baseUrl || null,
    };
  }

  if (freeCfg) {
    return {
      primaryProvider: 'freellmapi' as const,
      model: freeCfg.model,
      openRouterConfigured: Boolean(openRouterCfg),
      groundingProvider: geminiOff ? ('none' as const) : hasGeminiKey() ? ('gemini' as const) : ('none' as const),
      geminiDisabled: geminiOff,
      freeLlmBaseUrl: freeCfg.baseUrl,
    };
  }
  if (openRouterCfg) {
    return {
      primaryProvider: 'openrouter' as const,
      model: openRouterCfg.model,
      openRouterConfigured: true,
      groundingProvider: geminiOff ? ('none' as const) : hasGeminiKey() ? ('gemini' as const) : ('none' as const),
      geminiDisabled: geminiOff,
      freeLlmBaseUrl: null as string | null,
    };
  }
  return {
    primaryProvider: 'gemini' as const,
    model: PIPELINE_MODEL,
    openRouterConfigured: false,
    groundingProvider: !geminiOff && hasGeminiKey() ? ('gemini' as const) : ('none' as const),
    geminiDisabled: geminiOff,
    freeLlmBaseUrl: null as string | null,
  };
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new PipelineError(
      'GEMINI_API_KEY is not configured. Please verify your Gemini API key in Settings > Secrets.',
      500,
      'API_KEY_MISSING'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export async function callFreeLlmChat(params: {
  systemInstruction: string;
  userPrompt: string;
  expectJson?: boolean;
  stage?: string;
  imageBase64?: string;
  accountEmail?: string;
}): Promise<string> {
  const cfg = getFreeLlmConfig();
  if (!cfg) {
    throw new PipelineError(
      'FreeLLMAPI is not configured. Set FREE_LLM_API_KEY and FREE_LLM_API_BASE_URL in Settings > Secrets.',
      500,
      'FREE_LLM_NOT_CONFIGURED'
    );
  }

  const stage = params.stage || 'pipeline';
  if (stage === 'health_ping') {
    freeLlmUnreachableUntil = 0;
  } else if (freeLlmUnreachableUntil > Date.now()) {
    throw new PipelineError(
      'Could not reach FREE_LLM_API_BASE_URL (circuit breaker cooldown active — ping or wait 30s to retry).',
      502,
      'FREE_LLM_UNREACHABLE'
    );
  }

  const endpoint = cfg.baseUrl.endsWith('/chat/completions')
    ? cfg.baseUrl
    : `${cfg.baseUrl}/chat/completions`;

  const cleanImageB64 = (params.imageBase64 || '').trim();
  const makeBody = (includeJsonMode: boolean, includeImage: boolean) => ({
    model: cfg.model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      includeImage && cleanImageB64
        ? {
            role: 'user',
            content: [
              { type: 'text', text: params.userPrompt },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cleanImageB64}` } },
            ],
          }
        : { role: 'user', content: params.userPrompt },
    ],
    ...(includeJsonMode ? { response_format: { type: 'json_object' } } : {}),
  });

  const startedAt = Date.now();
  inFlightRequests += 1;

  const execute = async (includeJsonMode: boolean, includeImage: boolean) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(makeBody(includeJsonMode, includeImage)),
        signal: controller.signal,
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const errMsg =
          payload?.error?.message ||
          payload?.message ||
          `FreeLLMAPI request failed with HTTP ${response.status}`;
        return { ok: false as const, status: response.status, errMsg };
      }

      const rawContent = payload?.choices?.[0]?.message?.content;
      const content =
        typeof rawContent === 'string'
          ? rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
          : '';
      if (!content) {
        return { ok: false as const, status: 502, errMsg: 'FreeLLMAPI returned an empty completion.' };
      }

      const usageObj = payload?.usage;
      const promptTokens = Number(usageObj?.prompt_tokens) || Math.round((params.systemInstruction.length + params.userPrompt.length) / 4);
      const completionTokens = Number(usageObj?.completion_tokens) || Math.round(content.length / 4);
      const totalTokens = Number(usageObj?.total_tokens) || promptTokens + completionTokens;
      const resolvedModel = typeof payload?.model === 'string' && payload.model.trim() ? payload.model.trim() : cfg.model;

      return {
        ok: true as const,
        content,
        promptTokens,
        completionTokens,
        totalTokens,
        resolvedModel,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new PipelineError(
        isAbort
          ? 'FreeLLMAPI gateway timed out. Check that your FreeLLMAPI URL is reachable from the cloud.'
          : 'Could not reach FREE_LLM_API_BASE_URL. Ensure your FreeLLMAPI gateway is online and publicly reachable via HTTPS.',
        502,
        'FREE_LLM_UNREACHABLE'
      );
    } finally {
      clearTimeout(timeout);
    }
  };

  try {
    let result = await execute(Boolean(params.expectJson), Boolean(cleanImageB64));
    if (!result.ok && cleanImageB64 && [400, 404, 415, 422, 429, 500, 502, 503].includes(result.status)) {
      // Gateway/model may be text-only or vision-rate-limited; retry cleanly without image_url part
      result = await execute(Boolean(params.expectJson), false);
    }
    if (!result.ok && params.expectJson && [400, 404, 422, 500, 502].includes(result.status)) {
      // Many local/free OpenAI-compatible gateways reject response_format: json_object or fail structured output; retry without it
      result = await execute(false, false);
    }

    if (!result.ok) {
      const isRateLimited = result.status === 429 || /rate limit|quota|too many/i.test(result.errMsg);
      recordLlmCall({
        provider: 'freellmapi',
        model: cfg.model,
        stage,
        ok: false,
        latencyMs: Date.now() - startedAt,
        rateLimited: isRateLimited,
        error: result.errMsg,
        accountEmail: params.accountEmail,
      });
      if (result.status === 401 || result.status === 403) {
        throw new PipelineError(
          'FreeLLMAPI rejected FREE_LLM_API_KEY. Verify your key in Settings > Secrets.',
          403,
          'FREE_LLM_AUTH_ERROR'
        );
      }
      throw new PipelineError(result.errMsg, result.status >= 400 ? result.status : 502, 'FREE_LLM_ERROR');
    }

    freeLlmUnreachableUntil = 0;
    recordLlmCall({
      provider: 'freellmapi',
      model: result.resolvedModel,
      stage,
      ok: true,
      latencyMs: Date.now() - startedAt,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      totalTokens: result.totalTokens,
      accountEmail: params.accountEmail,
    });
    return result.content;
  } catch (err) {
    if (err instanceof PipelineError && err.code === 'FREE_LLM_UNREACHABLE') {
      freeLlmUnreachableUntil = Date.now() + 30_000;
      recordLlmCall({
        provider: 'freellmapi',
        model: cfg.model,
        stage,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: err.message,
        accountEmail: params.accountEmail,
      });
    }
    throw err;
  } finally {
    inFlightRequests = Math.max(0, inFlightRequests - 1);
  }
}

export async function callOpenRouterChat(params: {
  systemInstruction: string;
  userPrompt: string;
  expectJson?: boolean;
  stage?: string;
  fallbackUsed?: boolean;
  imageBase64?: string;
  accountEmail?: string;
}): Promise<string> {
  const cfg = getOpenRouterConfig();
  if (!cfg) {
    throw new PipelineError(
      'OPENROUTER_API_KEY is not configured in Settings > Secrets.',
      500,
      'OPENROUTER_NOT_CONFIGURED'
    );
  }

  const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
  const cleanImageB64 = (params.imageBase64 || '').trim();
  const makeBody = (includeJsonMode: boolean, includeImage: boolean) => ({
    model: cfg.model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      includeImage && cleanImageB64
        ? {
            role: 'user',
            content: [
              { type: 'text', text: params.userPrompt },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${cleanImageB64}` } },
            ],
          }
        : { role: 'user', content: params.userPrompt },
    ],
    ...(includeJsonMode ? { response_format: { type: 'json_object' } } : {}),
  });

  const startedAt = Date.now();
  const stage = params.stage || 'pipeline';
  inFlightRequests += 1;

  const execute = async (includeJsonMode: boolean, includeImage: boolean) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
          'HTTP-Referer': process.env.APP_URL?.trim() || 'https://aistudio.google.com',
          'X-Title': 'A&I Career Consultancy',
        },
        body: JSON.stringify(makeBody(includeJsonMode, includeImage)),
        signal: controller.signal,
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const errMsg =
          payload?.error?.message ||
          payload?.message ||
          `OpenRouter request failed with HTTP ${response.status}`;
        return { ok: false as const, status: response.status, errMsg };
      }

      const rawContent = payload?.choices?.[0]?.message?.content;
      const content =
        typeof rawContent === 'string'
          ? rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
          : '';
      if (!content) {
        return { ok: false as const, status: 502, errMsg: 'OpenRouter returned an empty completion.' };
      }

      const usageObj = payload?.usage;
      const promptTokens = Number(usageObj?.prompt_tokens) || Math.round((params.systemInstruction.length + params.userPrompt.length) / 4);
      const completionTokens = Number(usageObj?.completion_tokens) || Math.round(content.length / 4);
      const totalTokens = Number(usageObj?.total_tokens) || promptTokens + completionTokens;
      const resolvedModel = typeof payload?.model === 'string' && payload.model.trim() ? payload.model.trim() : cfg.model;

      return {
        ok: true as const,
        content,
        promptTokens,
        completionTokens,
        totalTokens,
        resolvedModel,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new PipelineError(
        isAbort ? 'OpenRouter request timed out.' : 'Could not reach OpenRouter API.',
        502,
        'OPENROUTER_UNREACHABLE'
      );
    } finally {
      clearTimeout(timeout);
    }
  };

  try {
    let result = await execute(Boolean(params.expectJson), Boolean(cleanImageB64));
    if (!result.ok && cleanImageB64 && [400, 404, 415, 422, 429, 500, 502, 503].includes(result.status)) {
      result = await execute(Boolean(params.expectJson), false);
    }
    if (!result.ok && params.expectJson && [400, 404, 422, 500, 502].includes(result.status)) {
      result = await execute(false, false);
    }
    if (!result.ok && [502, 503].includes(result.status)) {
      await new Promise((r) => setTimeout(r, 400));
      result = await execute(false, false);
    }

    if (!result.ok) {
      recordLlmCall({
        provider: 'openrouter',
        model: cfg.model,
        stage,
        ok: false,
        latencyMs: Date.now() - startedAt,
        rateLimited: result.status === 429,
        fallbackUsed: params.fallbackUsed,
        error: result.errMsg,
        accountEmail: params.accountEmail,
      });
      throw new PipelineError(result.errMsg, result.status >= 400 ? result.status : 502, 'OPENROUTER_ERROR');
    }

    recordLlmCall({
      provider: 'openrouter',
      model: result.resolvedModel,
      stage,
      ok: true,
      latencyMs: Date.now() - startedAt,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      totalTokens: result.totalTokens,
      fallbackUsed: params.fallbackUsed,
      accountEmail: params.accountEmail,
    });
    return result.content;
  } catch (err) {
    if (err instanceof PipelineError && err.code === 'OPENROUTER_UNREACHABLE') {
      recordLlmCall({
        provider: 'openrouter',
        model: cfg.model,
        stage,
        ok: false,
        latencyMs: Date.now() - startedAt,
        fallbackUsed: params.fallbackUsed,
        error: err.message,
        accountEmail: params.accountEmail,
      });
    }
    throw err;
  } finally {
    inFlightRequests = Math.max(0, inFlightRequests - 1);
  }
}

export function extractJsonObjectString(raw: string): string {
  const withoutThink = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : withoutThink;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  const sliced =
    firstBrace >= 0 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;
  // Clean common LLM trailing comma mistakes safely
  return sliced.replace(/,\s*([}\]])/g, '$1');
}

export function mapGeminiError(error: unknown): PipelineError {
  if (error instanceof PipelineError) {
    return error;
  }
  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return new PipelineError(
      'Gemini API key was rejected. Please check or select a valid API key in Settings > Secrets.',
      403,
      'API_KEY_INVALID'
    );
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return new PipelineError(
      'Gemini API rate limit or free-tier quota was reached. Wait a moment and retry, or select a billing-enabled key in Settings > Secrets.',
      429,
      'RESOURCE_EXHAUSTED'
    );
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return new PipelineError(
      'The configured Gemini model could not be reached. Please try again shortly.',
      404,
      'MODEL_NOT_FOUND'
    );
  }
  return new PipelineError(msg || 'An unexpected AI pipeline error occurred.', 500, 'PIPELINE_ERROR');
}

export async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message.toLowerCase() : '';
      const isTransient = msg.includes('503') || msg.includes('500') || msg.includes('overloaded') || msg.includes('timeout');
      if (!isTransient || attempt === maxAttempts) {
        throw mapGeminiError(error);
      }
      await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    }
  }
  throw mapGeminiError(lastError);
}

const PRIVATE_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\./,
  /^::1$/,
  /^fc/i,
  /^fd/i,
  /^fe80:/i,
];

export function assertSafePublicUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed.length > 1000) {
    throw new PipelineError('Please provide a valid http or https job posting URL.', 400, 'INVALID_URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PipelineError('Invalid URL format. Include https:// at the start of the link.', 400, 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PipelineError('Only http and https URLs are supported.', 400, 'INVALID_PROTOCOL');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(hostname))
  ) {
    throw new PipelineError('Private, local, or internal network URLs are not permitted.', 400, 'BLOCKED_HOST');
  }

  return parsed.toString();
}

export async function generateGeminiWithFallback(
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>,
  models: readonly string[] = GEMINI_FALLBACK_MODELS
) {
  if (isGeminiDisabled()) {
    throw new PipelineError(
      'Gemini API is disabled because Free LLM API is configured or DISABLE_GEMINI_FALLBACK=true.',
      503,
      'GEMINI_DISABLED'
    );
  }
  const ai = getGeminiClient();
  let lastError: unknown;

  for (const model of models) {
    try {
      return await ai.models.generateContent({
        ...params,
        model,
      });
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
      const shouldTryNext =
        msg.includes('503') ||
        msg.includes('unavailable') ||
        msg.includes('overloaded') ||
        msg.includes('429') ||
        msg.includes('resource_exhausted') ||
        msg.includes('quota');
      if (!shouldTryNext) {
        throw mapGeminiError(error);
      }
    }
  }
  throw mapGeminiError(lastError);
}

export async function callPrimaryLlmText(params: {
  systemInstruction: string;
  userPrompt: string;
  expectJson?: boolean;
  stage?: string;
  imageBase64?: string;
  accountEmail?: string;
}): Promise<{ text: string; provider: 'freellmapi' | 'openrouter' | 'gemini' }> {
  const freeCfg = getFreeLlmConfig();
  const openRouterCfg = getOpenRouterConfig();
  const geminiOff = isGeminiDisabled();
  const pref = getPrimaryProviderPreference();
  const stage = params.stage || 'pipeline';

  if (pref === 'openrouter' && openRouterCfg) {
    try {
      const text = await callOpenRouterChat({ ...params, stage });
      return { text, provider: 'openrouter' };
    } catch (err) {
      if (freeCfg) {
        const text = await callFreeLlmChat({ ...params, stage });
        return { text, provider: 'freellmapi' };
      }
      throw err;
    }
  }

  if (freeCfg && pref !== 'gemini') {
    try {
      const text = await callFreeLlmChat({ ...params, stage });
      return { text, provider: 'freellmapi' };
    } catch (err) {
      const isAuth = err instanceof PipelineError && err.code === 'FREE_LLM_AUTH_ERROR';
      const allowFallback =
        pref === 'auto' || String(process.env.ALLOW_OPENROUTER_FALLBACK || '').trim().toLowerCase() === 'true';
      if (!isAuth && allowFallback && openRouterCfg) {
        const text = await callOpenRouterChat({ ...params, stage, fallbackUsed: true });
        return { text, provider: 'openrouter' };
      }
      throw err;
    }
  }

  if (openRouterCfg) {
    try {
      const text = await callOpenRouterChat({ ...params, stage });
      return { text, provider: 'openrouter' };
    } catch (err) {
      const isRateLimit = err instanceof PipelineError && err.status === 429;
      if (isRateLimit && hasGeminiKey()) {
        // Fall through to Gemini below when OpenRouter daily free limit (50/day) is reached
      } else {
        throw err;
      }
    }
  }

  if ((!geminiOff || openRouterCfg) && hasGeminiKey()) {
    const started = Date.now();
    inFlightRequests += 1;
    try {
      const response = await generateGeminiWithFallback({
        contents: params.imageBase64
          ? {
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: params.imageBase64 } },
                { text: params.userPrompt },
              ],
            }
          : params.userPrompt,
        config: {
          systemInstruction: params.systemInstruction,
          ...(params.expectJson ? { responseMimeType: 'application/json' } : {}),
        },
      });
      const text = (response.text || '').trim();
      if (!text) {
        throw new PipelineError('Primary LLM returned an empty response.', 502, 'EMPTY_MODEL_RESPONSE');
      }
      recordLlmCall({
        provider: 'gemini',
        model: PIPELINE_MODEL,
        stage,
        ok: true,
        latencyMs: Date.now() - started,
        accountEmail: params.accountEmail,
      });
      return { text, provider: 'gemini' };
    } catch (err) {
      const mapped = mapGeminiError(err);
      recordLlmCall({
        provider: 'gemini',
        model: PIPELINE_MODEL,
        stage,
        ok: false,
        latencyMs: Date.now() - started,
        rateLimited: mapped.status === 429,
        error: mapped.message,
        accountEmail: params.accountEmail,
      });
      throw mapped;
    } finally {
      inFlightRequests = Math.max(0, inFlightRequests - 1);
    }
  }

  throw new PipelineError(
    'No LLM provider configured. Set FREE_LLM_API_KEY and FREE_LLM_API_BASE_URL in your environment.',
    503,
    'NO_LLM_CONFIGURED'
  );
}

export const BLOCKED_JOB_PORTAL_DOMAINS = new Set([
  'internshala.com',
  'naukri.com',
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
  'remotive.com',
  'remoteok.com',
  'weworkremotely.com',
  'jobicy.com',
  'himalayas.app',
  'arbeitnow.com',
  'themuse.com',
  'foundit.in',
  'shine.com',
  'timesjobs.com',
  'monsterindia.com',
  'monster.com',
  'freshersworld.com',
  'cutshort.io',
  'instahyre.com',
  'wellfound.com',
  'angel.co',
  'apna.co',
  'workindia.in',
  'work.in',
  'quikr.com',
  'olx.in',
  'ziprecruiter.com',
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'myworkdayjobs.com',
  'smartrecruiters.com',
  'bamboohr.com',
]);

const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'domain.com',
  'email.com',
  'test.com',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'w3.org',
  'schema.org',
  'googleusercontent.com',
  'gravatar.com',
  'github.com',
  'users.noreply.github.com',
  ...Array.from(BLOCKED_JOB_PORTAL_DOMAINS),
]);

const IGNORED_EMAIL_PREFIXES = [
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'webmaster',
  'privacy',
  'abuse',
  'dmca',
  'legal',
  'security',
  'support-bot',
  'complaints',
  'complaint',
  'grievance',
  'grievances',
  'spam',
  'unsubscribe',
  'billing',
  'invoice',
  'invoices',
  'refund',
  'refunds',
  'feedback',
  'bgv',
  'exemployee',
  'exemployeebgv',
  'verification',
  'alumni',
];

const HR_LOCAL_PART_PATTERNS = [
  /^hr([._+-]|$|\d)/i,
  /^hrd([._+-]|$|\d)/i,
  /human[._-]?resource/i,
  /career/i,
  /recruit/i,
  /talent/i,
  /hiring/i,
  /^jobs?([._+-]|$|\d)/i,
  /people([._-]?ops|team)?/i,
  /^apply([._+-]|$)/i,
  /^resume([._+-]|$)/i,
  /^cv([._+-]|$)/i,
  /^join(us)?([._+-]|$)/i,
  /workwithus/i,
  /placement/i,
  /staffing/i,
  /^ta([._+-]|$)/i,
  /opportunit/i,
];

const FREE_WEBMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'yahoo.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'rediffmail.com',
  'proton.me',
  'protonmail.com',
  'icloud.com',
  'zoho.com',
]);

const HIRING_EMAIL_KEYWORDS = [
  'hr',
  'career',
  'recruit',
  'talent',
  'hiring',
  'job',
  'people',
  'apply',
  'resume',
  'join',
  'team',
  'hello',
  'contact',
  'info',
];

export function isHrEmailAddress(email: string): boolean {
  const cleaned = String(email || '').trim().toLowerCase();
  const [local] = cleaned.split('@');
  if (!local) return false;
  return HR_LOCAL_PART_PATTERNS.some((re) => re.test(local));
}

export function isBlockedPortalOrComplaintEmail(email: string): boolean {
  const cleaned = String(email || '').trim().toLowerCase();
  if (!cleaned.includes('@')) return false;
  const [local, domain] = cleaned.split('@');
  if (!local || !domain) return true;
  for (const portal of BLOCKED_JOB_PORTAL_DOMAINS) {
    if (domain === portal || domain.endsWith(`.${portal}`)) return true;
  }
  if (local.length <= 2 && !['hr', 'ta', 'cv'].includes(local)) {
    return true;
  }
  if (/bgv|exemployee|grievance|complaint|noreply|no-reply/.test(local)) {
    return true;
  }
  if (
    IGNORED_EMAIL_PREFIXES.some(
      (prefix) => local === prefix || local.startsWith(`${prefix}+`) || local.startsWith(`${prefix}.`) || local.startsWith(`${prefix}_`)
    )
  ) {
    return true;
  }
  return false;
}

export type ClassifiedEmailType = 'hr_verified' | 'company_general' | 'external_hr' | 'none';

export interface ClassifiedEmailEntry {
  email: string;
  type: Exclude<ClassifiedEmailType, 'none'>;
  matchesCompanyDomain: boolean;
  isHr: boolean;
  score: number;
}

function getRootDomain(hostOrUrl: string): string {
  try {
    const host = hostOrUrl.includes('://')
      ? new URL(hostOrUrl).hostname.toLowerCase()
      : hostOrUrl.toLowerCase().trim();
    const bare = host.replace(/^www\./, '');
    const parts = bare.split('.').filter(Boolean);
    if (parts.length <= 2) return bare;
    const lastTwo = parts.slice(-2).join('.');
    if (['co.in', 'org.in', 'net.in', 'ac.in', 'co.uk', 'com.au', 'co.jp'].includes(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  } catch {
    return '';
  }
}

const BRAND_STOP_WORDS = new Set([
  'private',
  'pvt',
  'ltd',
  'limited',
  'llp',
  'llc',
  'inc',
  'corp',
  'corporation',
  'company',
  'co',
  'india',
  'kolkata',
  'group',
  'technologies',
  'technology',
  'solutions',
  'services',
  'consulting',
  'consultancy',
  'systems',
  'software',
  'digital',
  'global',
  'enterprises',
]);

export function classifyAndRankCompanyEmails(params: {
  emails: string[];
  companyName: string;
  companyWebsiteUrl?: string;
  scrapedFromOfficialWebsite?: boolean;
}): {
  bestEmail: string;
  emailType: ClassifiedEmailType;
  allVerifiedEmails: ClassifiedEmailEntry[];
} {
  const siteRoot = params.companyWebsiteUrl ? getRootDomain(params.companyWebsiteUrl) : '';
  const companyTokens = (params.companyName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !BRAND_STOP_WORDS.has(w));
  const primaryBrand = companyTokens[0] || '';
  const joinedBrand = companyTokens.slice(0, 2).join('');

  const deduped = Array.from(
    new Set(
      (params.emails || [])
        .map((e) => String(e || '').trim().toLowerCase())
        .filter((e) => e && isUsefulContactEmail(e) && !isBlockedPortalOrComplaintEmail(e))
    )
  );

  const scored: ClassifiedEmailEntry[] = [];

  for (const email of deduped) {
    const [local, domain] = email.split('@');
    if (!local || !domain) continue;
    const emailRoot = getRootDomain(domain);
    const domainBase = emailRoot.split('.')[0] || '';
    const isFree = FREE_WEBMAIL_DOMAINS.has(domain);
    const isHr = isHrEmailAddress(email);

    const matchesWebsiteDomain = Boolean(siteRoot && emailRoot && emailRoot === siteRoot);
    const matchesCompanyBrand =
      !isFree &&
      Boolean(
        (primaryBrand.length >= 4 && domainBase.includes(primaryBrand)) ||
          (joinedBrand.length >= 4 && domainBase.includes(joinedBrand)) ||
          (domainBase.length >= 4 && primaryBrand.includes(domainBase))
      );
    const matchesCompanyDomain = matchesWebsiteDomain || matchesCompanyBrand;

    const freeMailMentionsCompany =
      isFree &&
      Boolean(
        (primaryBrand.length >= 4 && local.includes(primaryBrand)) ||
          (joinedBrand.length >= 4 && local.includes(joinedBrand))
      );

    let score = 0;
    let type: Exclude<ClassifiedEmailType, 'none'> = 'company_general';

    if (matchesCompanyDomain && isHr) {
      // Gold standard: hr@company.com / careers@company.in
      score = 120 + scoreEmailPriority(email);
      type = 'hr_verified';
    } else if (freeMailMentionsCompany && isHr) {
      // Small/SMB Indian company using hr.companyname@gmail.com
      score = 95 + scoreEmailPriority(email);
      type = 'hr_verified';
    } else if (matchesCompanyDomain) {
      // Official company domain general inbox: contact@company.in / info@company.com
      score = 80 + scoreEmailPriority(email);
      type = 'company_general';
    } else if (params.scrapedFromOfficialWebsite && isHr) {
      // HR email explicitly published on the company's own website (e.g. parent brand domain)
      score = 72 + scoreEmailPriority(email);
      type = 'external_hr';
    } else if (freeMailMentionsCompany) {
      // Official SMB Gmail containing the company name
      score = 62 + scoreEmailPriority(email);
      type = 'company_general';
    } else if (params.scrapedFromOfficialWebsite && !isFree) {
      // Corporate email published directly on the company's own site
      score = 52 + scoreEmailPriority(email);
      type = 'company_general';
    } else if (params.scrapedFromOfficialWebsite && isFree && isHr) {
      score = 45 + scoreEmailPriority(email);
      type = 'external_hr';
    } else if (!siteRoot && !isFree && isHr) {
      // Dedicated HR inbox when company domain wasn't pre-resolved
      score = 40 + scoreEmailPriority(email);
      type = 'external_hr';
    } else {
      // Skip unrelated third-party or unverified generic free webmails
      continue;
    }

    scored.push({
      email,
      type,
      matchesCompanyDomain,
      isHr,
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score);

  return {
    bestEmail: scored[0]?.email || '',
    emailType: scored[0]?.type || 'none',
    allVerifiedEmails: scored.slice(0, 6),
  };
}

function scoreEmailPriority(email: string): number {
  const lower = email.toLowerCase();
  const [local] = lower.split('@');
  if (!local) return 0;
  let score = 10;
  for (let i = 0; i < HIRING_EMAIL_KEYWORDS.length; i++) {
    if (local.includes(HIRING_EMAIL_KEYWORDS[i])) {
      score += 30 - i;
      break;
    }
  }
  return score;
}

const VALID_EMAIL_TLDS = new Set([
  'com',
  'in',
  'org',
  'net',
  'io',
  'co',
  'ai',
  'dev',
  'tech',
  'app',
  'biz',
  'info',
  'edu',
  'gov',
  'ac',
  'us',
  'uk',
  'ca',
  'au',
  'de',
  'fr',
  'nl',
  'sg',
  'ae',
  'me',
  'tv',
  'gg',
  'cc',
  'xyz',
  'pro',
  'cloud',
  'digital',
  'agency',
  'studio',
  'solutions',
  'services',
  'consulting',
  'software',
  'systems',
  'group',
  'global',
  'world',
  'online',
  'site',
  'store',
  'live',
  'work',
  'jobs',
  'careers',
  'media',
  'design',
  'finance',
  'ventures',
  'capital',
  'labs',
  'health',
  'care',
  'academy',
  'india',
]);

function isUsefulContactEmail(raw: string): boolean {
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length < 5 || cleaned.length > 254) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(cleaned)) return false;
  const [local, domain] = cleaned.split('@');
  if (!local || !domain) return false;
  if (IGNORED_EMAIL_DOMAINS.has(domain)) return false;
  const tld = domain.split('.').pop() || '';
  if (!VALID_EMAIL_TLDS.has(tld)) return false;
  if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|ico|woff|ttf)$/i.test(domain)) return false;
  if (IGNORED_EMAIL_PREFIXES.some((prefix) => local === prefix || local.startsWith(`${prefix}+`) || local.startsWith(`${prefix}.`))) {
    return false;
  }
  return true;
}

function normalizePhoneCandidate(raw: string): string {
  const trimmed = raw.replace(/^(tel:|phone:|call:|whatsapp:)/i, '').trim();
  const compact = trimmed.replace(/\s+/g, ' ').replace(/^[:\-\s]+|[:\-\s]+$/g, '');
  // Must strictly contain only valid phone characters (never URLs, query strings, or words)
  if (!/^[+\d\s().-]+$/.test(compact)) return '';
  const digits = compact.replace(/\D/g, '');
  // Reject too-short numbers, dates, timestamps, or absurdly long IDs
  if (digits.length < 8 || digits.length > 15) return '';
  // Reject obvious years/date ranges like 2024-2025 or 2026-12-12
  if (/^(19|20)\d{2}[\s\-/]+(19|20)\d{2}$/.test(compact)) return '';
  if (/^(19|20)\d{2}[-\/.](0?[1-9]|1[0-2])[-\/.](0?[1-9]|[12]\d|3[01])$/.test(compact)) return '';
  // Reject all identical digits (e.g. 0000000000)
  if (/^(\d)\1{7,}$/.test(digits)) return '';
  return compact.slice(0, 64);
}

function decodeCloudflareEmail(hex: string): string {
  try {
    const clean = hex.trim();
    if (clean.length < 4 || clean.length % 2 !== 0) return '';
    const key = parseInt(clean.slice(0, 2), 16);
    if (Number.isNaN(key)) return '';
    let out = '';
    for (let i = 2; i < clean.length; i += 2) {
      const code = parseInt(clean.slice(i, i + 2), 16) ^ key;
      out += String.fromCharCode(code);
    }
    return out;
  } catch {
    return '';
  }
}

export function extractContactsFromHtmlOrText(input: {
  html?: string;
  text?: string;
}): { emails: string[]; phones: string[] } {
  const rawHtml = input.html || '';
  const rawText = input.text || '';
  const emailSet = new Set<string>();
  const phoneSet = new Set<string>();

  // 1. Direct mailto: links in raw HTML (highest precision)
  const mailtoRegex = /href\s*=\s*["']mailto:([^"'?#\s>]+)/gi;
  for (const match of rawHtml.matchAll(mailtoRegex)) {
    const decoded = (() => {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    })();
    for (const part of decoded.split(/[,;]/)) {
      const candidate = part.trim();
      if (isUsefulContactEmail(candidate)) {
        emailSet.add(candidate.toLowerCase());
      }
    }
  }

  // 1b. Cloudflare email protection (data-cfemail or /cdn-cgi/l/email-protection#hex)
  const cfAttrRegex = /data-cfemail\s*=\s*["']([0-9a-fA-F]{4,120})["']/gi;
  for (const match of rawHtml.matchAll(cfAttrRegex)) {
    const decoded = decodeCloudflareEmail(match[1]);
    if (isUsefulContactEmail(decoded)) emailSet.add(decoded.toLowerCase());
  }
  const cfHrefRegex = /\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]{4,120})/gi;
  for (const match of rawHtml.matchAll(cfHrefRegex)) {
    const decoded = decodeCloudflareEmail(match[1]);
    if (isUsefulContactEmail(decoded)) emailSet.add(decoded.toLowerCase());
  }

  // 2. Direct tel: and wa.me links in raw HTML
  const telRegex = /href\s*=\s*["'](?:tel:|https?:\/\/(?:api\.)?whatsapp\.com\/send\?phone=|https?:\/\/wa\.me\/)([^"'&#\s>]+)/gi;
  for (const match of rawHtml.matchAll(telRegex)) {
    const normalized = normalizePhoneCandidate(decodeURIComponent(match[1] || ''));
    if (normalized) phoneSet.add(normalized);
  }

  // 3. Plain-text email regex across visible text (decoding common HTML entities & obfuscation)
  const strippedHtml = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#64;|&commat;|&#x40;/gi, '@')
    .replace(/&#46;|&period;|&#x2e;/gi, '.');
  const combinedText = `${rawText}\n${strippedHtml}`;

  const emailRegex = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}\b/g;
  for (const match of combinedText.matchAll(emailRegex)) {
    const candidate = match[0].trim();
    if (isUsefulContactEmail(candidate)) {
      emailSet.add(candidate.toLowerCase());
    }
  }

  // 3b. Obfuscated text emails like "hr [at] company [dot] in" or "careers (at) company (dot) com"
  const obfuscatedEmailRegex =
    /\b([a-zA-Z0-9._%+-]{2,40})\s*(?:\[at\]|\(at\)|\s+at\s+)\s*([a-zA-Z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\.)\s*[a-zA-Z0-9-]+)+)\b/gi;
  for (const match of combinedText.matchAll(obfuscatedEmailRegex)) {
    const local = match[1].trim();
    const domain = match[2].replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, '.').replace(/\s+/g, '');
    const candidate = `${local}@${domain}`;
    if (isUsefulContactEmail(candidate)) {
      emailSet.add(candidate.toLowerCase());
    }
  }

  // 4. Plain-text phone numbers (international +91/+, Kolkata 033, or contact-keyword labeled)
  const intlPhoneRegex = /(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d[\s.-]?){7,13}\d)/g;
  for (const match of combinedText.matchAll(intlPhoneRegex)) {
    const normalized = normalizePhoneCandidate(match[0]);
    if (normalized) phoneSet.add(normalized);
  }

  // Kolkata / India landline & STD formats like 033-2357-1234 or 033 4001 2345
  const indiaStdPhoneRegex = /\b(?:033|080|022|011|040|044|020)[\s.-]?\d{3,4}[\s.-]?\d{4}\b/g;
  for (const match of combinedText.matchAll(indiaStdPhoneRegex)) {
    const normalized = normalizePhoneCandidate(match[0]);
    if (normalized) phoneSet.add(normalized);
  }

  const labeledPhoneRegex =
    /(?:phone|tel|telephone|mobile|mob|cell|call|whatsapp|helpline|office|contact\s*(?:no|number|us)?)[\s:.-]{1,8}(\+?\d[\d\s().-]{7,18}\d)/gi;
  for (const match of combinedText.matchAll(labeledPhoneRegex)) {
    const normalized = normalizePhoneCandidate(match[1]);
    if (normalized) phoneSet.add(normalized);
  }

  const emails = Array.from(emailSet)
    .sort((a, b) => scoreEmailPriority(b) - scoreEmailPriority(a))
    .slice(0, 6);

  const phones = Array.from(phoneSet).slice(0, 6);
  return { emails, phones };
}

export async function fetchPublicPageText(
  rawUrl: string,
  timeoutMs = 10000
): Promise<{ finalUrl: string; text: string; rawHtml: string; emails: string[]; phones: string[] }> {
  let currentUrl = assertSafePublicUrl(rawUrl);

  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CadenceJobParser/1.0)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9',
        },
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) break;
        const resolved = new URL(location, currentUrl).toString();
        currentUrl = assertSafePublicUrl(resolved);
        continue;
      }

      if (!response.ok) {
        throw new PipelineError(
          `Could not fetch that job URL (HTTP ${response.status}). Copy the job description and use the Paste Description tab instead.`,
          422,
          'URL_UNREADABLE'
        );
      }

      const rawHtml = (await response.text()).slice(0, 400000);
      const stripped = rawHtml
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim();

      const { emails, phones } = extractContactsFromHtmlOrText({ html: rawHtml, text: stripped });

      return { finalUrl: currentUrl, text: stripped.slice(0, 30000), rawHtml, emails, phones };
    } catch (err) {
      if (err instanceof PipelineError) throw err;
      throw new PipelineError(
        'This URL could not be loaded automatically (it may require sign-in or block automated fetches). Copy the job description and use the Paste Description tab instead.',
        422,
        'URL_UNREADABLE'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  throw new PipelineError(
    'Too many redirects while reading that URL. Copy the job description into the Paste Description tab instead.',
    422,
    'URL_UNREADABLE'
  );
}

function maskSecret(val?: string | null): string {
  const clean = String(val || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export interface LlmSettingsSummary {
  primaryProviderPreference: PrimaryLlmPreference;
  activeProvider: 'freellmapi' | 'openrouter' | 'gemini';
  freeLlmKeyConfigured: boolean;
  freeLlmKeyMasked: string;
  freeLlmBaseUrl: string;
  cloudflareTunnelUrl: string;
  freeLlmModel: string;
  openRouterKeyConfigured: boolean;
  openRouterKeyMasked: string;
  openRouterModel: string;
  geminiKeyConfigured: boolean;
  geminiKeyMasked: string;
  geminiDisabled: boolean;
  usage: LlmUsageSnapshot;
}

export function getLlmSettingsSummary(): LlmSettingsSummary {
  const active = getActiveProviderInfo();
  const freeKey = (
    process.env.FREE_LLM_API_KEY ||
    process.env.FREELLMAPI_KEY ||
    process.env.FREE_LLM_KEY ||
    ''
  ).trim();
  const openRouterKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  return {
    primaryProviderPreference: getPrimaryProviderPreference(),
    activeProvider: active.primaryProvider,
    freeLlmKeyConfigured: Boolean(freeKey),
    freeLlmKeyMasked: maskSecret(freeKey),
    freeLlmBaseUrl:
      (
        process.env.CLOUDFLARE_TUNNEL_URL ||
        process.env.FREE_LLM_API_BASE_URL ||
        process.env.FREELLMAPI_BASE_URL ||
        process.env.FREE_LLM_BASE_URL ||
        'https://api.freellmapi.com/v1'
      ).trim(),
    cloudflareTunnelUrl: (process.env.CLOUDFLARE_TUNNEL_URL || '').trim(),
    freeLlmModel:
      (process.env.FREE_LLM_API_MODEL || process.env.FREELLMAPI_MODEL || process.env.FREE_LLM_MODEL || 'auto').trim(),
    openRouterKeyConfigured: Boolean(openRouterKey),
    openRouterKeyMasked: maskSecret(openRouterKey),
    openRouterModel: (process.env.OPENROUTER_MODEL || 'openrouter/free').trim(),
    geminiKeyConfigured: Boolean(geminiKey),
    geminiKeyMasked: maskSecret(geminiKey),
    geminiDisabled: isGeminiDisabled(),
    usage: getLlmUsageSnapshot(),
  };
}

function persistEnvUpdates(updates: Record<string, string>): void {
  // Vercel Serverless has a read-only /var/task filesystem; keep updates in process.env only
  if (process.env.VERCEL === '1') {
    return;
  }
  const envPath = path.resolve(process.cwd(), '.env');
  let lines: string[] = [];
  try {
    if (fs.existsSync(envPath)) {
      lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    }
  } catch {
    lines = [];
  }

  const remaining = new Map<string, string>(Object.entries(updates));
  const nextLines = lines.map((line) => {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) return line;
    const key = match[1];
    if (remaining.has(key)) {
      const val = remaining.get(key)!;
      remaining.delete(key);
      return `${key}=${val}`;
    }
    return line;
  });

  for (const [key, val] of remaining.entries()) {
    nextLines.push(`${key}=${val}`);
  }

  fs.writeFileSync(envPath, nextLines.join('\n'), 'utf8');
}

export function updateLlmSettings(input: {
  primaryProviderPreference?: PrimaryLlmPreference;
  freeLlmApiKey?: string;
  freeLlmBaseUrl?: string;
  cloudflareTunnelUrl?: string;
  freeLlmModel?: string;
  openRouterApiKey?: string;
  openRouterModel?: string;
  geminiApiKey?: string;
  disableGeminiFallback?: boolean;
}): LlmSettingsSummary {
  const updates: Record<string, string> = {};

  if (input.primaryProviderPreference && ['auto', 'freellmapi', 'openrouter', 'gemini'].includes(input.primaryProviderPreference)) {
    process.env.PRIMARY_LLM_PROVIDER = input.primaryProviderPreference;
    updates.PRIMARY_LLM_PROVIDER = input.primaryProviderPreference;
  }

  if (typeof input.freeLlmApiKey === 'string' && input.freeLlmApiKey.trim()) {
    const clean = input.freeLlmApiKey.trim();
    process.env.FREE_LLM_API_KEY = clean;
    process.env.FREELLMAPI_KEY = clean;
    updates.FREE_LLM_API_KEY = clean;
    updates.FREELLMAPI_KEY = clean;
  }

  if (typeof input.cloudflareTunnelUrl === 'string') {
    const clean = input.cloudflareTunnelUrl.trim().replace(/\/+$/, '');
    process.env.CLOUDFLARE_TUNNEL_URL = clean;
    updates.CLOUDFLARE_TUNNEL_URL = clean;
    if (clean) {
      const v1Url = clean.endsWith('/v1') ? clean : `${clean}/v1`;
      process.env.FREE_LLM_API_BASE_URL = v1Url;
      process.env.FREELLMAPI_BASE_URL = v1Url;
      updates.FREE_LLM_API_BASE_URL = v1Url;
      updates.FREELLMAPI_BASE_URL = v1Url;
    }
  }

  if (typeof input.freeLlmBaseUrl === 'string' && input.freeLlmBaseUrl.trim()) {
    const clean = input.freeLlmBaseUrl.trim();
    process.env.FREE_LLM_API_BASE_URL = clean;
    process.env.FREELLMAPI_BASE_URL = clean;
    updates.FREE_LLM_API_BASE_URL = clean;
    updates.FREELLMAPI_BASE_URL = clean;
  }

  if (typeof input.freeLlmModel === 'string' && input.freeLlmModel.trim()) {
    const clean = input.freeLlmModel.trim();
    process.env.FREE_LLM_API_MODEL = clean;
    process.env.FREELLMAPI_MODEL = clean;
    updates.FREE_LLM_API_MODEL = clean;
    updates.FREELLMAPI_MODEL = clean;
  }

  if (typeof input.openRouterApiKey === 'string' && input.openRouterApiKey.trim()) {
    const clean = input.openRouterApiKey.trim();
    process.env.OPENROUTER_API_KEY = clean;
    updates.OPENROUTER_API_KEY = clean;
  }

  if (typeof input.openRouterModel === 'string' && input.openRouterModel.trim()) {
    const clean = input.openRouterModel.trim();
    process.env.OPENROUTER_MODEL = clean;
    updates.OPENROUTER_MODEL = clean;
  }

  if (typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim()) {
    const clean = input.geminiApiKey.trim();
    process.env.GEMINI_API_KEY = clean;
    cachedClient = null;
    updates.GEMINI_API_KEY = clean;
  }

  if (typeof input.disableGeminiFallback === 'boolean') {
    const str = input.disableGeminiFallback ? 'true' : 'false';
    process.env.DISABLE_GEMINI_FALLBACK = str;
    updates.DISABLE_GEMINI_FALLBACK = str;
  }

  if (Object.keys(updates).length > 0) {
    persistEnvUpdates(updates);
  }

  return getLlmSettingsSummary();
}


