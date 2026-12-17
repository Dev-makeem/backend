/**
 * Shared type extensions for Express Request objects.
 * Used by authentication and audit middleware to share publisher identity.
 */

import "express";

declare global {
  namespace Express {
    interface Request {
      /**
       * Publisher identity extracted during authentication.
       * Set by authentication middleware (e.g., requestSignatureAuth).
       * Null when authentication failed or was not performed.
       */
      publisherId: string | null;
    }
  }
}