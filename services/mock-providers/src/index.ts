// Entry point of the mock-providers service: fakes outside systems so SkillPass can be demoed and tested.
// Fake WhatsApp + SMS providers (unreliable on purpose, with late delivery receipts) and a fake partner.
import { createProvidersApp } from './app';
import { config, settingsFromEnv } from './config';
import { logger } from './logger';

const settings = settingsFromEnv();

createProvidersApp(settings).listen(config.PORT, (err) => {
  if (err) {
    logger.fatal({ err }, 'could not start HTTP server');
    process.exit(1);
  }
  logger.info({ port: config.PORT, settings: { ...settings, receiptSecret: '***', partnerSecrets: '***' } }, 'mock-providers service listening');
});
