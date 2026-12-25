import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardList,
  ExternalLink,
  Flag,
  Link2,
  ListChecks,
  ListPlus,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Play,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { pipelineApi, type PortalLoginKey, type PortalSessionStatus } from '../lib/pipelineApi';
import type { NewJobInput } from '../lib/store';
import { GoogleMapsJobsPanel } from './GoogleMapsJobsPanel';
import {
  sanitizeSafeHttpUrl,
  type CandidateProfile,
  type DiscoveredJobLead,
  type JobApplication,
  type SavedDiscoveryState,
  type WorkspaceSettings,
} from '../types/cadence';

interface DiscoverViewProps {
  profile: CandidateProfile;
  jobs: JobApplication[];
  settings: WorkspaceSettings;
  queuedJobIds: string[];
  isAutoApplying: boolean;
  onUpdateSavedDiscovery: (next: SavedDiscoveryState) => Promise<void>;
  onCreateJob: (input: NewJobInput, openImmediately?: boolean) => Promise<string>;
  onAddToQueue: (jobIds: string[]) => Promise<void>;
  onAutoApplyLead: (input: NewJobInput) => Promise<void>;
  onMarkAppliedAndEmail?: (input: NewJobInput) => Promise<void>;
  onFlagLead?: (lead: DiscoveredJobLead, reason: string) => Promise<void>;
  onOpenQueue: () => void;
  onOpenSettings: () => void;
}

type IntakeTab = 'search' | 'maps' | 'url' | 'paste';
type SortMode = 'match_desc' | 'portal_group' | 'email_first' | 'phone_first';

const MANAGED_PORTAL_KEYS: PortalLoginKey[] = ['linkedin', 'naukri', 'apna', 'shine', 'internshala'];

const PORTAL_LABELS: Record<PortalLoginKey, string> = {
  google: 'Google',
  linkedin: 'LinkedIn',
  naukri: 'Naukri',
  apna: 'Apna',
  shine: 'Shine',
  internshala: 'Internshala',
};

function getLeadKey(company: string, title: string): string {
  return `${(company || '').toLowerCase().replace(/\s+/g, ' ').trim()}::${(title || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()}`;
}

function getLeadPortalLabel(lead: DiscoveredJobLead): string {
  const sp = (lead.sourcePortal || '').trim();
  const u = (lead.sourceUrl || '').toLowerCase();
  const hay = `${sp} ${u}`.toLowerCase();
  if (hay.includes('linkedin')) return 'LinkedIn';
  if (hay.includes('naukri')) return 'Naukri';
  if (hay.includes('foundit') || hay.includes('monsterindia') || hay.includes('monster.com')) return 'Foundit';
  if (hay.includes('apna.co') || /\bapna\b/.test(hay)) return 'Apna';
  if (hay.includes('internshala')) return 'Internshala';
  if (hay.includes('shine.com') || /\bshine\b/.test(hay)) return 'Shine';
  if (hay.includes('indeed')) return 'Indeed';
  if (
    hay.includes('google.com/maps') ||
    hay.includes('local office') ||
    hay.includes('kolkata directory') ||
    hay.includes('photon')
  ) {
    return 'Local Office';
  }
  if (
    hay.includes('remotive') ||
    hay.includes('remoteok') ||
    hay.includes('jobicy') ||
    hay.includes('himalayas') ||
    hay.includes('arbeitnow') ||
    hay.includes('themuse') ||
    hay.includes('weworkremotely')
  ) {
    return 'Remote Boards';
  }
  return sp || 'Direct';
}

const PORTAL_DISPLAY_ORDER = [
  'LinkedIn',
  'Apna',
  'Naukri',
  'Internshala',
  'Shine',
  'Foundit',
  'Indeed',
  'Local Office',
  'Remote Boards',
  'Direct',
];

function getLeadManagedPortalKey(lead: DiscoveredJobLead): PortalLoginKey | null {
  const hay = `${lead.sourcePortal || ''} ${lead.sourceUrl || ''}`.toLowerCase();
  if (hay.includes('linkedin')) return 'linkedin';
  if (hay.includes('naukri')) return 'naukri';
  if (hay.includes('apna.co') || /\bapna\b/.test(hay)) return 'apna';
  if (hay.includes('shine.com') || /\bshine\b/.test(hay)) return 'shine';
  if (hay.includes('internshala')) return 'internshala';
  return null;
}

export function DiscoverView({
  profile,
  jobs,
  settings,
  queuedJobIds,
  isAutoApplying,
  onUpdateSavedDiscovery,
  onCreateJob,
  onAddToQueue,
  onAutoApplyLead,
  onMarkAppliedAndEmail,
  onFlagLead,
  onOpenQueue,
  onOpenSettings,
}: DiscoverViewProps) {
  const [tab, setTab] = useState<IntakeTab>('search');
  const persisted = settings.savedDiscovery;

  const cvDefaultRole = useMemo(
    () =>
      (
        profile.hardGates.targetRoles[0] ||
        profile.headline ||
        profile.experiences[0]?.role ||
        ''
      ).trim(),
    [profile.hardGates.targetRoles, profile.headline, profile.experiences]
  );
  const cvDefaultSkills = useMemo(
    () => profile.skills.filter(Boolean).slice(0, 8).join(', '),
    [profile.skills]
  );
  const cvDefaultLocation = useMemo(
    () =>
      (
        profile.hardGates.preferredLocations[0] ||
        profile.location ||
        'Kolkata, West Bengal, India'
      ).trim(),
    [profile.hardGates.preferredLocations, profile.location]
  );

  const [roleQuery, setRoleQuery] = useState(cvDefaultRole || persisted?.roleQuery || '');
  const [locationQuery, setLocationQuery] = useState(
    persisted?.location || cvDefaultLocation || 'Kolkata, West Bengal, India'
  );
  const [workModeQuery, setWorkModeQuery] = useState<string>(persisted?.workMode || 'Any');
  const [keywordsQuery, setKeywordsQuery] = useState(cvDefaultSkills || persisted?.keywords || '');
  const [sortMode, setSortMode] = useState<SortMode>('match_desc');
  const [selectedPortalFilter, setSelectedPortalFilter] = useState<string>('all');

  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [skippedHistoryCount, setSkippedHistoryCount] = useState<number>(0);
  const [busyLeadKey, setBusyLeadKey] = useState<string | null>(null);
  const [openedPortals, setOpenedPortals] = useState<Record<string, boolean>>({});
  const [copiedPhoneKey, setCopiedPhoneKey] = useState<string | null>(null);
  const [queuingAll, setQueuingAll] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const [portals, setPortals] = useState<PortalSessionStatus[]>([]);
  const [portalsLoaded, setPortalsLoaded] = useState(false);
  const [refreshingPortals, setRefreshingPortals] = useState(false);
  const [localMapsLeads, setLocalMapsLeads] = useState<DiscoveredJobLead[]>(() => persisted?.mapsLeads || []);
  const [searchedAltRoles, setSearchedAltRoles] = useState<string[]>([]);

  // URL & Paste intake state
  const [urlInput, setUrlInput] = useState('');
  const [pasteInput, setPasteInput] = useState('');
  const [pasteSourceUrl, setPasteSourceUrl] = useState('');
  const [ingesting, setIngesting] = useState(false);

  const lastCvSigRef = useRef('');
  useEffect(() => {
    const sig = `${cvDefaultRole}||${cvDefaultSkills}||${cvDefaultLocation}`;
    if (!sig.replace(/\|/g, '')) return;
    if (lastCvSigRef.current !== sig) {
      const first = lastCvSigRef.current === '';
      lastCvSigRef.current = sig;
      if (cvDefaultRole && (!first || !roleQuery.trim())) setRoleQuery(cvDefaultRole);
      if (cvDefaultSkills && (!first || !keywordsQuery.trim())) setKeywordsQuery(cvDefaultSkills);
      if (cvDefaultLocation && (!first || !locationQuery.trim())) setLocationQuery(cvDefaultLocation);
    }
  }, [cvDefaultRole, cvDefaultSkills, cvDefaultLocation]);

  useEffect(() => {
    let cancelled = false;
    const refreshPortals = () => {
      void pipelineApi
        .getAgentPortals()
        .then((list) => {
          if (!cancelled) {
            setPortals(list);
            setPortalsLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled) setPortalsLoaded(true);
        });
    };

    refreshPortals();

    const handleReturn = () => {
      if (document.visibilityState === 'visible') refreshPortals();
    };
    const handleChromeSync = (evt: Event) => {
      const detail = (evt as CustomEvent<{ portals?: PortalSessionStatus[] }>).detail;
      if (detail && Array.isArray(detail.portals) && !cancelled) {
        setPortals(detail.portals);
        setPortalsLoaded(true);
      } else {
        refreshPortals();
      }
    };

    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);
    window.addEventListener('ai-chrome-sync-complete', handleChromeSync);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
      window.removeEventListener('ai-chrome-sync-complete', handleChromeSync);
    };
  }, []);

  const connectedPortalSet = useMemo(() => {
    const set = new Set<PortalLoginKey>();
    for (const p of portals) {
      if (p.connected && MANAGED_PORTAL_KEYS.includes(p.key)) {
        set.add(p.key);
      }
    }
    return set;
  }, [portals]);

  const connectedPortalList = useMemo(
    () => MANAGED_PORTAL_KEYS.filter((k) => connectedPortalSet.has(k)),
    [connectedPortalSet]
  );

  // Existing jobs map by company::title so already-saved or applied jobs show clear status
  const savedJobByKey = useMemo(() => {
    const map = new Map<string, JobApplication>();
    for (const j of jobs) {
      map.set(getLeadKey(j.company, j.title), j);
    }
    return map;
  }, [jobs]);

  const queuedIdSet = useMemo(() => new Set(queuedJobIds), [queuedJobIds]);

  const queuedKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const j of jobs) {
      if (queuedIdSet.has(j.id)) {
        set.add(getLeadKey(j.company, j.title));
      }
    }
    return set;
  }, [jobs, queuedIdSet]);

  async function handleManualRefreshPortals() {
    setRefreshingPortals(true);
    try {
      const list = await pipelineApi.getAgentPortals();
      setPortals(list);
      setPortalsLoaded(true);
    } catch {
      setSearchError('Could not refresh portal sessions. Check that the server is running.');
    } finally {
      setRefreshingPortals(false);
    }
  }

  const mapsVisibleLeads = useMemo(() => {
    const dismissed = new Set((persisted?.dismissedKeys || []).map((k) => k.toLowerCase()));
    const source = localMapsLeads.length > 0 ? localMapsLeads : (persisted?.mapsLeads || []);
    return source.filter((lead) => !dismissed.has(getLeadKey(lead.company, lead.title)));
  }, [localMapsLeads, persisted?.mapsLeads, persisted?.dismissedKeys]);

  const baseVisibleLeads = useMemo(() => {
    const dismissed = new Set((persisted?.dismissedKeys || []).map((k) => k.toLowerCase()));
    const raw = persisted?.leads || [];

    return raw.filter((lead) => {
      const k = getLeadKey(lead.company, lead.title);
      if (dismissed.has(k)) return false;
      // Hide already-applied roles from Find Jobs
      const existing = savedJobByKey.get(k);
      if (existing && ['applied', 'screening', 'interview', 'offer', 'signed', 'rejected'].includes(existing.stage)) {
        return false;
      }
      // Strictly respect connected portals once loaded
      if (portalsLoaded) {
        const managed = getLeadManagedPortalKey(lead);
        if (managed && !connectedPortalSet.has(managed)) return false;
      }
      return true;
    });
  }, [persisted?.leads, persisted?.dismissedKeys, savedJobByKey, portalsLoaded, connectedPortalSet]);

  const portalSegregationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const lead of baseVisibleLeads) {
      const label = getLeadPortalLabel(lead);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([portal, count]) => ({ portal, count }))
      .sort((a, b) => {
        const ia = PORTAL_DISPLAY_ORDER.indexOf(a.portal);
        const ib = PORTAL_DISPLAY_ORDER.indexOf(b.portal);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return b.count - a.count;
      });
  }, [baseVisibleLeads]);

  // Reset portal filter to 'all' if the selected portal no longer has leads
  useEffect(() => {
    if (
      selectedPortalFilter !== 'all' &&
      !portalSegregationCounts.some((entry) => entry.portal === selectedPortalFilter)
    ) {
      setSelectedPortalFilter('all');
    }
  }, [selectedPortalFilter, portalSegregationCounts]);

  const visibleLeads = useMemo(() => {
    const filtered =
      selectedPortalFilter === 'all'
        ? baseVisibleLeads
        : baseVisibleLeads.filter((lead) => getLeadPortalLabel(lead) === selectedPortalFilter);

    const sorted = [...filtered];
    if (sortMode === 'portal_group') {
      sorted.sort((a, b) => {
        const pa = getLeadPortalLabel(a);
        const pb = getLeadPortalLabel(b);
        const ia = PORTAL_DISPLAY_ORDER.indexOf(pa);
        const ib = PORTAL_DISPLAY_ORDER.indexOf(pb);
        if (ia !== ib) {
          if (ia === -1) return 1;
          if (ib === -1) return -1;
          return ia - ib;
        }
        const cmp = pa.localeCompare(pb);
        if (cmp !== 0) return cmp;
        return (b.matchRating ?? 0) - (a.matchRating ?? 0);
      });
    } else if (sortMode === 'email_first') {
      sorted.sort((a, b) => Number(Boolean(b.contactEmail)) - Number(Boolean(a.contactEmail)));
    } else if (sortMode === 'phone_first') {
      sorted.sort((a, b) => Number(Boolean(b.contactPhone)) - Number(Boolean(a.contactPhone)));
    } else {
      sorted.sort((a, b) => (b.matchRating ?? 0) - (a.matchRating ?? 0));
    }
    return sorted;
  }, [baseVisibleLeads, selectedPortalFilter, sortMode]);

  function buildExcludeKeys(includeCurrentLeads: boolean): string[] {
    const keys = new Set<string>();
    for (const j of jobs) {
      keys.add(getLeadKey(j.company, j.title));
      if (j.sourceUrl) keys.add(j.sourceUrl.trim().toLowerCase());
    }
    for (const d of persisted?.dismissedKeys || []) {
      keys.add(d.toLowerCase());
    }
    if (includeCurrentLeads) {
      for (const l of persisted?.leads || []) {
        keys.add(getLeadKey(l.company, l.title));
        if (l.sourceUrl) keys.add(l.sourceUrl.trim().toLowerCase());
      }
    }
    return Array.from(keys).slice(0, 500);
  }

  async function runDiscovery(nextPage: number, excludeCurrent: boolean) {
    const query = roleQuery.trim() || cvDefaultRole;
    if (!query) {
      setSearchError('Enter a target role title (e.g., Customer Support, Frontend Developer) to find jobs.');
      return;
    }

    setSearching(true);
    setSearchError(null);
    setNotice(null);

    try {
      // Always pull the latest live connected portals before searching so freshly synced Chrome sessions apply immediately
      let liveAllowed = connectedPortalList;
      try {
        const freshPortals = await pipelineApi.getAgentPortals();
        setPortals(freshPortals);
        setPortalsLoaded(true);
        liveAllowed = MANAGED_PORTAL_KEYS.filter((k) =>
          freshPortals.some((p) => p.key === k && p.connected)
        );
      } catch {
        // fallback to last known portal state
      }

      const { data } = await pipelineApi.discoverJobs({
        roleQuery: query,
        location: locationQuery.trim() || 'Kolkata, West Bengal, India',
        workMode: workModeQuery,
        keywords: keywordsQuery.trim(),
        profile,
        sourceMode: 'all',
        includeRemoteInternational: true,
        page: nextPage,
        freshOnly: true,
        excludeKeys: buildExcludeKeys(excludeCurrent),
        allowedPortals: liveAllowed,
        strictConnectedOnly: true,
      });

      setSkippedHistoryCount((data.excludedCount || 0) + (data.historyExcludedCount || 0));
      setSearchedAltRoles(Array.isArray(data.searchedAlternativeRoles) ? data.searchedAlternativeRoles : []);

      const nextSaved: SavedDiscoveryState = {
        ...persisted,
        roleQuery: query,
        location: locationQuery.trim() || 'Kolkata, West Bengal, India',
        workMode: workModeQuery,
        keywords: keywordsQuery.trim(),
        leads: data.leads,
        sources: data.sources,
        updatedAtIso: new Date().toISOString(),
        discoveryPage: data.pageUsed || nextPage,
      };
      await onUpdateSavedDiscovery(nextSaved);

      if (data.leads.length === 0) {
        setNotice(
          liveAllowed.length === 0
            ? 'No fresh openings found. Link LinkedIn, Naukri, or Apna in Settings to pull live portal jobs.'
            : 'All matching openings on this page were already seen or applied to. Try Load More or adjust your role keywords.'
        );
      } else {
        const breakdownEntries = Object.entries(data.portalBreakdown || {})
          .filter(([, count]) => count > 0)
          .map(([portal, count]) => `${portal}: ${count}`);
        const breakdownStr = breakdownEntries.length > 0 ? ` (${breakdownEntries.join(', ')})` : '';
        const altStr =
          data.searchedAlternativeRoles && data.searchedAlternativeRoles.length > 0
            ? ` · CV alternatives searched: ${data.searchedAlternativeRoles.slice(0, 3).join(', ')}`
            : '';
        setNotice(
          `Found ${data.leads.length} fresh matching job${data.leads.length > 1 ? 's' : ''}${breakdownStr}${altStr}.`
        );
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not fetch jobs right now.');
    } finally {
      setSearching(false);
    }
  }

  async function runMapsDiscovery(nextPage: number) {
    const query = roleQuery.trim() || cvDefaultRole || 'Customer Support';
    setSearching(true);
    setSearchError(null);
    setNotice(null);

    try {
      const { data } = await pipelineApi.discoverJobs({
        roleQuery: query,
        location: locationQuery.trim() || 'Kolkata, West Bengal, India',
        workMode: 'Any',
        keywords: keywordsQuery.trim(),
        profile,
        sourceMode: 'google_maps',
        page: nextPage,
        freshOnly: false,
        excludeKeys: buildExcludeKeys(nextPage > 1),
      });

      setLocalMapsLeads(data.leads);
      const nextSaved: SavedDiscoveryState = {
        ...persisted,
        roleQuery: query,
        location: locationQuery.trim() || 'Kolkata, West Bengal, India',
        workMode: workModeQuery,
        keywords: keywordsQuery.trim(),
        mapsLeads: data.leads,
        sources: data.sources,
        updatedAtIso: new Date().toISOString(),
      };
      await onUpdateSavedDiscovery(nextSaved);

      if (data.leads.length === 0) {
        setNotice('No local offices matched that city/role filter yet. Try broadening your role or city name.');
      } else {
        setNotice(
          `Found ${data.leads.length} verified employer office${data.leads.length === 1 ? '' : 's'} on Google Maps with hosting & direct application steps.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('OVER_QUERY_LIMIT') ||
        msg.includes('QuotaExceededError')
      ) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setSearchError(err instanceof Error ? err.message : 'Could not scan Google Maps employers right now.');
    } finally {
      setSearching(false);
    }
  }

  function leadToNewJobInput(lead: DiscoveredJobLead): NewJobInput {
    return {
      title: lead.title,
      company: lead.company,
      location: lead.location || locationQuery || 'India',
      workMode: lead.workMode || 'Unspecified',
      compensation: lead.compensation || 'Not disclosed',
      sourceUrl: sanitizeSafeHttpUrl(lead.sourceUrl || ''),
      sourceType: 'search',
      description: lead.summary || `${lead.title} at ${lead.company}`,
      requirements: Array.isArray(lead.requirements) ? lead.requirements : [],
      niceToHaves: [],
      contactEmail: lead.contactEmail || '',
      contactPhone: lead.contactPhone || '',
      contactName: lead.contactName || '',
    };
  }

  async function handleAddLeadToQueue(lead: DiscoveredJobLead) {
    const key = getLeadKey(lead.company, lead.title);
    setBusyLeadKey(key);
    setNotice(null);
    try {
      const existing = savedJobByKey.get(key);
      const jobId = existing ? existing.id : await onCreateJob(leadToNewJobInput(lead), false);
      await onAddToQueue([jobId]);
      void pipelineApi
        .recordDiscoveryHistory(
          [{ company: lead.company, title: lead.title, sourceUrl: lead.sourceUrl, sourcePortal: lead.sourcePortal }],
          'queued'
        )
        .catch(() => undefined);
      setNotice(`Added "${lead.title}" at ${lead.company} to your Apply Queue.`);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not add job to queue.');
    } finally {
      setBusyLeadKey(null);
    }
  }

  async function handleAutoApplyNow(lead: DiscoveredJobLead) {
    const key = getLeadKey(lead.company, lead.title);
    setBusyLeadKey(key);
    setNotice(null);
    try {
      await onAutoApplyLead(leadToNewJobInput(lead));
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not start auto-apply.');
    } finally {
      setBusyLeadKey(null);
    }
  }

  async function handleMarkAppliedNow(lead: DiscoveredJobLead) {
    if (!onMarkAppliedAndEmail) return;
    const key = getLeadKey(lead.company, lead.title);
    setBusyLeadKey(key);
    setSearchError(null);
    try {
      await onMarkAppliedAndEmail(leadToNewJobInput(lead));
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not mark job as applied.');
    } finally {
      setBusyLeadKey(null);
    }
  }

  async function handleDismissLead(lead: DiscoveredJobLead) {
    const key = getLeadKey(lead.company, lead.title);
    const nextDismissed = Array.from(new Set([...(persisted?.dismissedKeys || []), key])).slice(-600);
    setLocalMapsLeads((prev) => prev.filter((l) => getLeadKey(l.company, l.title) !== key));
    await onUpdateSavedDiscovery({
      ...persisted,
      dismissedKeys: nextDismissed,
      leads: (persisted?.leads || []).filter((l) => getLeadKey(l.company, l.title) !== key),
      mapsLeads: (persisted?.mapsLeads || []).filter((l) => getLeadKey(l.company, l.title) !== key),
    });
    void pipelineApi
      .recordDiscoveryHistory(
        [{ company: lead.company, title: lead.title, sourceUrl: lead.sourceUrl, sourcePortal: lead.sourcePortal }],
        'dismissed'
      )
      .catch(() => undefined);
    void pipelineApi
      .recordMasterEvent({
        eventType: 'user_dismissed',
        company: lead.company,
        title: lead.title,
        url: lead.sourceUrl,
        portal: getLeadPortalLabel(lead),
        detail: 'User dismissed lead in Find Jobs.',
      })
      .catch(() => undefined);
  }

  async function handleFlagLeadNow(lead: DiscoveredJobLead, reason?: string) {
    const flagText = reason || 'Saved from Find Jobs / Google Maps for manual application check.';
    if (onFlagLead) {
      await onFlagLead(lead, flagText);
      setNotice(`Flagged "${lead.title}" at ${lead.company} in Apply Queue -> Flagged for Manual Check.`);
    }
  }

  async function handleQueueAllVisible() {
    if (visibleLeads.length === 0) return;
    setQueuingAll(true);
    setNotice(null);
    try {
      const idsToQueue: string[] = [];
      for (const lead of visibleLeads) {
        const key = getLeadKey(lead.company, lead.title);
        const existing = savedJobByKey.get(key);
        if (existing) {
          if (!queuedIdSet.has(existing.id)) idsToQueue.push(existing.id);
        } else {
          const newId = await onCreateJob(leadToNewJobInput(lead), false);
          idsToQueue.push(newId);
        }
      }
      if (idsToQueue.length > 0) {
        await onAddToQueue(idsToQueue);
        void pipelineApi
          .recordDiscoveryHistory(
            visibleLeads.map((l) => ({
              company: l.company,
              title: l.title,
              sourceUrl: l.sourceUrl,
              sourcePortal: l.sourcePortal,
            })),
            'queued'
          )
          .catch(() => undefined);
        setNotice(`Queued ${idsToQueue.length} job${idsToQueue.length > 1 ? 's' : ''} — open Apply Queue to run Auto-Apply All.`);
      } else {
        setNotice('All visible jobs are already in your Apply Queue.');
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not queue visible jobs.');
    } finally {
      setQueuingAll(false);
    }
  }

  const hasClearableDiscovery =
    baseVisibleLeads.length > 0 ||
    (persisted?.leads?.length || 0) > 0 ||
    (persisted?.sources?.length || 0) > 0 ||
    searchedAltRoles.length > 0 ||
    skippedHistoryCount > 0 ||
    Boolean(notice) ||
    Boolean(searchError);

  async function handleClearAllResults() {
    if (searching || clearingAll) return;
    setClearingAll(true);
    try {
      setSearchError(null);
      setNotice(null);
      setSearchedAltRoles([]);
      setSkippedHistoryCount(0);
      setSelectedPortalFilter('all');
      // Preserve CV-aligned skills (keywordsQuery) when clearing search results
      await onUpdateSavedDiscovery({
        ...persisted,
        leads: [],
        sources: [],
        discoveryPage: 1,
        updatedAtIso: '',
      });
      setConfirmClearAll(false);
    } finally {
      setClearingAll(false);
    }
  }

  async function handleIngestUrl(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = sanitizeSafeHttpUrl(urlInput);
    if (!cleaned) {
      setSearchError('Paste a valid http:// or https:// job posting link.');
      return;
    }
    setIngesting(true);
    setSearchError(null);
    setNotice(null);
    try {
      const { data } = await pipelineApi.ingestUrl(cleaned);
      const newId = await onCreateJob(
        {
          title: data.title,
          company: data.company,
          location: data.location,
          workMode: data.workMode,
          compensation: data.compensation,
          sourceUrl: data.sourceUrl || cleaned,
          sourceType: 'url',
          description: data.description,
          requirements: data.requirements,
          niceToHaves: data.niceToHaves,
          contactEmail: data.contactEmail || '',
          contactPhone: data.contactPhone || '',
          contactName: data.contactName || '',
        },
        false
      );
      await onAddToQueue([newId]);
      setUrlInput('');
      setNotice(`Saved "${data.title}" at ${data.company} and added it to your Apply Queue.`);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not read that job link.');
    } finally {
      setIngesting(false);
    }
  }

  async function handleParseText(e: React.FormEvent) {
    e.preventDefault();
    if (pasteInput.trim().length < 40) {
      setSearchError('Paste the full job description (at least a few lines) so we can extract details.');
      return;
    }
    setIngesting(true);
    setSearchError(null);
    setNotice(null);
    try {
      const { data } = await pipelineApi.parseText(pasteInput.trim(), sanitizeSafeHttpUrl(pasteSourceUrl));
      const newId = await onCreateJob(
        {
          title: data.title,
          company: data.company,
          location: data.location,
          workMode: data.workMode,
          compensation: data.compensation,
          sourceUrl: data.sourceUrl || sanitizeSafeHttpUrl(pasteSourceUrl),
          sourceType: 'paste',
          description: data.description,
          requirements: data.requirements,
          niceToHaves: data.niceToHaves,
          contactEmail: data.contactEmail || '',
          contactPhone: data.contactPhone || '',
          contactName: data.contactName || '',
        },
        false
      );
      await onAddToQueue([newId]);
      setPasteInput('');
      setPasteSourceUrl('');
      setNotice(`Saved "${data.title}" at ${data.company} and added it to your Apply Queue.`);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Could not parse job description.');
    } finally {
      setIngesting(false);
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Find Jobs</h1>
          <p className="text-sm text-[#52525B] mt-1">
            Discover fresh openings matched to your CV from your connected job portals. Previously seen or applied roles are skipped automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['search', 'maps', 'url', 'paste'] as IntakeTab[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => {
                setTab(t);
                setSearchError(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                tab === t
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
              }`}
            >
              {t === 'search' ? (
                <>
                  <Search className="w-3.5 h-3.5" />
                  Live Search
                </>
              ) : t === 'maps' ? (
                <>
                  <MapPin className="w-3.5 h-3.5" />
                  Google Maps
                </>
              ) : t === 'url' ? (
                <>
                  <Link2 className="w-3.5 h-3.5" />
                  Paste Link
                </>
              ) : (
                <>
                  <ClipboardList className="w-3.5 h-3.5" />
                  Paste Description
                </>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Connected Portals Status Strip */}
      <div className="bg-white border border-[#E4E4E7] rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="text-[#52525B]">
          {!portalsLoaded ? (
            <span>Checking your connected portals...</span>
          ) : connectedPortalList.length > 0 ? (
            <span>
              <span className="font-semibold text-[#18181B]">Connected portals only:</span>{' '}
              {connectedPortalList.map((k) => PORTAL_LABELS[k]).join(' · ')}
            </span>
          ) : (
            <span>
              <span className="font-semibold text-[#B45309]">No portals connected yet.</span> Connect LinkedIn or Naukri in Settings (or click Reload) to pull openings from your linked accounts.
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={refreshingPortals}
            onClick={() => void handleManualRefreshPortals()}
            className="inline-flex items-center gap-1 text-xs font-medium text-[#52525B] hover:text-[#18181B]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingPortals ? 'animate-spin' : ''}`} />
            {refreshingPortals ? 'Reloading...' : 'Reload Portals'}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F172A] hover:underline"
          >
            <Settings className="w-3.5 h-3.5" />
            {connectedPortalList.length === 0 ? 'Reconnect Portals' : 'Manage Portals'}
          </button>
        </div>
      </div>

      {searchError && (
        <div className="p-3.5 bg-white border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C]">
          {searchError}
        </div>
      )}

      {notice && (
        <div className="p-3.5 bg-white border border-[#15803D]/30 rounded-md text-xs text-[#15803D] flex flex-wrap items-center justify-between gap-2">
          <span>{notice}</span>
          <button
            type="button"
            onClick={onOpenQueue}
            className="inline-flex items-center gap-1 font-semibold underline underline-offset-2"
          >
            <ListChecks className="w-3.5 h-3.5" />
            Open Apply Queue
          </button>
        </div>
      )}

      {/* TAB 1: LIVE SEARCH */}
      {tab === 'search' && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runDiscovery(1, false);
            }}
            className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#18181B]">Target Role</label>
                <input
                  type="text"
                  value={roleQuery}
                  onChange={(e) => setRoleQuery(e.target.value)}
                  placeholder="e.g. Customer Support, Sales Executive"
                  className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#18181B]">City / Location</label>
                <input
                  type="text"
                  value={locationQuery}
                  onChange={(e) => setLocationQuery(e.target.value)}
                  placeholder="Kolkata, West Bengal, India"
                  className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#18181B]">Work Mode</label>
                <select
                  value={workModeQuery}
                  onChange={(e) => setWorkModeQuery(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
                >
                  <option value="Any">Any Work Mode</option>
                  <option value="Remote">Work From Home / Remote</option>
                  <option value="Hybrid">Hybrid</option>
                  <option value="Onsite">Office / Onsite</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#18181B]">Skills (Optional)</label>
                <input
                  type="text"
                  value={keywordsQuery}
                  onChange={(e) => setKeywordsQuery(e.target.value)}
                  placeholder="Communication, CRM, Excel"
                  className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs text-[#71717A] space-y-1">
                <div>
                  {skippedHistoryCount > 0
                    ? `Duplicate protection active · skipped ${skippedHistoryCount} already seen or applied jobs.`
                    : 'Duplicate protection active · automatically expands CV skills into matching alternative roles.'}
                </div>
                {searchedAltRoles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#52525B]">
                    <span>Also searched from CV:</span>
                    {searchedAltRoles.map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        onClick={() => setRoleQuery(alt)}
                        className="underline decoration-[#D4D4D8] hover:text-[#18181B] hover:decoration-[#18181B]"
                      >
                        {alt}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {hasClearableDiscovery && (
                  confirmClearAll ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={searching || clearingAll}
                        onClick={() => void handleClearAllResults()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md disabled:opacity-45 whitespace-nowrap shrink-0"
                      >
                        {clearingAll ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        Confirm Clear All
                      </button>
                      <button
                        type="button"
                        disabled={clearingAll}
                        onClick={() => setConfirmClearAll(false)}
                        className="px-2.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md bg-white disabled:opacity-45 whitespace-nowrap shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={searching || clearingAll}
                      onClick={() => setConfirmClearAll(true)}
                      title="Clear search results, skills filter, alt roles, and notices"
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#B91C1C] border border-[#E4E4E7] rounded-md hover:bg-[#FEF2F2] disabled:opacity-45 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear All
                    </button>
                  )
                )}
                {visibleLeads.length > 0 && (
                  <button
                    type="button"
                    disabled={searching || clearingAll}
                    onClick={() => void runDiscovery((persisted?.discoveryPage || 1) + 1, true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${searching ? 'animate-spin' : ''}`} />
                    Load More Fresh Jobs
                  </button>
                )}
                <button
                  type="submit"
                  disabled={searching || clearingAll}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  {searching ? 'Finding Fresh Jobs...' : 'Find Fresh Jobs'}
                </button>
              </div>
            </div>
          </form>

          {/* Portal Segregation Filter Bar + Results Toolbar */}
          {baseVisibleLeads.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter jobs by portal">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedPortalFilter === 'all'}
                  onClick={() => setSelectedPortalFilter('all')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    selectedPortalFilter === 'all'
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
                  }`}
                >
                  <span>All Portals</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-80">
                    {baseVisibleLeads.length}
                  </span>
                </button>
                {portalSegregationCounts.map(({ portal, count }) => {
                  const active = selectedPortalFilter === portal;
                  return (
                    <button
                      key={portal}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedPortalFilter(portal)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#0F172A] text-white border-[#0F172A]'
                          : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
                      }`}
                    >
                      <span>{portal}</span>
                      <span className="font-mono tabular-nums text-[11px] opacity-80">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-medium text-[#52525B]">
                  Showing{' '}
                  <span className="font-mono tabular-nums text-[#18181B]">{visibleLeads.length}</span>{' '}
                  {selectedPortalFilter === 'all'
                    ? 'fresh matches across all portals'
                    : `${selectedPortalFilter} matches`}
                </div>

                <div className="flex items-center gap-2.5">
                  <select
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as SortMode)}
                    className="px-2.5 py-1.5 text-xs border border-[#E4E4E7] rounded-md bg-white"
                  >
                    <option value="match_desc">Best CV Match First</option>
                    <option value="portal_group">Group / Sort by Job Portal</option>
                    <option value="email_first">With HR Email First</option>
                    <option value="phone_first">With Phone First</option>
                  </select>
                  <button
                    type="button"
                    disabled={queuingAll || visibleLeads.length === 0}
                    onClick={() => void handleQueueAllVisible()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45 whitespace-nowrap shrink-0"
                  >
                    {queuingAll ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ListPlus className="w-3.5 h-3.5" />
                    )}
                    {selectedPortalFilter === 'all'
                      ? `Queue All (${visibleLeads.length})`
                      : `Queue ${selectedPortalFilter} (${visibleLeads.length})`}
                  </button>
                  {visibleLeads.length > 0 && (
                    <button
                      type="button"
                      disabled={clearingAll}
                      onClick={() => void handleClearAllResults()}
                      title="Clear visible search results (keeps your CV skills)"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded-md hover:text-[#B91C1C] hover:border-[#B91C1C]/30 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Job Result Cards */}
          {visibleLeads.length === 0 ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-2">
              <div className="text-sm font-semibold text-[#18181B]">Ready to find fresh openings</div>
              <p className="text-xs text-[#52525B] max-w-md mx-auto">
                Click Find Fresh Jobs above to scan your connected portals for roles matched to your CV.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleLeads.map((lead) => {
                const key = getLeadKey(lead.company, lead.title);
                const existing = savedJobByKey.get(key);
                const alreadyQueued = Boolean(existing && queuedIdSet.has(existing.id));
                const isBusy = busyLeadKey === key;
                const portalLabel = getLeadPortalLabel(lead);

                return (
                  <div key={key} className="bg-white border border-[#E4E4E7] rounded-lg p-4 sm:p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-semibold text-[#18181B]">{lead.title}</h2>
                          {typeof lead.matchRating === 'number' && (
                            <span className="text-xs font-mono font-semibold tabular-nums text-[#15803D]">
                              {lead.matchRating}% match
                            </span>
                          )}
                        </div>

                        <div className="text-xs text-[#52525B] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-medium text-[#18181B]">{lead.company}</span>
                          <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                          <span>{lead.location || 'India'}</span>
                          <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                          <span>{portalLabel}</span>
                          {lead.compensation && lead.compensation !== 'Not disclosed' && (
                            <>
                              <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                              <span>{lead.compensation}</span>
                            </>
                          )}
                        </div>

                        {lead.summary && (
                          <p className="text-xs text-[#52525B] line-clamp-2 pt-0.5 leading-relaxed">
                            {lead.summary}
                          </p>
                        )}

                        {(lead.contactEmail || lead.contactPhone) && (
                          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-[#15803D]">
                            {lead.contactEmail && (
                              <a
                                href={`mailto:${lead.contactEmail}`}
                                className="inline-flex items-center gap-1 hover:underline"
                              >
                                <Mail className="w-3.5 h-3.5" />
                                {lead.contactEmail}
                              </a>
                            )}
                            {lead.contactPhone && (
                              <span className="inline-flex items-center gap-1.5 font-medium">
                                <a
                                  href={`tel:${lead.contactPhone.replace(/[^\d+]/g, '')}`}
                                  className="inline-flex items-center gap-1 hover:underline"
                                >
                                  <Phone className="w-3.5 h-3.5" />
                                  {lead.contactPhone}
                                </a>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(lead.contactPhone || '');
                                    setCopiedPhoneKey(key);
                                    setTimeout(() => setCopiedPhoneKey((prev) => (prev === key ? null : prev)), 1800);
                                  }}
                                  className="px-1.5 py-0.5 text-[10px] border border-[#15803D]/30 rounded hover:bg-[#15803D]/10"
                                >
                                  {copiedPhoneKey === key ? 'Copied' : 'Copy'}
                                </button>
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy || isAutoApplying}
                          onClick={() => void handleAutoApplyNow(lead)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
                        >
                          {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                          Auto-Apply
                        </button>

                        {lead.sourceUrl && (
                          <a
                            href={sanitizeSafeHttpUrl(lead.sourceUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => setOpenedPortals((prev) => ({ ...prev, [key]: true }))}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Open &amp; Apply
                          </a>
                        )}

                        {onMarkAppliedAndEmail && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleMarkAppliedNow(lead)}
                            className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors disabled:opacity-45 ${
                              openedPortals[key]
                                ? 'bg-[#15803D] text-white border-[#15803D] hover:bg-[#166534]'
                                : 'text-[#15803D] bg-white border-[#15803D]/30 hover:bg-[#15803D]/5'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            Mark Applied &amp; Email
                          </button>
                        )}

                        {alreadyQueued ? (
                          <button
                            type="button"
                            onClick={onOpenQueue}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#15803D] border border-[#15803D]/30 rounded-md"
                          >
                            <Check className="w-3.5 h-3.5" />
                            In Queue
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAddLeadToQueue(lead)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                          >
                            <ListPlus className="w-3.5 h-3.5" />
                            Add to Queue
                          </button>
                        )}

                        {onFlagLead && (
                          <button
                            type="button"
                            onClick={() => void handleFlagLeadNow(lead)}
                            title="Flag for manual check"
                            className="p-1.5 text-[#B45309] hover:bg-[#FEF3C7]/40 border border-[#E4E4E7] rounded-md"
                          >
                            <Flag className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleDismissLead(lead)}
                          title="Hide this role permanently"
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
        </>
      )}

      {/* TAB 1B: GOOGLE MAPS LOCAL EMPLOYERS */}
      {tab === 'maps' && (
        <GoogleMapsJobsPanel
          roleQuery={roleQuery}
          locationQuery={locationQuery}
          keywordsQuery={keywordsQuery}
          onChangeRoleQuery={setRoleQuery}
          onChangeLocationQuery={setLocationQuery}
          onChangeKeywordsQuery={setKeywordsQuery}
          leads={mapsVisibleLeads}
          searching={searching}
          isAutoApplying={isAutoApplying}
          busyLeadKey={busyLeadKey}
          queuedKeySet={queuedKeySet}
          onSearchMaps={runMapsDiscovery}
          onAutoApplyLead={handleAutoApplyNow}
          onAddLeadToQueue={handleAddLeadToQueue}
          onFlagLead={(lead) => handleFlagLeadNow(lead, 'Flagged from Google Maps employer view for manual outreach.')}
          onDismissLead={handleDismissLead}
          onOpenQueue={onOpenQueue}
          onSyncLiveRowsToLeads={(syncedLeads) => setLocalMapsLeads(syncedLeads)}
        />
      )}

      {/* TAB 2: PASTE JOB LINK */}
      {tab === 'url' && (
        <form onSubmit={handleIngestUrl} className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Direct Job Posting Link</label>
            <input
              type="url"
              required
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://www.linkedin.com/jobs/view/... or https://www.naukri.com/..."
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
            <p className="text-xs text-[#71717A]">
              We read the job details automatically and add it straight to your Apply Queue.
            </p>
          </div>
          <button
            type="submit"
            disabled={ingesting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
          >
            {ingesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
            {ingesting ? 'Reading Job Link...' : 'Add Link to Apply Queue'}
          </button>
        </form>
      )}

      {/* TAB 3: PASTE JOB DESCRIPTION */}
      {tab === 'paste' && (
        <form onSubmit={handleParseText} className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Posting Link (Optional)</label>
            <input
              type="url"
              value={pasteSourceUrl}
              onChange={(e) => setPasteSourceUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Job Description Text</label>
            <textarea
              rows={7}
              required
              value={pasteInput}
              onChange={(e) => setPasteInput(e.target.value)}
              placeholder="Paste the job title, company name, requirements, and HR email here..."
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <button
            type="submit"
            disabled={ingesting}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
          >
            {ingesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ClipboardList className="w-3.5 h-3.5" />}
            {ingesting ? 'Parsing Description...' : 'Save to Apply Queue'}
          </button>
        </form>
      )}
    </div>
  );
}
