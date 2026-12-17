import type { Request, Response, NextFunction } from "express";
import { getLogger } from "../lib/logger.js";

/** Counter for aborted requests (closed before finish). */
let abortCount = 0;

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function auditLogMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!MUTATING.has(req.method)) return next();
  
  const log = getLogger();
  const started = Date.now();

  // Guard to ensure we only emit exactly one event per mutation
  let logged = false;

  const emitAuditEvent = (outcome: "finish" | "close"): void => {
    if (logged) return;
    logged = true;

    const statusCode = outcome === "finish" ? res.statusCode : 0;
    const outcomeLabel = outcome === "finish" ? "completed" : "aborted";

    log.info({
      event: "audit",
      method: req.method,
      path: req.path,
      statusCode,
      outcome: outcomeLabel,
      durationMs: Date.now() - started,
      publisherId: req.publisherId,
      ip: req.ip,
    });

    if (outcome === "close") {
      abortCount++;
    }
  };

  // Handle normal completion
  res.on("finish", () => emitAuditEvent("finish"));

  // Handle premature close (e.g., client disconnected)
  res.on("close", () => emitAuditEvent("close"));

  next();
}