/**
 * Hosts whose server sends the wrong intermediate certificate, and the public one that it should send.
 *
 * A TLS server must send the certificates between its own and a root. When it sends the wrong one, a
 * browser can fetch the right one itself; Node does not, and the request fails with
 * `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. This module gives Node that one certificate, for that one host.
 *
 * What must stay true:
 * - **It adds no trust.** The certificate can only complete a chain. OpenSSL still needs a self-signed root
 *   that the runtime trusts already, and the host name and the dates are still checked. So nothing here sets
 *   `rejectUnauthorized`, `checkServerIdentity` or `allowPartialTrustChain`; with the last one an
 *   intermediate would count as a root.
 * - **The user's own trust settings hold.** The context starts as Node's default one (`createSecureContext`
 *   with no `ca`), so `NODE_EXTRA_CA_CERTS`, `--use-system-ca` and `--use-openssl-ca` apply. The `ca` option
 *   would replace that whole list. `addCACert` copies the store first, so no other context sees the addition.
 * - **Only the listed host.** The match is the exact host name. Any other host gets `undefined`, and the
 *   caller then does what it did before.
 * - **A useless certificate changes nothing.** Outside its dates it is left out, because OpenSSL looks in the
 *   store before it looks at what the server sent: an expired copy would hide a good one from a repaired
 *   server. Then, and when the context cannot be built, the host is asked without it, with one warning. Nothing here
 *   runs before the first request to a listed host, so nothing here can stop the start.
 *
 * Remove an entry when its host sends the right chain. Until then a repaired server also works with it.
 */

import { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { GLOBALSIGN_GCC_R46_OV_TLS_CA_2025 } from '../vendor/globalSignGccR46OvTlsCa2025.js';
import { logger } from './logger.js';

/** Host name (lower case, exact) to the PEM of the intermediate that its server fails to send. */
export const MISSING_INTERMEDIATES: ReadonlyMap<string, string> = new Map([
  // PAGASA's warning documents. Since its certificate of 2026-12-25 the server sends the intermediate of
  // the certificate before it (GlobalSign RSA OV SSL CA 2018). The index host sends the right one.
  ['src.panahon.gov.ph', GLOBALSIGN_GCC_R46_OV_TLS_CA_2025]
]);

/** The native half of a secure context, which `@types/node` leaves untyped. */
interface NativeContext {
  addCACert?: (pem: string) => void;
}

interface CompletedContext {
  context: tls.SecureContext;
  validFrom: number;
  validTo: number;
}

/** The PEMs whose dates have been warned about, once each. */
const datesWarned = new Set<string>();

/** One context for each PEM, built on first use; `null` for one that could not be built. */
const contexts = new Map<string, CompletedContext | null>();

function buildContext(host: string, pem: string): CompletedContext | null {
  try {
    const certificate = new X509Certificate(pem);
    const context = tls.createSecureContext();
    const native = context.context as NativeContext;
    if (typeof native.addCACert !== 'function') {
      throw new Error('this Node version cannot add a certificate to a context');
    }
    native.addCACert(pem);
    return {
      context,
      validFrom: Date.parse(certificate.validFrom),
      validTo: Date.parse(certificate.validTo)
    };
  } catch {
    logger.warn('Extra intermediate certificate is not usable; asking the host without it', { host });
    return null;
  }
}

/**
 * The TLS context for a listed host: Node's default trust plus the missing intermediate. `undefined` for
 * every other host, and when the certificate is outside its dates or cannot be used.
 */
export function completedContextFor(host: string, now: number = Date.now()): tls.SecureContext | undefined {
  const pem = MISSING_INTERMEDIATES.get(host);
  if (pem === undefined) {
    return undefined;
  }
  let built = contexts.get(pem);
  if (built === undefined) {
    built = buildContext(host, pem);
    contexts.set(pem, built);
  }
  if (built === null) {
    return undefined;
  }
  if (now >= built.validFrom && now <= built.validTo) {
    return built.context;
  }
  // The dates are read on every call, so a clock that is set right brings the certificate back.
  if (!datesWarned.has(pem)) {
    datesWarned.add(pem);
    logger.warn('Extra intermediate certificate is not usable outside its dates; asking the host without it', { host });
  }
  return undefined;
}
