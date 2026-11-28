// The knobs that make the fake providers behave like real, unreliable ones. index.ts fills them from env;
// tests build their own object and change it while running (e.g. switch WhatsApp off mid-test).
export interface ChannelSettings {
  failRate: number; // 0..1 chance a send is refused with HTTP 500 (nothing is sent)
  undeliveredRate: number; // 0..1 chance an accepted message's receipt says "undelivered"
  offline: boolean; // true = every request gets HTTP 503
}

export interface MockSettings {
  whatsapp: ChannelSettings;
  sms: ChannelSettings;
  timeoutRate: number; // 0..1 chance a send is ACCEPTED but answered only after hangMs (the caller has given up)
  hangMs: number; // longer than the caller's timeout
  delayMinMs: number; // normal answer delay range
  delayMaxMs: number;
  receiptDelayMinMs: number; // the delivery receipt comes this much later (real providers: seconds)
  receiptDelayMaxMs: number;
  receiptRetryMs: number; // wait between receipt retries when the notification service does not answer 2xx
  receiptUrl: string; // the notification service's POST /webhooks/delivery
  receiptSecret: string; // shared secret sent in the x-provider-secret header
  partnerSecrets: Record<string, string>; // partner id -> webhook secret (verification signs with these)
  partnerOnline: boolean;
}
