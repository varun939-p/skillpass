// The notification service's logger: JSON lines tagged with service "notification" and the current traceId.
// Import this everywhere in the service instead of using console.log.
import { createLogger } from '@skillpass/shared';

export const logger = createLogger('notification');
