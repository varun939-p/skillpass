// The notification service's auth: the shared JWT check bound to our JWT_SECRET (the same secret as workflow),
// so the state office's token from POST /auth/demo-login also works for tracing messages here.
import { createAuth } from '@skillpass/shared';
import { config } from './config';

export const { requireRole } = createAuth(config.JWT_SECRET);
