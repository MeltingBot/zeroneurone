import { Component, useState, type ReactNode, type ErrorInfo } from 'react';
import { AlertTriangle, RefreshCw, Home, Copy, Check } from 'lucide-react';
import { Button } from './Button';
import { appPath } from '../../utils/basePath';
import i18n from '../../i18n';

// A class component: no hook, the i18n instance is read directly
const t = (key: string, options?: Record<string, unknown>) => i18n.t(`common:errorBoundary.${key}`, options);

/** What a fallback gets to tell where the error came from. */
export interface ErrorReport {
  error: Error | null;
  componentStack: string | null;
  scope?: string;
}

/** Plain-text report: version, scope, message, stack and component stack. */
function formatErrorReport({ error, componentStack, scope }: ErrorReport): string {
  const lines = [
    `ZeroNeurone ${__APP_VERSION__}`,
    `${new Date().toISOString()} ${window.location.pathname}`,
  ];
  if (scope) lines.push(`Scope: ${scope}`);
  lines.push(`${error?.name ?? 'Error'}: ${error?.message || 'Unknown error'}`);
  if (error?.stack) lines.push('', error.stack.trim());
  if (componentStack) lines.push('', 'Component stack:', componentStack.trim());
  return lines.join('\n');
}

/** Collapsible "Détails techniques" with a copy button, shown in every build. */
export function ErrorDetails(report: ErrorReport) {
  const [copied, setCopied] = useState(false);
  const text = formatErrorReport(report);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <details className="w-full mb-4 text-left">
      <summary className="text-xs text-text-tertiary cursor-pointer hover:text-text-secondary">
        {t('details')}
      </summary>
      <p className="mt-2 text-xs text-text-primary break-words">
        {report.error?.message || 'Unknown error'}
      </p>
      <pre className="mt-2 p-2 bg-bg-tertiary rounded text-[10px] leading-snug text-text-secondary overflow-auto max-h-48 whitespace-pre select-text">
        {text}
      </pre>
      <button
        type="button"
        onClick={copy}
        className="mt-1 inline-flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
        {copied ? t('copied') : t('copy')}
      </button>
    </details>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Fallback UI to show on error: a node, or a function given the error report. If not provided, uses default error UI */
  fallback?: ReactNode | ((report: ErrorReport) => ReactNode);
  /** Called when an error is caught */
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  /** Scope name for error reporting (e.g., "Canvas", "Timeline") */
  scope?: string;
  /** Show home button to navigate back */
  showHomeButton?: boolean;
  /** Compact mode for smaller sections */
  compact?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null, componentStack: null };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Log error to console with component stack
    console.error(
      `[ErrorBoundary${this.props.scope ? `:${this.props.scope}` : ''}] Uncaught error:`,
      error,
      errorInfo.componentStack
    );

    this.setState({ componentStack: errorInfo.componentStack ?? null });
    this.props.onError?.(error, errorInfo);
  }

  handleReload = () => {
    // Reset error state and try to re-render children
    this.setState({ hasError: false, error: null, componentStack: null });
  };

  handleFullReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = appPath('/');
  };

  render() {
    if (this.state.hasError) {
      const { scope, showHomeButton, compact, fallback } = this.props;
      const report: ErrorReport = { error: this.state.error, componentStack: this.state.componentStack, scope };
      if (typeof fallback === 'function') return fallback(report);
      if (fallback) return fallback;

      // Default error UI

      if (compact) {
        return (
          <div className="flex items-center justify-center p-4 bg-bg-secondary border border-border-default rounded">
            <div className="flex items-center gap-3 text-text-secondary">
              <AlertTriangle size={16} className="text-error shrink-0" />
              <span className="text-sm">
                {scope ? t('titleIn', { scope }) : t('title')}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={this.handleReload}
                className="ml-2"
              >
                <RefreshCw size={14} className="mr-1" />
                {t('retry')}
              </Button>
            </div>
          </div>
        );
      }

      return (
        <div className="flex flex-col items-center justify-center min-h-[300px] p-8 bg-bg-secondary">
          <div className="flex flex-col items-center text-center max-w-md">
            <div className="w-12 h-12 flex items-center justify-center rounded-full bg-error/10 mb-4">
              <AlertTriangle size={24} className="text-error" />
            </div>

            <h2 className="text-sm font-semibold text-text-primary mb-1">
              {scope ? t('titleIn', { scope }) : t('title')}
            </h2>

            <p className="text-xs text-text-secondary mb-4">
              {t('message')}
            </p>

            <ErrorDetails {...report} />

            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={this.handleReload}
              >
                <RefreshCw size={14} className="mr-1.5" />
                {t('retry')}
              </Button>

              <Button
                variant="ghost"
                size="sm"
                onClick={this.handleFullReload}
              >
                {t('reload')}
              </Button>

              {showHomeButton && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={this.handleGoHome}
                >
                  <Home size={14} className="mr-1.5" />
                  {t('home')}
                </Button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
