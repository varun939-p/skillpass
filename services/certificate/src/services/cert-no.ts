// Makes certificate numbers like "SP-7KQ2M6XA4B": "SP-" + 10 random base32 characters from crypto.
// 32^10 ≈ 10^15 possible numbers, so nobody can guess one or scan through them.
import { randomBytes } from 'node:crypto';
import { CERT_NO_PATTERN } from '@skillpass/shared';

export { CERT_NO_PATTERN }; // the format lives in the shared contract, so verification can check it too

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newCertNo(): string {
  // 256 is a multiple of 32, so `byte % 32` picks every character equally often.
  return 'SP-' + Array.from(randomBytes(10), (byte) => BASE32[byte % 32]).join('');
}
