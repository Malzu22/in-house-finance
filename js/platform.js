// Where the app is running: inside a Claude artifact (with Claude's capabilities), or as a normal website.
export const inArtifact = typeof window.claude?.use === 'function';

const cache = {};
// Resolve a capability namespace, or null when this view can't run it.
export function cap(name) {
  if (!inArtifact) return Promise.resolve(null);
  if (!cache[name]) cache[name] = window.claude.use(name).catch(() => null);
  return cache[name];
}

// Desktop app window (installed "PC app"): has a real print dialog.
export async function desktopWindow() {
  const d = await cap('desktop');
  return d?.window || null;
}

// Claude's answer as JSON, with friendly errors.
const SAMPLE_MSG = {
  not_granted: 'Claude was not allowed for this page. Allow it from the artifact menu to use this feature.',
  sampling_disabled: 'Claude is not available on this account.',
  rate_limited: 'Claude is busy or your usage limit was reached — try again in a few minutes.',
  images_unavailable: 'This view cannot send images to Claude.',
  image_rejected: 'Claude could not open that file — try a clearer scan or a PDF.',
  invalid_json: 'Claude\'s answer could not be read — try again.',
  refused: 'Claude would not read this document.',
  prompt_too_large: 'The document is too long to read at once.',
  session_expired: 'Your Claude session expired — sign in again.',
};
export async function askClaudeJSON(prompt, opts = {}) {
  const sample = await cap('sample');
  if (!sample) throw new Error('Claude is not available in this view.');
  try { return await sample.json(prompt, opts); }
  catch (e) { const err = new Error(SAMPLE_MSG[e?.code] || 'Claude could not finish — try again.'); err.code = e?.code; throw err; }
}
export async function claudeImageLimit() {
  const sample = await cap('sample');
  if (!sample) return 0;
  const l = await sample.limits().catch(() => null);
  return l?.images?.maxCount || 0;
}
