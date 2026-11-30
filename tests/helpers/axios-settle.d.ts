/**
 * Ambient declaration for axios's unsafe subpath export, which ships no types.
 * Checked against axios 1.21.0 (`npm ls axios`). Typed to the one call shape its two
 * importers use: tests/helpers/stubAdapter.ts and tests/unit/service-status-probes.test.ts.
 */
declare module 'axios/unsafe/core/settle.js' {
  import type { AxiosResponse } from 'axios';

  export default function settle(
    resolve: (value: AxiosResponse) => void,
    reject: (reason?: unknown) => void,
    response: AxiosResponse
  ): void;
}
