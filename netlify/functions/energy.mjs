// Home energy tool: sign-in gate and relay.
// Nothing under /tools/energy is served without a signed-in, invited Netlify Identity user.
// The simulator runs elsewhere; this function is the only thing that holds its key.
//
// Netlify environment variables (set in the Netlify UI, never in this repository):
//   ENERGY_TOOL_URL   e.g. https://<machine>.<tailnet>.ts.net:10000
//   ENERGY_TOOL_KEY   the RETOOL_KEY value from the server

const PREFIX = '/tools/energy';
const MAX_BODY = 20000;        // bytes; the simulator enforces the same cap
const WIDGET = '<script src="https://identity.netlify.com/v1/netlify-identity-widget.js"></script>';
const COOKIE = `document.cookie='nf_jwt='+t+'; Path=${PREFIX}; Max-Age=3600; SameSite=Strict'+(location.protocol==='https:'?'; Secure':'')`;

// Netlify reads this without running the file, so the addresses must be written out.
export const config = { path: ['/tools/energy', '/tools/energy/*'] };

// Tolerates paste artifacts in any combination: spaces, quotes and a leading "NAME=" (RETOOL_KEY=, ENERGY_TOOL_KEY=, any variable name).
// Each pass trims, then strips one layer of outer quotes or one prefix, until nothing changes.
// Every change shortens the text, so this always ends, however deeply the key is wrapped.
function cleanKey(raw) {
  let value = String(raw || '');
  for (;;) {
    const next = value.trim().replace(/^[A-Za-z_][A-Za-z0-9_]*\s*=/, '').replace(/^(["'])(.*)\1$/s, '$2');
    if (next === value) return value;
    value = next;
  }
}

const reply = (status, body, type = 'application/json') =>
  new Response(typeof body === 'string' || body instanceof ArrayBuffer ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });

function token(request) {
  const header = request.headers.get('authorization') || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  return (request.headers.get('cookie') || '').match(/(?:^|;\s*)nf_jwt=([^;]+)/)?.[1];
}

// Returns the signed-in user's record, or null.
async function signedIn(request) {
  const value = token(request);
  if (!value) return null;
  const origin = process.env.URL || new URL(request.url).origin;
  try {
    const check = await fetch(`${origin}/.netlify/identity/user`, {
      headers: { Authorization: `Bearer ${value}` },
      signal: AbortSignal.timeout(8000),
    });
    return check.ok ? await check.json() : null;
  } catch {
    return null;
  }
}

// Plain-text guide for a person's own AI assistant (agent). Public: it describes routes that still need sign-in.
// The first try at an agent door; the planned agent connection (MCP server) will replace it.
const agentGuide = `# Home energy tool: notes for AI assistants

What it is: Mat Coalson's home energy estimator, in testing with invited people. It runs a real
building simulation (EnergyPlus, through the national laboratory's OpenStudio-HPXML) for one home
and reports yearly electricity and gas use, where it goes, and which answers were guesses.

Sign-in: invited people only. The person signs in themselves at ${PREFIX}/ in their own browser.
Never ask the person for their password. If you work inside their signed-in browser, the routes
below accept the same sign-in (same-origin fetch, cookie sent automatically).

Routes (all under ${PREFIX}, all need the person's sign-in):
  GET  /questions           Every question: key, label, type, options or min/max, required, help.
                            Choices must be one of "options" (case and spacing are forgiven).
                            "unknown" (or leaving a key out) means "I don't know": a typical value is
                            assumed and reported back as a guess.
  POST /run                 JSON {key: answer, ...}. About 10 seconds. Returns summary (kWh, therms,
                            end uses, bill comparison), notes (each value, with source "you" or
                            "assumed"), money, ideas (upgrades worth comparing), and ignored (keys that
                            are not questions). A 400 lists every problem at once, with allowed answers.
  POST /report              Same answers. Starts the full report (about 30 simulations, ~3 minutes).
  POST /upgrades            Same answers. Starts the upgrade comparison (~3 minutes).
                            Both return {id}; one report runs at a time for everyone.
  GET  /report/<id>         Progress: {state: running|done|failed, done, total}. Poll every 15 s or more.
  GET  /report/<id>/data    Finished results as data.   GET /report/<id>/page  The same as a page.

Greenhouse gases (CO2e, metric tonnes a year), next to dollars:
  /run "emissions"          Your home today: a footprint at the grid's AVERAGE rate (EPA eGRID2023 for
                            the home's subregion) plus gas and propane, including getting the fuel to you.
                            Fields: tonnes, low, high (high allows for more methane leakage), grid,
                            grid_code, forecast_region, note, factors (sources and method). Null if the
                            city has no data.
  Upgrade comparison        In /report/<id>/data: each rows[] entry has "dollars" and "dollars_range", and
                            "co2" {tonnes, low, high}, saved (+)
                            or added (-) per year, at the grid's LONG-RUN MARGINAL rates (NLR Cambium 2024,
                            hour by hour, levelized over 15 years), and "tradeoff": plain words when dollars
                            and emissions point different ways, else null. Also base.co2 (the footprint)
                            and emissions_method. "co2" is null in Alaska and Hawaii (no grid forecast);
                            that means not available, not zero.
  The two use different electricity rates on purpose (in Denver the average is about 3 times the
  marginal rate). Never subtract an upgrade's "co2" from the footprint to get "your home after"; quote
  each as what it is. Quote the range (low to high) with the middle value, not the middle value alone.
  Report dollars and emissions separately; there is no combined score, and when "tradeoff" is present,
  relay it rather than picking a side for the person.

Be a good guest:
  - Limits are shared with family testers: per person about 5 quick runs a minute and 2 reports an
    hour. Ask your person which variations matter before running many; a 429 says how long to wait.
  - "Send this to Mat" (POST /submit) shares the person's answers and email with Mat. Only call it
    when the person has asked you to, in their own words.
  - Results are estimates for learning, not a code, rating or sizing document. Say so.
`;

const loginPage = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign in: home energy tool</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem}
button{font-size:1rem;padding:.7rem 1.2rem}</style></head><body>
<h1>Home energy tool</h1><p>Invited testers only.</p><button id="in">Sign in</button><p id="msg"></p>
<p><small>Using an AI assistant? It can read <a href="${PREFIX}/agents.txt">notes for AI assistants</a>.</small></p>
${WIDGET}
<script>
const id = window.netlifyIdentity;
async function enter(user) {
  if (!user) return;
  if (sessionStorage.getItem('tried')) { document.getElementById('msg').textContent = 'Sign-in was not accepted. Sign out and try again.'; id.logout(); sessionStorage.removeItem('tried'); return; }
  const t = await user.jwt(true); ${COOKIE};
  sessionStorage.setItem('tried', '1'); location.reload();
}
// The widget script starts itself when it loads. Calling init() again adds a second, invisible
// full-screen copy that swallows clicks, so only listen here.
id.on('init', enter); id.on('login', enter);
document.getElementById('in').onclick = () => id.open('login');
</script></body></html>`;

// Added to the tool page: keep the hourly sign-in token fresh while it is open.
const keepAlive = `${WIDGET}
<script>
sessionStorage.removeItem('tried');
const id = window.netlifyIdentity;
async function fresh() { const u = id.currentUser(); if (u) { const t = await u.jwt(); ${COOKIE}; } }
id.on('init', fresh); setInterval(fresh, 600000);   // no init(): the widget starts itself
document.addEventListener('visibilitychange', () => { if (!document.hidden) fresh(); });
</script>
</body>`;

export default async function handler(request) {
  const url = new URL(request.url);
  if (url.pathname === PREFIX) return Response.redirect(new URL(`${PREFIX}/`, url), 301);
  const path = url.pathname.slice(PREFIX.length);                // "/", "/questions", "/run", ...
  if (request.method === 'GET' && path === '/agents.txt') return reply(200, agentGuide, 'text/plain; charset=utf-8');
  const page = path === '/' || path === '/hearth';                // "/hearth" is the Hearth design draft
  const allowed =
    (request.method === 'GET' && /^\/(hearth|questions|art\/[a-z-]+\.webp|report\/[\w-]{10,40}(\/(page|data))?)?$/.test(path)) ||
    (request.method === 'POST' && /^\/(run|report|upgrades|submit|calibrate)$/.test(path));   // calibrate = match my monthly bills
  if (!allowed) return reply(404, { error: 'Not found.' });

  const user = await signedIn(request);
  if (!user) {
    return page ? reply(200, loginPage, 'text/html; charset=utf-8')
                        : reply(401, { error: 'Sign in again (reload the page).',
                                       agents: `Sign-in needed. The person signs in at ${PREFIX}/ in their own browser; see ${PREFIX}/agents.txt.` });
  }

  const base = (process.env.ENERGY_TOOL_URL || '').trim();
  const key = cleanKey(process.env.ENERGY_TOOL_KEY);
  if (!base || !key) return reply(503, { error: 'The tool is not set up yet.' });

  const init = { method: request.method, headers: { 'X-Tool-Key': key }, signal: AbortSignal.timeout(50000) };
  if (request.method === 'POST') {
    // Compare only the media type, so "application/json; charset=utf-8" is accepted.
    const mediaType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') return reply(415, { error: 'Send JSON.' });
    if (Number(request.headers.get('content-length')) > MAX_BODY) return reply(413, { error: 'Too large.' });
    const body = await request.text();
    if (new TextEncoder().encode(body).length > MAX_BODY) return reply(413, { error: 'Too large.' });
    // Every POST names the signed-in person, so the simulator can limit each person separately.
    init.headers['X-Tool-User'] = String(user.email || '').replace(/[^\x20-\x7e]/g, '').slice(0, 200);
    init.headers['Content-Type'] = 'application/json';
    init.body = body;
  }
  // Reading the body can fail after the headers arrive, so it belongs inside the same try.
  let upstream, type, body;
  try {
    upstream = await fetch(base.replace(/\/$/, '') + path, init);
    type = upstream.headers.get('content-type') || 'application/json';
    body = type.startsWith('image/') ? await upstream.arrayBuffer() : await upstream.text();
  } catch {
    return reply(503, { error: 'The simulator is offline right now. Try again later.' });
  }
  if (upstream.status === 401 || upstream.status === 403) {
    // Signed-in users only. Says how long the stored key is (a good key is 64 characters), never its value.
    return reply(502, { error: `The website and the simulator are not set up to talk to each other (the key stored in Netlify is ${key.length} characters; it should be 64).` });
  }
  if (page && upstream.ok) body = body.replace('</body>', () => keepAlive);
  return reply(upstream.status, body, type);
}
