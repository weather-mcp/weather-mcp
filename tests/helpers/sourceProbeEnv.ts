/** Every name that axios and the tunnel agent read. They apply to loopback requests too. */
export const PROXY_VARS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
] as const;

/**
 * Clears the proxy variables, so that a proxy in the developer's shell cannot take a loopback
 * request. Returns the function that puts them back.
 */
export function clearProxyEnv(): () => void {
  const saved = PROXY_VARS.map(name => [name, process.env[name]] as const);
  for (const name of PROXY_VARS) delete process.env[name];
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}
