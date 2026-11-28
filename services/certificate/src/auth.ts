// The certificate service's auth: the shared JWT check bound to our JWT_SECRET (the same secret as workflow),
// so a state user's token from POST /auth/demo-login on the workflow service works here too.
import { createAuth } from '@skillpass/shared';
import { config } from './config';

export { currentUser } from '@skillpass/shared';
export const { requireRole } = createAuth(config.JWT_SECRET);
