// The workflow service's logger: JSON lines tagged with service "workflow" and the current traceId.
// Import this everywhere in the service instead of using console.log.
import { createLogger } from '@skillpass/shared';

export const logger = createLogger('workflow');
