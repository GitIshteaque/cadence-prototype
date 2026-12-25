import React, { useState, useEffect } from 'react';
import { Plus, Trash2, Check, Loader2, FileText, ShieldCheck, ScrollText } from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
import {
  FIELD_LIMITS,
  type CandidateProfile,
  type ProfileEducation,
  type ProfileExperience,
  type ProfileProject,
  type WorkMode,
} from '../types/cadence';

interface ProfileViewProps {
  profile: CandidateProfile;
  profileExists: boolean;
  onSave: (updated: CandidateProfile) => Promise<void>;
}

const WORK_MODES: WorkMode[] = ['Remote', 'Hybrid', 'Onsite'];

export function ProfileView({ profile, profileExists, onSave }: ProfileViewProps) {
  const [draft, setDraft] = useState<CandidateProfile>(profile);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newSkill, setNewSkill] = useState('');
  const [newRole, setNewRole] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [newDealBreaker, setNewDealBreaker] = useState('');
  const [activityLog, setActivityLog] = useState<Array<{ id: string; time: string; text: string; tone: 'info' | 'ok' | 'err' }>>([]);

  function pushLog(text: string, tone: 'info' | 'ok' | 'err' = 'info') {
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setActivityLog((prev) => [{ id: `${Date.now()}-${Math.random()}`, time, text, tone }, ...prev].slice(0, 25));
  }

  useEffect(() => {
    setDraft(profile);
    setDirty(false);
  }, [profile]);

  function updateDraft(updater: (prev: CandidateProfile) => CandidateProfile, logMsg?: string) {
    setDraft((prev) => updater(prev));
    setDirty(true);
    setSavedNotice(null);
    if (logMsg) pushLog(logMsg, 'info');
  }

  async function handleParseCv() {
    setError(null);
    if (draft.rawCvText.trim().length < 40) {
      setError('Paste your master CV or resume text below before running the parser.');
      return;
    }
    setParsing(true);
    pushLog('Started AI CV parsing...', 'info');
    try {
      const { data, durationMs } = await pipelineApi.parseProfile(draft.rawCvText);
      updateDraft((prev) => ({
        ...prev,
        fullName: data.fullName || prev.fullName,
        headline: data.headline || prev.headline,
        email: data.email || prev.email,
        phone: data.phone || prev.phone,
        location: data.location || prev.location,
        portfolioUrl: data.portfolioUrl || prev.portfolioUrl,
        linkedinUrl: data.linkedinUrl || prev.linkedinUrl,
        summary: data.summary || prev.summary,
        skills: data.skills?.length ? data.skills.slice(0, FIELD_LIMITS.maxSkills) : prev.skills,
        experiences: data.experiences?.length
          ? data.experiences.map((e, idx) => ({ ...e, id: `exp-${Date.now()}-${idx}` }))
          : prev.experiences,
        projects: data.projects?.length
          ? data.projects.map((p, idx) => ({ ...p, id: `proj-${Date.now()}-${idx}` }))
          : prev.projects,
        education: data.education?.length
          ? data.education.map((ed, idx) => ({ ...ed, id: `edu-${Date.now()}-${idx}` }))
          : prev.education,
        hardGates: {
          ...prev.hardGates,
          targetRoles:
            prev.hardGates.targetRoles.length > 0
              ? prev.hardGates.targetRoles
              : data.suggestedTargetRoles || [],
        },
      }));
      setSavedNotice(`Parsed structured profile in ${(durationMs / 1000).toFixed(1)}s. Review and save below.`);
      pushLog(`Parsed CV (${data.skills?.length || 0} skills, ${data.experiences?.length || 0} roles) in ${(durationMs / 1000).toFixed(1)}s`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse CV.';
      setError(msg);
      pushLog(`CV parse failed: ${msg}`, 'err');
    } finally {
      setParsing(false);
    }
  }

  async function handleSave(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await onSave(draft);
      setDirty(false);
      setSavedNotice('Master profile saved to cloud.');
      pushLog('Saved Master Profile & Hard Gates.', 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save profile.';
      setError(msg);
      pushLog(`Save failed: ${msg}`, 'err');
    } finally {
      setSaving(false);
    }
  }

  function addExperience() {
    const next: ProfileExperience = {
      id: `exp-${Date.now()}`,
      role: '',
      company: '',
      location: '',
      dates: '',
      bullets: [''],
    };
    updateDraft((prev) => ({ ...prev, experiences: [next, ...prev.experiences] }));
  }

  function addProject() {
    const next: ProfileProject = {
      id: `proj-${Date.now()}`,
      name: '',
      roleOrContext: '',
      dates: '',
      description: '',
      technologies: [],
    };
    updateDraft((prev) => ({ ...prev, projects: [next, ...prev.projects] }));
  }

  function addEducation() {
    const next: ProfileEducation = {
      id: `edu-${Date.now()}`,
      degree: '',
      institution: '',
      dates: '',
      details: '',
    };
    updateDraft((prev) => ({ ...prev, education: [next, ...prev.education] }));
  }

  function toggleWorkMode(mode: WorkMode) {
    updateDraft((prev) => {
      const current = prev.hardGates.allowedWorkModes || [];
      const exists = current.includes(mode);
      const next = exists ? current.filter((m) => m !== mode) : [...current, mode];
      return {
        ...prev,
        hardGates: { ...prev.hardGates, allowedWorkModes: next.length ? next : [mode] },
      };
    });
  }

  return (
    <div className="max-w-7xl mx-auto pb-16 lg:grid lg:grid-cols-[1fr_280px] lg:gap-6 items-start">
    <form onSubmit={handleSave} className="space-y-8 min-w-0">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E4E7] pb-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Candidate Profile</h1>
          <p className="text-sm text-[#52525B] max-w-2xl">
            Your verified master record. Every fit score, tailored CV, cover letter, and reviewer truthfulness check
            uses this profile as its sole source of truth.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {dirty && <span className="text-xs text-[#B45309] font-medium">Unsaved changes</span>}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            {profileExists ? 'Save Profile' : 'Create Profile'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-white border border-[#B91C1C]/30 rounded-md text-sm text-[#B91C1C]">
          {error}
        </div>
      )}

      {savedNotice && !error && (
        <div className="p-3.5 bg-white border border-[#15803D]/30 rounded-md text-sm text-[#15803D]">
          {savedNotice}
        </div>
      )}

      {/* Section 1: Quick CV Ingestion */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18181B]">01. Import from Master CV</h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              Paste your complete existing CV or LinkedIn text to extract structured history automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={handleParseCv}
            disabled={parsing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {parsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
            {parsing ? 'Parsing CV...' : 'Parse CV with AI'}
          </button>
        </div>
        <textarea
          value={draft.rawCvText}
          onChange={(e) => updateDraft((prev) => ({ ...prev, rawCvText: e.target.value }))}
          rows={6}
          maxLength={FIELD_LIMITS.rawCvText}
          placeholder="Paste your full master CV text here (experience, dates, concrete achievements, skills, education)..."
          className="w-full px-3.5 py-2.5 text-sm text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A] transition-colors resize-y"
        />
      </section>

      {/* Section 2: Hard-Gate Career Criteria */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#18181B]">02. Hard-Gate Filters & Truthfulness Rules</h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              Non-negotiable requirements checked before scoring any role, so you skip mismatched listings early.
            </p>
          </div>
          <ShieldCheck className="w-5 h-5 text-[#52525B] shrink-0" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#52525B]">Allowed Work Modes</label>
            <div className="inline-flex items-center gap-1 p-1 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md">
              {WORK_MODES.map((mode) => {
                const active = draft.hardGates.allowedWorkModes.includes(mode);
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => toggleWorkMode(mode)}
                    className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#0F172A] text-white'
                        : 'text-[#52525B] hover:text-[#18181B]'
                    }`}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Minimum Compensation Floor</label>
            <input
              type="text"
              value={draft.hardGates.minCompensation}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  hardGates: { ...prev.hardGates, minCompensation: e.target.value },
                }))
              }
              placeholder="e.g. $140,000 USD or €85,000"
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">
              Experience Level (Strict Job Filter)
            </label>
            <select
              value={draft.hardGates.experienceLevel || 'auto'}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  hardGates: {
                    ...prev.hardGates,
                    experienceLevel: e.target.value as 'auto' | 'fresher' | 'entry' | 'mid' | 'senior',
                  },
                }))
              }
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            >
              <option value="auto">Auto-detect from CV</option>
              <option value="fresher">Fresher (0–1 yr — blocks Senior, Manager, Lead, 2+ yrs)</option>
              <option value="entry">Entry-Level (0–2 yrs — blocks Senior, Manager, Lead, 3+ yrs)</option>
              <option value="mid">Mid-Level (2–5 yrs — blocks Manager, Director, 6+ yrs)</option>
              <option value="senior">Senior / Lead (5+ yrs)</option>
            </select>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#52525B]">Target Roles</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newRole.trim()) {
                    e.preventDefault();
                    updateDraft((prev) => ({
                      ...prev,
                      hardGates: {
                        ...prev.hardGates,
                        targetRoles: [...prev.hardGates.targetRoles, newRole.trim()],
                      },
                    }));
                    setNewRole('');
                  }
                }}
                placeholder="Add role (e.g. Senior AI Engineer)"
                className="flex-1 px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newRole.trim()) return;
                  updateDraft((prev) => ({
                    ...prev,
                    hardGates: {
                      ...prev.hardGates,
                      targetRoles: [...prev.hardGates.targetRoles, newRole.trim()],
                    },
                  }));
                  setNewRole('');
                }}
                className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                Add
              </button>
            </div>
            {draft.hardGates.targetRoles.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 pt-1 text-xs text-[#18181B]">
                {draft.hardGates.targetRoles.map((role, i) => (
                  <span key={`${role}-${i}`} className="inline-flex items-center gap-1.5">
                    <span>{role}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${role}`}
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          hardGates: {
                            ...prev.hardGates,
                            targetRoles: prev.hardGates.targetRoles.filter((_, idx) => idx !== i),
                          },
                        }))
                      }
                      className="text-[#71717A] hover:text-[#B91C1C]"
                    >
                      ×
                    </button>
                    {i < draft.hardGates.targetRoles.length - 1 && (
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#52525B]">Preferred Locations / Timezones</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newLocation}
                onChange={(e) => setNewLocation(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newLocation.trim()) {
                    e.preventDefault();
                    updateDraft((prev) => ({
                      ...prev,
                      hardGates: {
                        ...prev.hardGates,
                        preferredLocations: [...prev.hardGates.preferredLocations, newLocation.trim()],
                      },
                    }));
                    setNewLocation('');
                  }
                }}
                placeholder="e.g. London, EU Remote, US East"
                className="flex-1 px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newLocation.trim()) return;
                  updateDraft((prev) => ({
                    ...prev,
                    hardGates: {
                      ...prev.hardGates,
                      preferredLocations: [...prev.hardGates.preferredLocations, newLocation.trim()],
                    },
                  }));
                  setNewLocation('');
                }}
                className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                Add
              </button>
            </div>
            {draft.hardGates.preferredLocations.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 pt-1 text-xs text-[#18181B]">
                {draft.hardGates.preferredLocations.map((loc, i) => (
                  <span key={`${loc}-${i}`} className="inline-flex items-center gap-1.5">
                    <span>{loc}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${loc}`}
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          hardGates: {
                            ...prev.hardGates,
                            preferredLocations: prev.hardGates.preferredLocations.filter((_, idx) => idx !== i),
                          },
                        }))
                      }
                      className="text-[#71717A] hover:text-[#B91C1C]"
                    >
                      ×
                    </button>
                    {i < draft.hardGates.preferredLocations.length - 1 && (
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Visa / Work Authorization</label>
            <input
              type="text"
              value={draft.hardGates.visaRequirement}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  hardGates: { ...prev.hardGates, visaRequirement: e.target.value },
                }))
              }
              placeholder="e.g. Authorized in EU/UK, requires sponsorship in US"
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#52525B]">Explicit Deal-Breakers</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newDealBreaker}
                onChange={(e) => setNewDealBreaker(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newDealBreaker.trim()) {
                    e.preventDefault();
                    updateDraft((prev) => ({
                      ...prev,
                      hardGates: {
                        ...prev.hardGates,
                        dealBreakers: [...prev.hardGates.dealBreakers, newDealBreaker.trim()],
                      },
                    }));
                    setNewDealBreaker('');
                  }
                }}
                placeholder="e.g. 5 days onsite, unpaid take-home >4h"
                className="flex-1 px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newDealBreaker.trim()) return;
                  updateDraft((prev) => ({
                    ...prev,
                    hardGates: {
                      ...prev.hardGates,
                      dealBreakers: [...prev.hardGates.dealBreakers, newDealBreaker.trim()],
                    },
                  }));
                  setNewDealBreaker('');
                }}
                className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                Add
              </button>
            </div>
            {draft.hardGates.dealBreakers.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 pt-1 text-xs text-[#B91C1C]">
                {draft.hardGates.dealBreakers.map((dbItem, i) => (
                  <span key={`${dbItem}-${i}`} className="inline-flex items-center gap-1.5">
                    <span>{dbItem}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${dbItem}`}
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          hardGates: {
                            ...prev.hardGates,
                            dealBreakers: prev.hardGates.dealBreakers.filter((_, idx) => idx !== i),
                          },
                        }))
                      }
                      className="text-[#71717A] hover:text-[#18181B]"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="space-y-1.5 pt-1">
          <label className="block text-xs font-medium text-[#52525B]">Truthfulness Contract for Drafter & Reviewer Agents</label>
          <textarea
            value={draft.hardGates.truthfulnessRule}
            onChange={(e) =>
              updateDraft((prev) => ({
                ...prev,
                hardGates: { ...prev.hardGates, truthfulnessRule: e.target.value },
              }))
            }
            rows={2}
            className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
          />
        </div>
      </section>

      {/* Section 3: Identity & Summary */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-5">
        <h2 className="text-base font-semibold text-[#18181B]">03. Identity, Contact & Core Skills</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Full Name</label>
            <input
              type="text"
              value={draft.fullName}
              onChange={(e) => updateDraft((prev) => ({ ...prev, fullName: e.target.value }))}
              maxLength={FIELD_LIMITS.fullName}
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Professional Headline</label>
            <input
              type="text"
              value={draft.headline}
              onChange={(e) => updateDraft((prev) => ({ ...prev, headline: e.target.value }))}
              maxLength={FIELD_LIMITS.headline}
              placeholder="e.g. Applied AI Engineer · Distributed Systems & Python"
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Email</label>
            <input
              type="email"
              value={draft.email}
              onChange={(e) => updateDraft((prev) => ({ ...prev, email: e.target.value }))}
              maxLength={FIELD_LIMITS.email}
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Phone</label>
            <input
              type="text"
              value={draft.phone}
              onChange={(e) => updateDraft((prev) => ({ ...prev, phone: e.target.value }))}
              maxLength={FIELD_LIMITS.phone}
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">Location</label>
            <input
              type="text"
              value={draft.location}
              onChange={(e) => updateDraft((prev) => ({ ...prev, location: e.target.value }))}
              maxLength={FIELD_LIMITS.location}
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#52525B]">LinkedIn URL</label>
            <input
              type="url"
              value={draft.linkedinUrl}
              onChange={(e) => updateDraft((prev) => ({ ...prev, linkedinUrl: e.target.value }))}
              maxLength={FIELD_LIMITS.url}
              placeholder="https://linkedin.com/in/..."
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <label className="block text-xs font-medium text-[#52525B]">Portfolio / GitHub URL</label>
            <input
              type="url"
              value={draft.portfolioUrl}
              onChange={(e) => updateDraft((prev) => ({ ...prev, portfolioUrl: e.target.value }))}
              maxLength={FIELD_LIMITS.url}
              placeholder="https://github.com/..."
              className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[#52525B]">Master Professional Summary</label>
          <textarea
            value={draft.summary}
            onChange={(e) => updateDraft((prev) => ({ ...prev, summary: e.target.value }))}
            rows={3}
            maxLength={FIELD_LIMITS.summary}
            className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
          />
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-[#52525B]">
            Verified Core Skills ({draft.skills.length}/{FIELD_LIMITS.maxSkills})
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={newSkill}
              onChange={(e) => setNewSkill(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newSkill.trim()) {
                  e.preventDefault();
                  updateDraft((prev) => ({
                    ...prev,
                    skills: [...prev.skills, newSkill.trim()].slice(0, FIELD_LIMITS.maxSkills),
                  }));
                  setNewSkill('');
                }
              }}
              placeholder="Add skill (e.g. TypeScript, PyTorch, PostgreSQL)"
              className="flex-1 px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
            />
            <button
              type="button"
              onClick={() => {
                if (!newSkill.trim()) return;
                updateDraft((prev) => ({
                  ...prev,
                  skills: [...prev.skills, newSkill.trim()].slice(0, FIELD_LIMITS.maxSkills),
                }));
                setNewSkill('');
              }}
              className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              Add
            </button>
          </div>
          {draft.skills.length > 0 && (
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 pt-1 text-sm text-[#18181B]">
              {draft.skills.map((skill, idx) => (
                <span key={`${skill}-${idx}`} className="inline-flex items-center gap-1.5">
                  <span>{skill}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${skill}`}
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        skills: prev.skills.filter((_, i) => i !== idx),
                      }))
                    }
                    className="text-[#71717A] hover:text-[#B91C1C]"
                  >
                    ×
                  </button>
                  {idx < draft.skills.length - 1 && (
                    <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Section 4: Work Experience */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold text-[#18181B]">04. Verified Experience</h2>
          <button
            type="button"
            onClick={addExperience}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Role
          </button>
        </div>

        {draft.experiences.length === 0 ? (
          <p className="text-sm text-[#71717A]">
            No roles added yet. Parse your CV above or click Add Role to build your verified work history.
          </p>
        ) : (
          <div className="divide-y divide-[#E4E4E7]">
            {draft.experiences.map((exp, idx) => (
              <div key={exp.id} className="py-5 first:pt-0 last:pb-0 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1">
                    <input
                      type="text"
                      value={exp.role}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          experiences: prev.experiences.map((item, i) =>
                            i === idx ? { ...item, role: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Role title"
                      className="px-3 py-1.5 text-sm font-medium bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <input
                      type="text"
                      value={exp.company}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          experiences: prev.experiences.map((item, i) =>
                            i === idx ? { ...item, company: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Company"
                      className="px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <input
                      type="text"
                      value={exp.location}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          experiences: prev.experiences.map((item, i) =>
                            i === idx ? { ...item, location: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Location"
                      className="px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <input
                      type="text"
                      value={exp.dates}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          experiences: prev.experiences.map((item, i) =>
                            i === idx ? { ...item, dates: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Dates (e.g. 2022–Present)"
                      className="px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-md"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Remove role"
                    onClick={() =>
                      updateDraft((prev) => ({
                        ...prev,
                        experiences: prev.experiences.filter((_, i) => i !== idx),
                      }))
                    }
                    className="p-1.5 text-[#71717A] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <textarea
                  value={exp.bullets.join('\n')}
                  onChange={(e) =>
                    updateDraft((prev) => ({
                      ...prev,
                      experiences: prev.experiences.map((item, i) =>
                        i === idx ? { ...item, bullets: e.target.value.split('\n') } : item
                      ),
                    }))
                  }
                  rows={3}
                  placeholder="One verified achievement bullet per line..."
                  className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A]"
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 5: Projects & Education */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-[#18181B]">05. Projects</h2>
            <button
              type="button"
              onClick={addProject}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Project
            </button>
          </div>
          {draft.projects.length === 0 ? (
            <p className="text-sm text-[#71717A]">Optional portfolio or open-source highlights.</p>
          ) : (
            <div className="divide-y divide-[#E4E4E7]">
              {draft.projects.map((proj, idx) => (
                <div key={proj.id} className="py-4 first:pt-0 last:pb-0 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={proj.name}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          projects: prev.projects.map((item, i) =>
                            i === idx ? { ...item, name: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Project name"
                      className="flex-1 px-3 py-1.5 text-sm font-medium bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <input
                      type="text"
                      value={proj.dates}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          projects: prev.projects.map((item, i) =>
                            i === idx ? { ...item, dates: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Year"
                      className="w-24 px-2.5 py-1.5 text-xs font-mono bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <button
                      type="button"
                      aria-label="Remove project"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          projects: prev.projects.filter((_, i) => i !== idx),
                        }))
                      }
                      className="p-1.5 text-[#71717A] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <textarea
                    value={proj.description}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        projects: prev.projects.map((item, i) =>
                          i === idx ? { ...item, description: e.target.value } : item
                        ),
                      }))
                    }
                    rows={2}
                    placeholder="Concise technical summary and measured outcome..."
                    className="w-full px-3 py-1.5 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-[#18181B]">06. Education</h2>
            <button
              type="button"
              onClick={addEducation}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Education
            </button>
          </div>
          {draft.education.length === 0 ? (
            <p className="text-sm text-[#71717A]">Add degrees, certifications, or relevant academic credentials.</p>
          ) : (
            <div className="divide-y divide-[#E4E4E7]">
              {draft.education.map((edu, idx) => (
                <div key={edu.id} className="py-4 first:pt-0 last:pb-0 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={edu.degree}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          education: prev.education.map((item, i) =>
                            i === idx ? { ...item, degree: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Degree or certification"
                      className="flex-1 px-3 py-1.5 text-sm font-medium bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <button
                      type="button"
                      aria-label="Remove education"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          education: prev.education.filter((_, i) => i !== idx),
                        }))
                      }
                      className="p-1.5 text-[#71717A] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={edu.institution}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          education: prev.education.map((item, i) =>
                            i === idx ? { ...item, institution: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Institution"
                      className="col-span-2 px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                    />
                    <input
                      type="text"
                      value={edu.dates}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          education: prev.education.map((item, i) =>
                            i === idx ? { ...item, dates: e.target.value } : item
                          ),
                        }))
                      }
                      placeholder="Dates"
                      className="px-2.5 py-1.5 text-xs font-mono bg-white border border-[#E4E4E7] rounded-md"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </form>

    {/* Right-Side Compact Live Activity Log */}
    <aside className="mt-8 lg:mt-0 lg:sticky lg:top-20 bg-white border border-[#E4E4E7] rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between border-b border-[#E4E4E7] pb-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#18181B]">
          <ScrollText className="w-3.5 h-3.5 text-[#0F172A]" />
          Live Change Log
        </div>
        {activityLog.length > 0 && (
          <button
            type="button"
            onClick={() => setActivityLog([])}
            className="text-[11px] text-[#71717A] hover:text-[#18181B]"
          >
            Clear
          </button>
        )}
      </div>
      {activityLog.length === 0 ? (
        <p className="text-xs text-[#71717A] leading-relaxed">
          Every CV parse, skill/role update, and profile save will appear here in real time.
        </p>
      ) : (
        <ul className="space-y-2 max-h-[65vh] overflow-y-auto pr-1">
          {activityLog.map((item) => (
            <li
              key={item.id}
              className="text-xs border-l-2 pl-2.5 py-0.5 border-[#E4E4E7]"
            >
              <div className="text-[10px] font-mono text-[#71717A]">{item.time}</div>
              <div
                className={
                  item.tone === 'ok'
                    ? 'text-[#15803D] font-medium'
                    : item.tone === 'err'
                      ? 'text-[#B91C1C]'
                      : 'text-[#18181B]'
                }
              >
                {item.text}
              </div>
            </li>
          ))}
        </ul>
      )}
    </aside>
    </div>
  );
}
