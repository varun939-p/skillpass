// Workflow's auth: the shared JWT helpers bound to our JWT_SECRET, plus the batch access rule.
// Routes import requireRole/currentUser from here; the token logic itself lives in @skillpass/shared.
import { createAuth, HttpError, type AuthUser } from '@skillpass/shared';
import { config } from './config';

export { ANY_ROLE, currentUser, type AuthUser } from '@skillpass/shared';
export const { signToken, requireRole } = createAuth(config.JWT_SECRET);

/** Centre users: only their centre's batches. District officers: only their district. State: everything. */
export function assertCanAccessBatch(user: AuthUser, batch: { centreId: string; district: string }): void {
  if (user.role === 'centre' && batch.centreId !== user.centreId) {
    throw new HttpError(403, 'This batch belongs to another centre');
  }
  if (user.role === 'district_officer' && batch.district !== user.district) {
    throw new HttpError(403, 'This batch belongs to another district');
  }
}
