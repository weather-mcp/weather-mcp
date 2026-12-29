/** The list of `src/utils/missingIntermediate.ts` and the certificate in it. No request is made. */
import { describe, expect, it, vi } from 'vitest';
import { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { MISSING_INTERMEDIATES, completedContextFor } from '../../src/utils/missingIntermediate.js';
import { GLOBALSIGN_GCC_R46_OV_TLS_CA_2025 } from '../../src/vendor/globalSignGccR46OvTlsCa2025.js';

const HOST = 'src.panahon.gov.ph';
const IN_FORCE = Date.UTC(2027, 0);

describe('the GlobalSign intermediate', () => {
  const certificate = new X509Certificate(GLOBALSIGN_GCC_R46_OV_TLS_CA_2025);

  it('is the certificate that its header describes', () => {
    expect(certificate.subject).toBe('C=BE\nO=GlobalSign nv-sa\nCN=GlobalSign GCC R46 OV TLS CA 2025');
    expect(certificate.serialNumber).toBe('84435890836F67394182CB9C9A5DC99F');
    expect(certificate.fingerprint256).toBe(
      'D1:60:E2:DE:4E:56:CB:10:B6:6C:1C:B0:AD:CB:79:CF:93:C7:8D:CD:9D:B3:0C:20:18:22:02:62:C0:40:63:F9'
    );
    expect(Date.parse(certificate.validFrom)).toBe(Date.UTC(2025, 8, 17, 2, 55, 56));
    expect(Date.parse(certificate.validTo)).toBe(Date.UTC(2029, 5, 23));
    expect(certificate.ca).toBe(true);
  });

  it("is signed by a root of Node's own list, and is not in that list", () => {
    const roots = tls.rootCertificates.map(pem => new X509Certificate(pem));
    const issuer = roots.find(root => certificate.checkIssued(root));
    expect(issuer?.subject).toContain('CN=GlobalSign Root R46');
    expect(certificate.verify(issuer!.publicKey)).toBe(true);
    expect(roots.some(root => root.fingerprint256 === certificate.fingerprint256)).toBe(false);
  });
});

describe('completedContextFor', () => {
  it('lists one host, which a feed reads', () => {
    expect([...MISSING_INTERMEDIATES.keys()]).toEqual([HOST]);
    expect(NATIONAL_CAP_FEEDS.ph?.allowedHosts).toContain(HOST);
  });

  it('gives one context for the host, and none for any other name', () => {
    const context = completedContextFor(HOST, IN_FORCE);
    expect(context).toBeDefined();
    expect(completedContextFor(HOST, IN_FORCE)).toBe(context);
    for (const other of ['publicalert.pagasa.dost.gov.ph', 'www.panahon.gov.ph', 'panahon.gov.ph', `a.${HOST}`, `${HOST}.org`]) {
      expect(completedContextFor(other, IN_FORCE)).toBeUndefined();
    }
  });

  it('gives none outside the dates of the certificate', () => {
    expect(completedContextFor(HOST, Date.UTC(2025, 8, 17, 2, 55, 55))).toBeUndefined();
    expect(completedContextFor(HOST, Date.UTC(2029, 5, 23, 0, 0, 1))).toBeUndefined();
  });

  it('warns once when a kept context passes its last date, and gives it again when the clock is set right', async () => {
    vi.resetModules();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnings = (): number => stderr.mock.calls.filter(([line]) => String(line).includes('outside its dates')).length;
    try {
      const fresh = await import('../../src/utils/missingIntermediate.js');
      const context = fresh.completedContextFor(HOST, IN_FORCE);
      expect(context).toBeDefined();
      expect(warnings()).toBe(0);
      expect(fresh.completedContextFor(HOST, Date.UTC(2030, 0))).toBeUndefined();
      expect(fresh.completedContextFor(HOST, Date.UTC(2030, 0))).toBeUndefined();
      expect(warnings()).toBe(1);
      expect(fresh.completedContextFor(HOST, IN_FORCE)).toBe(context);
    } finally {
      stderr.mockRestore();
    }
  });

  it('gives none, and does not throw, when the runtime cannot add a certificate', async () => {
    vi.resetModules();
    const spy = vi.spyOn(tls, 'createSecureContext').mockReturnValue({ context: {} });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const fresh = await import('../../src/utils/missingIntermediate.js');
      expect(fresh.completedContextFor(HOST, IN_FORCE)).toBeUndefined();
      expect(fresh.completedContextFor(HOST, IN_FORCE)).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      stderr.mockRestore();
    }
  });
});
