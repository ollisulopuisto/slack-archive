/**
 * Render the static pages with React's production build.
 *
 * Every page is made with react-dom/server, and its development build checks
 * each element and prop it renders and collects the warnings - on a 36,000
 * message archive that is a third of the time the pages take, spent on output
 * a CLI never shows anyone.
 *
 * This module must be imported before React is, which is why it sits above it
 * in the entry: a module's imports are evaluated in the order they are written.
 */
process.env.NODE_ENV ||= "production";

// A module, not a script: the import is what makes this file run at all, and
// without an export of its own TypeScript reads it as a global script and
// refuses the import ("has no import/export, so it is not a module").
export {};
