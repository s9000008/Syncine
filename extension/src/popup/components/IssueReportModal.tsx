import React, { useState, useEffect } from 'react';
import { Check, Copy, ExternalLink, Globe, MessageSquarePlus, X } from 'lucide-react';
import { ReportCategory } from '../../types/protocol';
import { TranslationSchema } from '../../locales/schema';

interface IssueReportModalProps {
  isOpen: boolean;
  initialCategory: ReportCategory;
  hostname: string;
  platformId: string;
  isSupportedSite: boolean;
  onClose: () => void;
  onSubmitToGitHub: (params: { category: ReportCategory; userSummary: string }) => void;
  onCopyReportOnly: (params: { category: ReportCategory; userSummary: string }) => void;
  toastState: { visible: boolean; truncated: boolean };
  t: TranslationSchema;
}

const CATEGORY_ORDER: ReportCategory[] = ['PLATFORM_COMPAT', 'SYNC_BEHAVIOR', 'P2P_CONNECTION'];

export const IssueReportModal: React.FC<IssueReportModalProps> = ({
  isOpen,
  initialCategory,
  hostname,
  platformId,
  onClose,
  onSubmitToGitHub,
  onCopyReportOnly,
  toastState,
  t
}) => {
  const [selectedCategory, setSelectedCategory] = useState<ReportCategory>(initialCategory);
  const [userSummary, setUserSummary] = useState<string>('');

  useEffect(() => {
    if (isOpen) {
      setSelectedCategory(initialCategory);
    }
  }, [isOpen, initialCategory]);

  if (!isOpen) return null;

  const reporterText = t.roomUi.issueReporter;

  return (
    <div
      data-testid="issue-report-modal"
      className="mb-3 p-3 rounded-xl bg-slate-950/95 border border-emerald-500/40 shadow-2xl space-y-2.5 text-xs animate-fade-in"
    >
      <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="min-w-0">
          <h3 className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
            <MessageSquarePlus className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
            <span className="truncate">{reporterText.modalTitle}</span>
          </h3>
          <p className="text-[10px] text-slate-400 mt-0.5 leading-snug">{reporterText.modalSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          data-testid="issue-report-close-btn"
          aria-label={reporterText.cancelBtn}
          className="text-slate-400 hover:text-slate-200 p-0.5 rounded cursor-pointer flex-shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="space-y-1.5">
        {CATEGORY_ORDER.map((cat) => {
          const isSelected = selectedCategory === cat;
          const catInfo = reporterText.categories[cat];
          return (
            <button
              key={cat}
              type="button"
              data-testid={`issue-cat-${cat}`}
              onClick={() => setSelectedCategory(cat)}
              className={`w-full text-left p-2 rounded-lg border transition cursor-pointer flex items-start gap-2 ${
                isSelected
                  ? 'bg-emerald-950/60 border-emerald-500/70 text-emerald-200 shadow-sm'
                  : 'bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <span
                className={`mt-0.5 w-3 h-3 rounded-full border flex items-center justify-center flex-shrink-0 ${
                  isSelected ? 'border-emerald-400 bg-emerald-500/30' : 'border-slate-600'
                }`}
              >
                {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-emerald-300" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold leading-tight">{catInfo.title}</div>
                <div className="text-[10px] text-slate-400 leading-snug mt-0.5">{catInfo.desc}</div>
              </div>
            </button>
          );
        })}
      </div>

      {hostname && hostname !== 'unknown' && (
        <div
          data-testid="issue-target-domain"
          className="px-2 py-1 rounded bg-slate-900/90 border border-slate-800 text-[10px] text-slate-300 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-1 text-slate-400">
            <Globe className="w-3 h-3 text-emerald-400 flex-shrink-0" />
            <span>{reporterText.targetDomainLabel}</span>
          </span>
          <span className="font-mono text-emerald-300 truncate">
            {hostname} {platformId && platformId !== 'unknown' ? `(${platformId})` : ''}
          </span>
        </div>
      )}

      <div className="space-y-1">
        <label className="block text-[10px] text-slate-400 font-medium">{reporterText.summaryLabel}</label>
        <input
          type="text"
          maxLength={200}
          value={userSummary}
          onChange={(e) => setUserSummary(e.target.value)}
          placeholder={reporterText.summaryPlaceholder}
          data-testid="issue-summary-input"
          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500"
        />
      </div>

      <div className="flex items-center gap-1.5 pt-1">
        <button
          type="button"
          data-testid="issue-submit-github-btn"
          onClick={() => onSubmitToGitHub({ category: selectedCategory, userSummary })}
          className="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
        >
          <ExternalLink className="w-3 h-3" />
          <span className="truncate">{reporterText.submitGithubBtn}</span>
        </button>
        <button
          type="button"
          data-testid="issue-copy-only-btn"
          onClick={() => onCopyReportOnly({ category: selectedCategory, userSummary })}
          className="py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-medium flex items-center justify-center gap-1 transition cursor-pointer flex-shrink-0"
          title={reporterText.copyOnlyBtn}
        >
          <Copy className="w-3 h-3 text-slate-400" />
          <span>{reporterText.copyOnlyBtn}</span>
        </button>
      </div>

      {toastState.visible && (
        <div
          data-testid="issue-report-toast"
          className="text-[10px] text-emerald-300 bg-emerald-950/80 p-1.5 rounded border border-emerald-500/40 text-center flex items-center justify-center gap-1 font-medium leading-snug"
        >
          <Check className="w-3 h-3 text-emerald-400 flex-shrink-0" />
          <span>{toastState.truncated ? t.roomUi.reportTruncatedToast : t.roomUi.reportCopiedToast}</span>
        </div>
      )}
    </div>
  );
};
