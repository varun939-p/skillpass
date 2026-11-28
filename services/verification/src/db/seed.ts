// Creates (or refreshes) the 2 demo partners from env settings, and prints their API keys for the demo.
// Upsert on the id, so it is safe to run on every startup and always matches the current env values.
import { config } from '../config';
import { logger } from '../logger';
import { hashApiKey } from '../services/partners';
import { db } from './client';
import { partners } from './schema';

const DEMO_PARTNERS = [
  { id: 'partner-acme', name: 'Acme Staffing', apiKey: config.ACME_API_KEY, webhookSecret: config.ACME_WEBHOOK_SECRET, limitPerMinute: 5000 },
  { id: 'partner-globex', name: 'Globex HR', apiKey: config.GLOBEX_API_KEY, webhookSecret: config.GLOBEX_WEBHOOK_SECRET, limitPerMinute: 100 },
];

export async function seedPartners(): Promise<void> {
  for (const partner of DEMO_PARTNERS) {
    const row = {
      name: partner.name,
      apiKeyHash: hashApiKey(partner.apiKey), // only the hash is stored
      webhookUrl: `${config.MOCK_PROVIDERS_URL}/partner-webhook/${partner.id}`,
      webhookSecret: partner.webhookSecret,
      limitPerMinute: partner.limitPerMinute,
    };
    await db.insert(partners).values({ id: partner.id, ...row }).onConflictDoUpdate({ target: partners.id, set: row });
    logger.info(
      { partnerId: partner.id, apiKey: partner.apiKey, limitPerMinute: partner.limitPerMinute },
      'demo partner (send the key as x-api-key to POST /partner/verify)',
    );
  }
}
