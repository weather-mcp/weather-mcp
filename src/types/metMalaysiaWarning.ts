/**
 * One row of MET Malaysia's warning list on data.gov.my (`/weather/warning/`), as published. The answer is a bare JSON
 * array of these. Every field is optional and `unknown`, because nothing but the reader says what a value is.
 * Seen 2026-12-29: no severity, identifier, area, drawing, status or reference exists.
 */
export interface MetMalaysiaWarningRow {
  warning_issue?: unknown;
  valid_from?: unknown;
  valid_to?: unknown;
  heading_en?: unknown;
  heading_bm?: unknown;
  text_en?: unknown;
  text_bm?: unknown;
  instruction_en?: unknown;
  instruction_bm?: unknown;
}

/** The `warning_issue` object of a row. */
export interface MetMalaysiaWarningIssue {
  issued?: unknown;
  title_en?: unknown;
  title_bm?: unknown;
}
