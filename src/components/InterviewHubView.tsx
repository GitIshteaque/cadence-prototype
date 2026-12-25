import React, { useMemo } from 'react';
import { ArrowRight, MessageSquare } from 'lucide-react';
import type { JobApplication } from '../types/cadence';

interface InterviewHubViewProps {
  jobs: JobApplication[];
  onOpenJob: (jobId: string) => void;
  onGoFollowUps: () => void;
}

export function InterviewHubView({ jobs, onOpenJob, onGoFollowUps }: InterviewHubViewProps) {
  const interviewJobs = useMemo(() => {
    return jobs.filter(
      (j) =>
        ['screening', 'interview', 'offer', 'signed'].includes(j.stage) ||
        Boolean(j.interviewPrep)
    );
  }, [jobs]);

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-12">
      <div className="border-b border-[#E4E4E7] pb-5 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Interviews</h1>
        <p className="text-sm text-[#52525B]">
          Practice role-specific screening, technical, and behavioral interview questions tailored to your CV.
        </p>
      </div>

      {interviewJobs.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-4">
          <MessageSquare className="w-6 h-6 text-[#71717A] mx-auto" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-[#18181B]">No active interviews yet</h2>
            <p className="text-sm text-[#52525B] max-w-md mx-auto">
              When an employer replies in Follow-Ups, click Move to Interviews to build a tailored interview prep guide.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoFollowUps}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
          >
            Open Follow-Ups
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="bg-white border border-[#E4E4E7] rounded-lg divide-y divide-[#E4E4E7]">
          {interviewJobs.map((job) => {
            const totalQ = job.interviewPrep?.questions.length || 0;
            const practicedQ = job.interviewPrep?.practicedIds?.length || 0;
            return (
              <div
                key={job.id}
                className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#F8F9FA]/60 transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold text-[#18181B] truncate">{job.title}</div>
                  <div className="text-xs text-[#52525B] flex items-center flex-wrap gap-x-2 gap-y-1">
                    <span className="font-medium text-[#18181B]">{job.company}</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize">{job.stage}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {totalQ > 0 ? `${practicedQ}/${totalQ} questions practiced` : 'Prep guide ready to generate'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenJob(job.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] whitespace-nowrap shrink-0"
                >
                  Open Interview Prep
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
