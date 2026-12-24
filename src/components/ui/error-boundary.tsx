import { Component, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

import { ipc } from "@/lib/ipc";
import { Button } from "@/components/ui/button";

/** Record an interface error in the problem log. Reporting must never cause another error. */
export function reportUiError(error: unknown, where?: string | null): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  try {
    void Promise.resolve(ipc.logUiError([detail, where].filter(Boolean).join("\n"))).catch(
      () => {},
    );
  } catch {
    // Outside Tauri there is no log.
  }
}

type Props = {
  children: ReactNode;
  /** The whole window rather than one section, so the message fills the screen. */
  fullScreen?: boolean;
};
type State = { error: unknown; failed: boolean; logFile: string | null };

/**
 * Shows a message when something inside it fails to render, instead of a blank window. Each section
 * has its own, so the rest of the app stays usable.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, failed: false, logFile: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    reportUiError(error, info.componentStack);
    try {
      void Promise.resolve(ipc.logFile()).then(
        (logFile) => this.setState({ logFile: logFile ?? null }),
        () => {},
      );
    } catch {
      // Outside Tauri there is no log.
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { error, logFile } = this.state;
    return (
      <div
        role="alert"
        className={
          this.props.fullScreen
            ? "flex min-h-screen items-center justify-center bg-background p-6 text-foreground"
            : undefined
        }
      >
        <div className="mx-auto max-w-xl space-y-4 rounded-xl border bg-card p-6 text-card-foreground">
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />
            <div className="space-y-1">
              <h1 className="font-semibold">This screen couldn&apos;t be shown</h1>
              <p className="text-sm text-muted-foreground">
                Everything you&apos;ve saved is still there. Reload to carry on. If it keeps
                happening, please report it with the details below.
              </p>
            </div>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 font-mono text-xs break-words">
            {error instanceof Error ? error.message : String(error)}
          </p>
          {logFile && (
            <p className="text-xs text-muted-foreground">
              More detail is in the log: <span className="font-mono break-all">{logFile}</span>
            </p>
          )}
          <Button onClick={() => window.location.reload()}>Reload RMB</Button>
        </div>
      </div>
    );
  }
}
