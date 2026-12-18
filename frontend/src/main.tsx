import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./lib/i18n";
import { installSyncWakeup } from "./lib/sync";
import "./styles.css";

// Phase 6 (D27): online / visibility / backoff-timer wake-ups for the outbox.
installSyncWakeup();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
