import React from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { NON_REPORTABLE_ERROR_CODES } from '../constants';

interface DiagnosticActionsProps {
  errorMessage: string | null;
  lastErrorCode: string | null;
  diagnosticToast: boolean;
  diagnosticTruncated?: boolean;
  showP2PEnvSwitchHint?: boolean;
  p2pEnvHint?: {
    prefix: string;
    highlight: string;
    suffix: string;
  };
  onDismiss: () => void;
  onReportToGitHub: () => void;
  onCopyDiagnosticReport: () => void;
  labels: {
    reportIssueGithub: string;
    copyDiagnosticReport: string;
    reportCopiedToast: string;
    reportTruncatedToast?: string;
  };
}

export const DiagnosticActions: React.FC<DiagnosticActionsProps> = ({
  errorMessage,
  lastErrorCode,
  diagnosticToast,
  diagnosticTruncated,
  showP2PEnvSwitchHint = false,
  p2pEnvHint,
  onDismiss,
  onReportToGitHub,
  onCopyDiagnosticReport,
  labels
}) => {
  if (!errorMessage) return null;

  const isReportable = lastErrorCode !== 'ERR_AUDIT_REJECTED' && !NON_REPORTABLE_ERROR_CODES.has(lastErrorCode || '');
  const isNormalInfoNotice =
    lastErrorCode === 'ERR_ROOM_CLOSED' ||
    lastErrorCode === 'ERR_ROOM_IDLE_TIMEOUT' ||
    lastErrorCode === 'ERR_CONNECTION_REPLACED';

  return (
    <div
      data-testid={isNormalInfoNotice ? 'room-info-notice' : 'diagnostic-error-banner'}
      className={`mb-3 p-3 rounded-xl text-xs space-y-2 shadow-lg border ${
        isNormalInfoNotice
          ? 'bg-slate-800/90 border-slate-600/60 text-slate-200'
          : 'bg-red-500/10 border-red-500/30 text-red-400'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="leading-relaxed font-medium">{errorMessage}</span>
        <button
          onClick={onDismiss}
          className={`px-1 font-bold cursor-pointer ${
            isNormalInfoNotice ? 'text-slate-400 hover:text-slate-200' : 'text-red-400 hover:text-red-300'
          }`}
        >
          ✕
        </button>
      </div>

      {showP2PEnvSwitchHint && p2pEnvHint && (
        <div
          data-testid="p2p-env-switch-hint"
          className="p-2 rounded-lg bg-amber-950/70 border border-amber-500/50 text-[11px] text-amber-100 leading-relaxed"
        >
          <span>{p2pEnvHint.prefix}</span>
          <mark
            data-testid="p2p-highlight-switch-tag"
            className="mx-1 px-1.5 py-0.5 rounded bg-amber-400/25 text-amber-200 border border-amber-400/60 font-bold not-italic"
          >
            {p2pEnvHint.highlight}
          </mark>
          <span>{p2pEnvHint.suffix}</span>
        </div>
      )}

      {isReportable && (
        <>
          <div className="pt-1.5 border-t border-red-500/20 flex items-center gap-2">
            <button
              data-testid="diagnostic-report-github-btn"
              onClick={onReportToGitHub}
              className="flex-1 py-1.5 px-2 bg-red-950/60 hover:bg-red-900/60 text-red-200 border border-red-500/40 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-sm"
            >
              <ExternalLink className="w-3 h-3 text-red-300" />
              <span>{labels.reportIssueGithub}</span>
            </button>
            <button
              data-testid="diagnostic-copy-report-btn"
              onClick={onCopyDiagnosticReport}
              className="py-1.5 px-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-600 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer shadow-sm"
              title={labels.copyDiagnosticReport}
            >
              <Copy className="w-3 h-3 text-slate-400" />
              <span>{labels.copyDiagnosticReport}</span>
            </button>
          </div>

          {diagnosticToast && (
            <div className="text-[10px] text-emerald-400 bg-emerald-950/80 p-1.5 rounded border border-emerald-500/40 text-center animate-fade-in flex items-center justify-center gap-1 font-semibold">
              <Check className="w-3 h-3 text-emerald-400 flex-shrink-0" />
              <span>
                {diagnosticTruncated && labels.reportTruncatedToast
                  ? labels.reportTruncatedToast
                  : labels.reportCopiedToast}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
