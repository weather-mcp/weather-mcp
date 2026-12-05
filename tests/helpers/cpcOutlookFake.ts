/**
 * A fake `CpcOutlookService` for the section and wiring tests.
 *
 * The real service answers a point with one `getOutlook` pull of four layers. The fake keeps
 * a per-layer mock, `getOutlookLayer`, that the tests count and inspect like the real
 * service's four sends, and builds `getOutlook` from it: a resolved layer becomes `{ layer }`,
 * a rejected one `{ error }`. A synchronous throw from the per-layer mock escapes `getOutlook`
 * synchronously, as a service fault would.
 */

import { vi, type Mock } from 'vitest';
import type { CpcOutlookLayerResult } from '../../src/services/cpcOutlook.js';
import {
  CPC_OUTLOOK_LAYERS,
  type CpcOutlookLayer,
  type CpcOutlookVariableId,
  type CpcOutlookWindowId
} from '../../src/utils/cpcOutlook.js';

export type GetOutlookLayer = (
  window: CpcOutlookWindowId,
  variable: CpcOutlookVariableId,
  latitude: number,
  longitude: number
) => Promise<CpcOutlookLayer>;

export interface CpcOutlookFake {
  getOutlookLayer: Mock<GetOutlookLayer>;
  getOutlook: (latitude: number, longitude: number) => Promise<readonly CpcOutlookLayerResult[]>;
}

export function cpcOutlookFake(layer: GetOutlookLayer): CpcOutlookFake {
  const getOutlookLayer = vi.fn<GetOutlookLayer>(layer);
  const getOutlook = (latitude: number, longitude: number): Promise<readonly CpcOutlookLayerResult[]> => {
    const pending = CPC_OUTLOOK_LAYERS.map(({ window, variable }) =>
      getOutlookLayer(window, variable, latitude, longitude)
    );
    return Promise.allSettled(pending).then((settled) =>
      settled.map((outcome, index): CpcOutlookLayerResult => {
        const { window, variable } = CPC_OUTLOOK_LAYERS[index];
        return outcome.status === 'fulfilled'
          ? { window, variable, layer: outcome.value }
          : { window, variable, error: outcome.reason };
      })
    );
  };
  return { getOutlookLayer, getOutlook };
}
