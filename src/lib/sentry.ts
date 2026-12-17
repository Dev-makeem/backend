import * as Sentry from "@sentry/node";
import { config } from "../config.js";
import { sanitizeEvent } from "./sentrySanitizer.js";

export function initSentry(): void {
  if (!config.SENTRY_DSN) return;

  Sentry.init({
    dsn: config.SENTRY_DSN,
    environment: config.NODE_ENV,
    tracesSampleRate: config.NODE_ENV === "production" ? 0.2 : 1.0,
    beforeSend: (event) => sanitizeEvent(event),
    // Transactions carry the same request fields but bypass beforeSend.
    beforeSendTransaction: (event) => sanitizeEvent(event),
  });
}

export function captureServerException(err: unknown): void {
  Sentry.captureException(err);
}
