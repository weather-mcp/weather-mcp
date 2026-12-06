// NWS alert messageType -> a short label (pure; no I/O, no imports).
//
// G77: NWS re-issues a cancelled alert under the same event name, so the event
// name cannot say whether an alert is live. messageType is the field that does;
// response and urgency do not (29 of 200 live cancellations on 2026-12-05
// carried response: Monitor). Only the exact CAP strings count; anything else
// has no label.

export type NwsMessageTypeLabel = 'cancel' | 'update';

export function nwsMessageTypeLabel(messageType: unknown): NwsMessageTypeLabel | undefined {
  if (messageType === 'Cancel') return 'cancel';
  if (messageType === 'Update') return 'update';
  return undefined;
}
