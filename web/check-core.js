// The checking side of a disclosure, kept apart so the page reads plainly.
import { generateRecipientKeys, newDisclosureRequest, recipientKeysFromSecret, verifyDisclosure } from 'stellar-confidential-token-sdk';
import { client, prover, pinnedKey, store, fmt, short, txLink } from './core.js';

export { store, fmt, short, txLink };
export const generateKeys = generateRecipientKeys;
export const newRequest = newDisclosureRequest;

/** Check a proof against each open request until one fits. Throws the last reason when none does. */
export async function checkBundle(bundle, requests) {
  if (!['disclose_recipient', 'disclose_sender'].includes(bundle?.circuitId) || !bundle.proof || !bundle.refE) throw new Error('That does not look like a Vellum proof.');
  let last = null;
  for (const r of requests) {
    try {
      const verified = await verifyDisclosure({
        client, bundle, request: r.request, keys: recipientKeysFromSecret(r.secret),
        prover: await prover(bundle.circuitId), pinnedVk: await pinnedKey(bundle.circuitId),
      });
      return { ...verified, request: r.request, label: r.label };
    } catch (e) { last = e; }
  }
  const stage = last?.stage;
  if (stage === 'resolve-event') {
    const { oldestLedger } = await client.server.getHealth(); // fails here when it was the network that did not answer
    if (Number(bundle.refE.ledger) < oldestLedger) throw new Error('The payment this proof points to is older than the seven days of history the network keeps, so it can no longer be checked.');
    throw new Error('The payment this proof points to was not found on chain.');
  }
  if (stage === 'verify-proof' || stage === 'decrypt') throw new Error('The proof does not hold for any open request in this browser. It may answer a request made elsewhere, or it was changed.');
  throw last || new Error('The proof could not be checked.');
}
