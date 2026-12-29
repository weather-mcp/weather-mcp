/**
 * Certificate chains made with `openssl` when a test starts, in a directory of the caller. No private key
 * is ever committed.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TestCertificate {
  readonly name: string;
  readonly certificate: string;
  readonly key: string;
  /** Path of the PEM certificate. */
  readonly path: string;
}

/** One certificate, signed by `issuer` or by itself. `hosts` makes it a server's; without it, it is a CA. */
export function makeCertificate(
  dir: string,
  name: string,
  issuer?: TestCertificate,
  hosts?: readonly string[]
): TestCertificate {
  const file = (ending: string): string => join(dir, `${name}.${ending}`);
  const openssl = (...args: string[]): void => {
    execFileSync('openssl', args, { stdio: 'pipe' });
  };
  openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', file('key'));
  openssl('req', '-new', '-key', file('key'), '-subj', `/CN=${name}`, '-out', file('csr'));
  writeFileSync(
    file('ext'),
    hosts
      ? `basicConstraints=critical,CA:FALSE\nsubjectAltName=${hosts.map(host => `DNS:${host}`).join(',')}\n`
      : 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n'
  );
  openssl(
    'x509', '-req', '-in', file('csr'), '-days', '30', '-sha256', '-extfile', file('ext'), '-out', file('crt'),
    ...(issuer
      ? ['-CA', issuer.path, '-CAkey', join(dir, `${issuer.name}.key`), '-CAcreateserial']
      : ['-signkey', file('key')])
  );
  return {
    name,
    certificate: readFileSync(file('crt'), 'utf8'),
    key: readFileSync(file('key'), 'utf8'),
    path: file('crt')
  };
}
