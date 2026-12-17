import type { Request, Response, NextFunction } from "express";
import { httpErrorsTotal, httpRequestDuration } from "../lib/metrics.js";

/** Counter for aborted requests (closed before finish). */
let abortCount = 0;

export function requestDurationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = Date.now();
  const method = req.method;
  
  // Use the matched route pattern (e.g. /resources/:id) to keep label
  // cardinality bounded; unmatched paths collapse into a single bucket.
  const route = (req.route?.path as string | undefined) ?? "unmatched";
  
  // Include the router mount pattern to distinguish routers with the same relative path.
  // This captures the base path where the router was mounted.
  const mountPattern = req.baseUrl || "root";
  const fullRoute = mountPattern === "root" ? route : `${mountPattern}${route}`;

  // Guard to ensure we only record once, even if both finish and close fire
  let recorded = false;

  const recordDuration = (outcome: "finish" | "close"): void => {
    if (recorded) return;
    recorded = true;

    const labels = {
      method,
      route: fullRoute,
      status_code: outcome === "finish" ? String(res.statusCode) : "aborted",
    };
    
    // Use observe() for histograms (duration in seconds)
    httpRequestDuration.observe(labels, (Date.now() - started) / 1000);
    
    if (outcome === "finish" && res.statusCode >= 400) {
      httpErrorsTotal.inc(labels);
    } else if (outcome === "close") {
      abortCount++;
    }
  };

  // Handle normal successful completion
  res.on("finish", () => recordDuration("finish"));

  // Handle premature close (e.g., client disconnected)
  res.on("close", () => recordDuration("close"));

  next();
}
