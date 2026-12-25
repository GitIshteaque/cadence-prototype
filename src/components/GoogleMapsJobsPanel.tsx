import React, { useEffect, useMemo, useState } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
} from '@vis.gl/react-google-maps';
import {
  Compass,
  Download,
  ExternalLink,
  Flag,
  Globe,
  ListPlus,
  Loader2,
  Mail,
  MapPin,
  Maximize2,
  Minimize2,
  Navigation,
  Pause,
  Phone,
  Play,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { sanitizeSafeHttpUrl, type DiscoveredJobLead } from '../types/cadence';

interface GoogleMapsJobsPanelProps {
  roleQuery: string;
  locationQuery: string;
  keywordsQuery: string;
  onChangeRoleQuery: (val: string) => void;
  onChangeLocationQuery: (val: string) => void;
  onChangeKeywordsQuery: (val: string) => void;
  leads: DiscoveredJobLead[];
  searching: boolean;
  isAutoApplying: boolean;
  busyLeadKey: string | null;
  queuedKeySet: Set<string>;
  onSearchMaps: (page: number) => Promise<void>;
  onAutoApplyLead: (lead: DiscoveredJobLead) => Promise<void>;
  onAddLeadToQueue: (lead: DiscoveredJobLead) => Promise<void>;
  onFlagLead: (lead: DiscoveredJobLead) => Promise<void>;
  onDismissLead: (lead: DiscoveredJobLead) => Promise<void>;
  onOpenQueue: () => void;
  onSyncLiveRowsToLeads?: (leads: DiscoveredJobLead[]) => void;
}

const DEFAULT_CENTER = { lat: 22.5726, lng: 88.3639 };

function leadKey(company: string, title: string): string {
  return `${(company || '').toLowerCase().replace(/\s+/g, ' ').trim()}::${(title || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()}`;
}

interface EmployerMarkerProps {
  lead: DiscoveredJobLead;
  selected: boolean;
  onSelect: () => void;
  onClose: () => void;
}

const EmployerMarkerWithInfo: React.FC<EmployerMarkerProps> = ({
  lead,
  selected,
  onSelect,
  onClose,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  if (typeof lead.lat !== 'number' || typeof lead.lng !== 'number') return null;

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: lead.lat, lng: lead.lng }}
        onClick={onSelect}
        title={`${lead.company} — ${lead.title}`}
      >
        <Pin
          background={selected ? '#15803D' : '#0F172A'}
          glyphColor="#FFFFFF"
          borderColor="#FFFFFF"
        />
      </AdvancedMarker>
      {selected && (
        <InfoWindow anchor={marker} onCloseClick={onClose}>
          <div className="max-w-[260px] p-1 space-y-1.5 text-xs text-[#18181B]">
            <div className="font-semibold text-sm leading-tight">{lead.company}</div>
            <div className="text-[#52525B] font-medium">{lead.title}</div>
            <div className="text-[11px] text-[#52525B]">{lead.location}</div>
            {lead.hostingInfo && (
              <div className="text-[11px] text-[#0F172A] font-medium">{lead.hostingInfo}</div>
            )}
            {lead.applyInstructions && (
              <div className="text-[11px] text-[#52525B] border-t border-[#E4E4E7] pt-1">
                {lead.applyInstructions}
              </div>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

function isMapsQuotaOrAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    msg.includes('OverQuotaMapError') ||
    msg.includes('QuotaExceededError') ||
    msg.includes('BillingNotEnabledMapError') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('429')
  );
}

const MapsQuotaMonitor: React.FC<{ onAuthOrQuotaFailure: () => void }> = ({
  onAuthOrQuotaFailure,
}) => {
  const status = useApiLoadingStatus();
  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      onAuthOrQuotaFailure();
    }
  }, [status, onAuthOrQuotaFailure]);
  return null;
};

export const GoogleMapsJobsPanel: React.FC<GoogleMapsJobsPanelProps> = ({
  roleQuery,
  locationQuery,
  keywordsQuery,
  onChangeRoleQuery,
  onChangeLocationQuery,
  onChangeKeywordsQuery,
  leads,
  searching,
  isAutoApplying,
  busyLeadKey,
  queuedKeySet,
  onSearchMaps,
  onAutoApplyLead,
  onAddLeadToQueue,
  onFlagLead,
  onDismissLead,
  onOpenQueue,
  onSyncLiveRowsToLeads,
}) => {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mapsPage, setMapsPage] = useState(1);
  const [mapLoadError, setMapLoadError] = useState(false);

  // Live Kolkata Hub Google Maps Scraper + Excel Grid state
  const [liveZone, setLiveZone] = useState<'all' | 'sector_v' | 'park_street' | 'dalhousie' | 'kasba'>('all');
  const [liveScraping, setLiveScraping] = useState(false);
  const [livePaused, setLivePaused] = useState(false);
  const [canUndoClear, setCanUndoClear] = useState(false);
  const [expandPreview, setExpandPreview] = useState(false);
  const [liveLogs, setLiveLogs] = useState<Array<{ time: string; text: string; tone: 'info' | 'ok' | 'warn' }>>([]);
  const [zoneHeaderFilter, setZoneHeaderFilter] = useState<string>('all');
  const [companyHeaderFilter, setCompanyHeaderFilter] = useState<string>('');
  const [verifiedHeaderFilter, setVerifiedHeaderFilter] = useState<'all' | 'email' | 'phone' | 'both'>('all');
  const [liveProgress, setLiveProgress] = useState<{
    phase: string;
    currentOffice: string;
    completedCount: number;
    totalCount: number;
    etaSeconds: number;
    screenshotDataUrl?: string;
  } | null>(null);
  const [liveRows, setLiveRows] = useState<
    Array<{
      id: string;
      zoneId: string;
      zoneLabel: string;
      company: string;
      address: string;
      website: string;
      phone: string;
      hrEmail: string;
      rating?: number;
      reviewCount?: number;
      genuinityScore?: number;
      verificationBadge?: string;
      mapsUrl: string;
      extractedAt: string;
    }>
  >([]);
  const syncRowsToParent = React.useCallback(
    (
      rows: Array<{
        id: string;
        zoneId: string;
        zoneLabel: string;
        company: string;
        address: string;
        website: string;
        phone: string;
        hrEmail: string;
        mapsUrl: string;
        extractedAt: string;
      }>
    ) => {
      if (rows.length === 0) return;
      onSyncLiveRowsToLeads?.(
        rows.map((r) => ({
          title: `${roleQuery.trim() || 'Office Outreach'} — ${r.zoneLabel}`,
          company: r.company,
          location: r.address,
          workMode: 'Onsite' as const,
          compensation: 'Direct Office Outreach',
          summary: `Verified via Google Maps (${r.zoneLabel}). Address: ${r.address}${r.website ? ` | Website: ${r.website}` : ''}`,
          sourceUrl: r.website || r.mapsUrl,
          mapUrl: r.mapsUrl,
          requirements: ['Kolkata Verified Office', r.zoneLabel],
          contactEmail: r.hrEmail,
          contactPhone: r.phone,
          contactName: r.hrEmail ? 'HR / Office Desk' : '',
          sourcePortal: 'Google Maps',
          postedAt: 'Live Maps',
        }))
      );
    },
    [onSyncLiveRowsToLeads, roleQuery]
  );

  const pollStatus = React.useCallback(async () => {
    try {
      const res = await fetch('/api/maps/live-scrape/status');
      const json = await res.json().catch(() => null);
      if (!json?.ok || !json.data) return;
      const st = json.data;
      setLiveScraping(Boolean(st.running));
      setLivePaused(Boolean(st.paused));
      if (Array.isArray(st.logs)) {
        setLiveLogs(st.logs);
      }
      if (st.phase && st.phase !== 'Idle') {
        setLiveProgress({
          phase: st.phase,
          currentOffice: st.currentOffice || '',
          completedCount: Number(st.completedCount) || 0,
          totalCount: Number(st.totalCount) || 0,
          etaSeconds: Number(st.etaSeconds) || 0,
          screenshotDataUrl: st.screenshotDataUrl || '',
        });
      }
      if (Array.isArray(st.rows)) {
        setLiveRows(st.rows);
        syncRowsToParent(st.rows);
      }
    } catch {
      // ignore transient poll error
    }
  }, [syncRowsToParent]);

  useEffect(() => {
    void pollStatus();
  }, [pollStatus]);

  useEffect(() => {
    if (!liveScraping) return;
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [liveScraping, pollStatus]);

  async function handleStartLiveMapsScrape() {
    if (liveScraping) return;
    setLiveScraping(true);
    try {
      const res = await fetch('/api/maps/live-scrape/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: roleQuery.trim() || 'IT BPO Corporate Office',
          zone: liveZone,
        }),
      });
      const json = await res.json().catch(() => null);
      if (json?.ok && json.data) {
        const st = json.data;
        setLiveProgress({
          phase: st.phase,
          currentOffice: st.currentOffice,
          completedCount: st.completedCount,
          totalCount: st.totalCount,
          etaSeconds: st.etaSeconds,
          screenshotDataUrl: st.screenshotDataUrl,
        });
      }
    } catch {
      setLiveScraping(false);
    }
  }

  async function handleStopLiveMapsScrape() {
    await fetch('/api/maps/live-scrape/stop', { method: 'POST' }).catch(() => undefined);
    setLiveScraping(false);
    setLivePaused(false);
    void pollStatus();
  }

  async function handleTogglePauseMapsScrape() {
    const endpoint = livePaused ? '/api/maps/live-scrape/resume' : '/api/maps/live-scrape/pause';
    await fetch(endpoint, { method: 'POST' }).catch(() => undefined);
    setLivePaused((p) => !p);
    void pollStatus();
  }

  async function handleClearLiveRows() {
    const res = await fetch('/api/maps/offices', { method: 'DELETE' }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setCanUndoClear(Boolean(json?.data?.canUndo || liveRows.length > 0));
    setLiveRows([]);
    setLiveProgress(null);
    onSyncLiveRowsToLeads?.([]);
  }

  async function handleUndoClearRows() {
    const res = await fetch('/api/maps/offices/undo', { method: 'POST' }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (json?.ok && Array.isArray(json.data)) {
      setLiveRows(json.data);
      syncRowsToParent(json.data);
      setCanUndoClear(false);
    }
  }

  const filteredLiveRows = useMemo(() => {
    const compNeedle = companyHeaderFilter.trim().toLowerCase();
    return liveRows.filter((r) => {
      if (zoneHeaderFilter !== 'all' && r.zoneLabel !== zoneHeaderFilter) return false;
      if (compNeedle && !r.company.toLowerCase().includes(compNeedle)) return false;
      if (verifiedHeaderFilter === 'email' && !r.hrEmail) return false;
      if (verifiedHeaderFilter === 'phone' && !r.phone) return false;
      if (verifiedHeaderFilter === 'both' && (!r.hrEmail || !r.phone)) return false;
      return true;
    });
  }, [liveRows, zoneHeaderFilter, companyHeaderFilter, verifiedHeaderFilter]);

  const distinctLiveZones = useMemo(
    () => Array.from(new Set(liveRows.map((r) => r.zoneLabel).filter(Boolean))),
    [liveRows]
  );

  async function handleDeleteLiveRow(rowId: string) {
    setLiveRows((prev) => {
      const next = prev.filter((r) => r.id !== rowId);
      syncRowsToParent(next);
      return next;
    });
    await fetch(`/api/maps/offices/${encodeURIComponent(rowId)}`, { method: 'DELETE' }).catch(() => undefined);
  }

  const mapsApiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();

  useEffect(() => {
    const handleQuotaEvent = () => setMapLoadError(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaEvent);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaEvent);
  }, []);

  const leadsWithCoords = useMemo(
    () =>
      leads.filter(
        (l) =>
          typeof l.lat === 'number' &&
          Number.isFinite(l.lat) &&
          typeof l.lng === 'number' &&
          Number.isFinite(l.lng)
      ),
    [leads]
  );

  const mapCenter = useMemo(() => {
    if (leadsWithCoords.length === 0) return DEFAULT_CENTER;
    const sumLat = leadsWithCoords.reduce((acc, l) => acc + (l.lat || 0), 0);
    const sumLng = leadsWithCoords.reduce((acc, l) => acc + (l.lng || 0), 0);
    return {
      lat: sumLat / leadsWithCoords.length,
      lng: sumLng / leadsWithCoords.length,
    };
  }, [leadsWithCoords]);

  const handleSearch = (page: number) => {
    setMapsPage(page);
    void onSearchMaps(page);
  };

  return (
    <div className="space-y-5">
      {/* Search Bar tailored for Google Maps Local Employers */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSearch(1);
        }}
        className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#18181B]">
              Google Maps Local Employers &amp; Office Directory
            </h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              Finds verified local offices near your target city, checks where each role is hosted, extracts HR emails &amp; phones, and shows step-by-step how to apply.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Target Role</label>
            <input
              type="text"
              value={roleQuery}
              onChange={(e) => onChangeRoleQuery(e.target.value)}
              placeholder="e.g. Marketing Executive, Customer Support"
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">City / Business Hub</label>
            <input
              type="text"
              value={locationQuery}
              onChange={(e) => onChangeLocationQuery(e.target.value)}
              placeholder="Kolkata, Salt Lake Sector V, West Bengal"
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Industry / Skills</label>
            <input
              type="text"
              value={keywordsQuery}
              onChange={(e) => onChangeKeywordsQuery(e.target.value)}
              placeholder="Communication, CRM, Sales"
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[#71717A]">
            Google Maps employers route via direct HR Email &amp; CV (or official website careers), never stalling Chromium.
          </span>
          <div className="flex items-center gap-2">
            {leads.length > 0 && (
              <button
                type="button"
                disabled={searching}
                onClick={() => handleSearch(mapsPage + 1)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${searching ? 'animate-spin' : ''}`} />
                More Districts
              </button>
            )}
            <button
              type="submit"
              disabled={searching}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
            >
              {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
              {searching ? 'Scanning Maps Offices...' : 'Search Google Maps Employers'}
            </button>
          </div>
        </div>
      </form>

      {/* Live Kolkata Hub Google Maps Scraper + Real-Time Excel Grid */}
      <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#18181B]">
              Live Kolkata Hub Scraper (Google Maps → Excel Grid)
            </h3>
            <p className="text-xs text-[#52525B] mt-0.5">
              Scans Kolkata&apos;s top office zones step-by-step in Chromium, extracts Address, Website, Phone &amp; HR Email, and streams rows live below.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={liveZone}
              disabled={liveScraping}
              onChange={(e) => setLiveZone(e.target.value as typeof liveZone)}
              className="px-2.5 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md"
            >
              <option value="all">All 4 Kolkata Hubs (Consolidated)</option>
              <option value="sector_v">Zone 1: Salt Lake Sector V &amp; New Town</option>
              <option value="park_street">Zone 2: Park Street &amp; Camac Street</option>
              <option value="dalhousie">Zone 3: Dalhousie / BBD Bagh</option>
              <option value="kasba">Zone 4: Kasba &amp; Ballygunge</option>
            </select>

            {liveScraping ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleTogglePauseMapsScrape()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-[#FEF3C7] border border-[#F59E0B]/40 hover:bg-[#FDE68A] rounded-md"
                >
                  {livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {livePaused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleStopLiveMapsScrape()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop Scrape
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartLiveMapsScrape()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
              >
                <Play className="w-3.5 h-3.5" />
                Start Live Hub Scrape
              </button>
            )}

            {canUndoClear && (
              <button
                type="button"
                onClick={() => void handleUndoClearRows()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0F172A] bg-[#F1F5F9] border border-[#E4E4E7] rounded-md hover:bg-[#E2E8F0]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Undo All
              </button>
            )}

            {liveRows.length > 0 && (
              <>
                <a
                  href="/api/maps/offices/export"
                  download
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download CSV ({liveRows.length})
                </a>
                <button
                  type="button"
                  onClick={() => void handleClearLiveRows()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#71717A] border border-[#E4E4E7] rounded-md hover:text-[#B91C1C]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All
                </button>
              </>
            )}
          </div>
        </div>

        {(liveProgress || liveLogs.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-3">
            {liveProgress ? (
              <div className="bg-[#F8F9FA] border border-[#E4E4E7] rounded-md p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-[#18181B]">{liveProgress.phase}</span>
                  <span className="font-mono text-[#52525B]">
                    {liveProgress.completedCount}/{liveProgress.totalCount} offices · ETA ~{liveProgress.etaSeconds}s
                  </span>
                </div>
                <div className="text-[#52525B] truncate">Inspecting: {liveProgress.currentOffice}</div>
                {liveProgress.screenshotDataUrl && (
                  <div className="border border-[#E4E4E7] rounded overflow-hidden bg-black relative">
                    <button
                      type="button"
                      onClick={() => setExpandPreview((v) => !v)}
                      className="absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-black/75 text-white border border-white/20 rounded hover:bg-black"
                    >
                      {expandPreview ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                      {expandPreview ? 'Compact View' : 'Maximize Screen'}
                    </button>
                    <img
                      src={liveProgress.screenshotDataUrl}
                      alt="Live Chromium Google Maps View"
                      className={`w-full object-contain transition-all ${expandPreview ? 'h-[620px]' : 'h-[400px]'}`}
                    />
                  </div>
                )}
              </div>
            ) : <div />}

            <aside className="bg-[#F8F9FA] border border-[#E4E4E7] rounded-md p-3 space-y-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-[#18181B] border-b border-[#E4E4E7] pb-1.5">
                <ScrollText className="w-3.5 h-3.5" />
                Live Research Logs
              </div>
              {liveLogs.length === 0 ? (
                <p className="text-[#71717A]">Block-by-block scan logs will stream here.</p>
              ) : (
                <ul className="space-y-1.5 max-h-[380px] overflow-y-auto pr-1">
                  {liveLogs.map((lg, i) => (
                    <li key={`${lg.time}-${i}`} className="border-l-2 border-[#E4E4E7] pl-2 py-0.5">
                      <div className="text-[10px] font-mono text-[#71717A]">{lg.time}</div>
                      <div className={lg.tone === 'ok' ? 'text-[#15803D] font-medium' : lg.tone === 'warn' ? 'text-[#B45309]' : 'text-[#18181B]'}>
                        {lg.text}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </aside>
          </div>
        )}

        {liveRows.length > 0 && (
          <div className="border border-[#E4E4E7] rounded-md overflow-x-auto max-h-[420px] overflow-y-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-[#F8F9FA] z-10">
                <tr className="border-b border-[#E4E4E7] text-left text-[#52525B]">
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7] w-9">#</th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">
                    <select
                      value={zoneHeaderFilter}
                      onChange={(e) => setZoneHeaderFilter(e.target.value)}
                      className="w-full bg-transparent font-semibold text-xs focus:outline-none"
                    >
                      <option value="all">Zone (All)</option>
                      {distinctLiveZones.map((z) => (
                        <option key={z} value={z}>{z}</option>
                      ))}
                    </select>
                  </th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">
                    <input
                      type="text"
                      value={companyHeaderFilter}
                      onChange={(e) => setCompanyHeaderFilter(e.target.value)}
                      placeholder="Filter Company..."
                      className="w-full bg-white/80 px-1.5 py-0.5 rounded border border-[#E4E4E7] font-normal text-[11px]"
                    />
                  </th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">
                    <select
                      value={verifiedHeaderFilter}
                      onChange={(e) => setVerifiedHeaderFilter(e.target.value as typeof verifiedHeaderFilter)}
                      className="w-full bg-transparent font-semibold text-xs focus:outline-none"
                    >
                      <option value="all">Verified (All)</option>
                      <option value="email">Has HR Email</option>
                      <option value="phone">Has Phone</option>
                      <option value="both">Email + Phone</option>
                    </select>
                  </th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">Address</th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">Website</th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">Phone</th>
                  <th className="px-2.5 py-2 font-semibold border-r border-[#E4E4E7]">HR Email</th>
                  <th className="px-2.5 py-2 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredLiveRows.map((row, idx) => (
                  <tr key={row.id} className="border-b border-[#E4E4E7] hover:bg-[#F8F9FA]/70">
                    <td className="px-2.5 py-1.5 font-mono text-[#71717A] border-r border-[#E4E4E7]">{idx + 1}</td>
                    <td className="px-2.5 py-1.5 text-[#52525B] border-r border-[#E4E4E7] whitespace-nowrap">{row.zoneLabel}</td>
                    <td className="px-2.5 py-1.5 font-medium text-[#18181B] border-r border-[#E4E4E7] max-w-[160px] truncate" title={row.company}>{row.company}</td>
                    <td className="px-2.5 py-1.5 border-r border-[#E4E4E7] whitespace-nowrap">
                      <span className="text-[#15803D] font-medium">
                        {row.verificationBadge || (row.genuinityScore ? `${row.genuinityScore}/100` : 'Verified')}
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 text-[#52525B] border-r border-[#E4E4E7] max-w-[200px] truncate" title={row.address}>{row.address}</td>
                    <td className="px-2.5 py-1.5 border-r border-[#E4E4E7] max-w-[150px] truncate">
                      {row.website ? (
                        <a href={sanitizeSafeHttpUrl(row.website)} target="_blank" rel="noopener noreferrer" className="text-[#0F172A] underline">
                          {row.website.replace(/^https?:\/\/(www\.)?/, '')}
                        </a>
                      ) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono border-r border-[#E4E4E7] whitespace-nowrap">
                      {row.phone ? (
                        <a href={`tel:${row.phone.replace(/[^\d+]/g, '')}`} className="text-[#15803D] hover:underline">
                          {row.phone}
                        </a>
                      ) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 font-mono border-r border-[#E4E4E7] max-w-[170px] truncate">
                      {row.hrEmail ? (
                        <a href={`mailto:${row.hrEmail}`} className="text-[#15803D] hover:underline">
                          {row.hrEmail}
                        </a>
                      ) : '—'}
                    </td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <a href={sanitizeSafeHttpUrl(row.mapsUrl)} target="_blank" rel="noopener noreferrer" className="text-[#0F172A] underline">
                          Open
                        </a>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLiveRow(row.id)}
                          title="Delete row"
                          className="text-[#71717A] hover:text-[#B91C1C]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Interactive Google Map Canvas (when VITE_GOOGLE_MAPS_API_KEY is configured) or Verified Location Pin Grid */}
      {leads.length > 0 && (
        <div className="bg-white border border-[#E4E4E7] rounded-lg overflow-hidden">
          {mapsApiKey && leadsWithCoords.length > 0 && !mapLoadError ? (
            <div className="h-[380px] w-full">
              <APIProvider
                apiKey={mapsApiKey}
                onError={(err) => {
                  if (isMapsQuotaOrAuthError(err)) {
                    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
                    setMapLoadError(true);
                  }
                }}
              >
                <MapsQuotaMonitor onAuthOrQuotaFailure={() => setMapLoadError(true)} />
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  defaultCenter={mapCenter}
                  defaultZoom={11}
                  gestureHandling="greedy"
                  internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                  className="w-full h-full"
                >
                  {leadsWithCoords.map((lead) => {
                    const key = leadKey(lead.company, lead.title);
                    return (
                      <EmployerMarkerWithInfo
                        key={key}
                        lead={lead}
                        selected={selectedKey === key}
                        onSelect={() => setSelectedKey(key)}
                        onClose={() => setSelectedKey(null)}
                      />
                    );
                  })}
                </GoogleMap>
              </APIProvider>
            </div>
          ) : (
            <div className="px-4 py-3 border-b border-[#E4E4E7] bg-[#F8F9FA] flex flex-wrap items-center justify-between gap-2 text-xs text-[#52525B]">
              <div className="flex items-center gap-2">
                <Compass className="w-4 h-4 text-[#0F172A] shrink-0" />
                <span>
                  {leadsWithCoords.length > 0
                    ? `${leadsWithCoords.length} verified map coordinate pins loaded below. Click "Open on Google Maps" on any company for live street directions.`
                    : `${leads.length} verified local employers loaded with direct Google Maps links, hosting domains, and HR outreach steps.`}
                </span>
              </div>
              <span className="font-mono text-[11px] text-[#71717A]">
                {leads.length} local office{leads.length === 1 ? '' : 's'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Detailed Employer Cards with Location, Hosting Source & How-to-Apply Instructions */}
      {leads.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-2">
          <div className="text-sm font-semibold text-[#18181B]">
            Explore Hiring Offices on Google Maps
          </div>
          <p className="text-xs text-[#52525B] max-w-md mx-auto">
            Click Search Google Maps Employers above to pinpoint companies around your target city, inspect where roles are hosted, and send direct HR emails or open live map directions.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {leads.map((lead) => {
            const key = leadKey(lead.company, lead.title);
            const isSelected = selectedKey === key;
            const isBusy = busyLeadKey === key;
            const inQueue = queuedKeySet.has(key);
            const safeWebsiteUrl = sanitizeSafeHttpUrl(lead.sourceUrl || '');
            const safeMapsUrl =
              sanitizeSafeHttpUrl(lead.mapUrl || '') ||
              `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                `${lead.company}, ${lead.location}`
              )}`;

            return (
              <div
                key={key}
                onClick={() => setSelectedKey(key)}
                className={`bg-white border rounded-lg p-4 sm:p-5 space-y-3 transition-colors cursor-pointer ${
                  isSelected ? 'border-[#0F172A]' : 'border-[#E4E4E7] hover:border-[#A1A1AA]'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#18181B]">{lead.company}</h3>
                      <span className="text-xs text-[#71717A]">·</span>
                      <span className="text-xs font-medium text-[#52525B]">{lead.title}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#52525B]">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-[#0F172A] shrink-0" />
                        <span>{lead.location}</span>
                      </span>
                      {typeof lead.lat === 'number' && typeof lead.lng === 'number' && (
                        <span className="font-mono text-[11px] tabular-nums text-[#71717A]">
                          ({lead.lat.toFixed(4)}, {lead.lng.toFixed(4)})
                        </span>
                      )}
                    </div>

                    {lead.hostingInfo && (
                      <div className="flex items-center gap-1.5 text-xs text-[#0F172A] font-medium">
                        <Globe className="w-3.5 h-3.5 shrink-0 text-[#52525B]" />
                        <span>Hosted / Listed on: {lead.hostingInfo}</span>
                      </div>
                    )}

                    {(lead.contactEmail || lead.contactPhone) && (
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#15803D]">
                        {lead.contactEmail && (
                          <span className="inline-flex items-center gap-1 font-medium">
                            <Mail className="w-3.5 h-3.5" />
                            {lead.contactEmail}
                          </span>
                        )}
                        {lead.contactPhone && (
                          <span className="inline-flex items-center gap-1">
                            <Phone className="w-3.5 h-3.5" />
                            {lead.contactPhone}
                          </span>
                        )}
                      </div>
                    )}

                    {lead.applyInstructions && (
                      <div className="mt-1 p-2.5 rounded-md bg-[#F8F9FA] border border-[#E4E4E7] text-xs text-[#52525B]">
                        <span className="font-semibold text-[#18181B]">How to apply: </span>
                        {lead.applyInstructions}
                      </div>
                    )}
                  </div>

                  <div
                    className="flex flex-wrap items-center gap-2 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={isBusy || isAutoApplying}
                      onClick={() => void onAutoApplyLead(lead)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                      {lead.contactEmail ? 'Send Tailored Email' : 'Auto-Email / Flag'}
                    </button>

                    {inQueue ? (
                      <button
                        type="button"
                        onClick={onOpenQueue}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#15803D] border border-[#15803D]/30 rounded-md"
                      >
                        In Queue
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void onAddLeadToQueue(lead)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                      >
                        <ListPlus className="w-3.5 h-3.5" />
                        Queue
                      </button>
                    )}

                    <a
                      href={safeMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      Open Map
                    </a>

                    {safeWebsiteUrl && safeWebsiteUrl !== safeMapsUrl && (
                      <a
                        href={safeWebsiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open company website"
                        className="p-1.5 text-[#71717A] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => void onFlagLead(lead)}
                      title="Flag for manual check"
                      className="p-1.5 text-[#B45309] hover:bg-[#FEF3C7]/40 border border-[#E4E4E7] rounded-md"
                    >
                      <Flag className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => void onDismissLead(lead)}
                      title="Dismiss listing"
                      className="p-1.5 text-[#71717A] hover:text-[#B91C1C] border border-[#E4E4E7] rounded-md"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
