import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary, reportUiError } from "@/components/ui/error-boundary";
import "./index.css";

// Errors outside rendering (event handlers, promises) don't reach the error boundary.
window.addEventListener("error", (e) => reportUiError(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => reportUiError(e.reason));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary fullScreen>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
