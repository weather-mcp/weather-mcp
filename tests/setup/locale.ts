/**
 * Offline tests print US English dates in every language of the computer, as the server does.
 *
 * Loaded by the `unit` and `integration` projects after `clean-env.ts`, never by `live`. Most unit
 * tests call a handler and not the server, so the import in `src/server/weatherServer.ts` does not
 * reach them. A plain `import` of the source module: Luxon ships two builds, and `require` would set
 * the other one. This is the one import from `src/` that a setup file may have.
 */
import '../../src/config/locale.js';
