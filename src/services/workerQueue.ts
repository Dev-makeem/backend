import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { pendingCleanup, resources } from "../db/schema.js";

// Durable job queue for background work, backed by Postgres so jobs survive
// restarts. The retry worker (src/workers/retryPendingWorker.ts) drains both.

export type ThumbnailEnqueueResult =
  | { status: "queued" }
  | { status: "skipped"; reason: "resource_missing" };

/**
 * Queue a storage object for deletion after an inline delete failed (#87).
 */
export async function enqueueStorageCleanup(job: {
  resourceId: string;
  storagePath: string;
}): Promise<void> {
  await db.insert(pendingCleanup).values({
    resourceId: job.resourceId,
    storagePath: job.storagePath,
  });
}

/**
 * Mark an image resource as awaiting thumbnail generation (#89).
 * Updates only the thumbnailStatus by resourceId. The worker re-reads the
 * original from storage, so temporary buffers and filenames are not needed.
 */
export async function enqueueThumbnailJob(resourceId: string): Promise<ThumbnailEnqueueResult> {
  const updated = await db
    .update(resources)
    .set({ thumbnailStatus: "pending" })
    .where(eq(resources.id, resourceId))
    .returning({ id: resources.id });

  return updated.length > 0
    ? { status: "queued" }
    : { status: "skipped", reason: "resource_missing" };
}
