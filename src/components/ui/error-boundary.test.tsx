import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const ipc = vi.hoisted(() => ({
  logUiError: vi.fn(async () => undefined),
  logFile: vi.fn(async () => "/logs/rmb.log"),
}));
vi.mock("@/lib/ipc", () => ({ ipc }));

import { ErrorBoundary } from "@/components/ui/error-boundary";
import { expectNoA11yViolations } from "../../../test/axe";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Broken(): never {
  throw new Error("quantity is not a number");
}

describe("ErrorBoundary", () => {
  it("explains a failure, logs it and leaves its neighbours alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <>
        <nav aria-label="Primary">Navigation</nav>
        <ErrorBoundary>
          <Broken />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Everything you've saved is still there");
    expect(screen.getByText("quantity is not a number")).toBeInTheDocument();
    expect(await screen.findByText("/logs/rmb.log")).toBeInTheDocument();
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(ipc.logUiError).toHaveBeenCalledWith(
      expect.stringContaining("quantity is not a number"),
    );
    await expectNoA11yViolations(container);
  });

  it("still explains the failure when the log can't be written", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    ipc.logUiError.mockRejectedValueOnce(new Error("no backend"));
    ipc.logFile.mockRejectedValueOnce(new Error("no backend"));
    render(
      <ErrorBoundary fullScreen>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("button", { name: "Reload RMB" })).toBeInTheDocument();
  });
});
