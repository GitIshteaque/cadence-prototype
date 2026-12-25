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
  ExternalLink,
  Flag,
  Globe,
  ListPlus,
  Loader2,
  Mail,
  MapPin,
  Navigation,
  Phone,
  Play,
  RefreshCw,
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
}) => {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mapsPage, setMapsPage] = useState(1);
  const [mapLoadError, setMapLoadError] = useState(false);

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
