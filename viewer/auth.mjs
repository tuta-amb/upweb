export const CLIENT_ID = "W8L72tvl4ulSJ34IY0L56zAF1oXDCBfYiHLw1lniKZM";
export const TX_KEY = "upweb.arena.oauth.pending.v1";
export const SAVED_KEY = "upweb.arena.oauth.saved.v1";
const MAX_AGE = 10 * 60 * 1000;
const urlSafe = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const nonce = () => urlSafe(crypto.getRandomValues(new Uint8Array(32)));
export const validToken = (token) => typeof token === "string" && /^[A-Za-z\d._~+/-]{1,2046}={0,2}$/.test(token);

export async function beginOAuth(redirect, remember, returnHash, revision) {
  const state = nonce();
  const verifier = nonce();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  sessionStorage.setItem(TX_KEY, JSON.stringify({ state, verifier, remember, returnHash, revision, expires: Date.now() + MAX_AGE }));
  const url = new URL("https://www.are.na/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirect,
    response_type: "code",
    scope: "write",
    state,
    code_challenge: urlSafe(new Uint8Array(digest)),
    code_challenge_method: "S256",
  });
  location.assign(url.href);
}

export function consumeCallback(redirect) {
  const callback = new URL(location.href);
  const target = new URL(redirect);
  if (callback.origin !== target.origin || callback.pathname !== target.pathname) return;
  const home = new URL("./", target);
  // Clear the authorization code from the address bar even for failed callbacks.
  history.replaceState(null, "", home);
  let pending;
  try {
    const raw = sessionStorage.getItem(TX_KEY);
    sessionStorage.removeItem(TX_KEY);
    pending = JSON.parse(raw);
  } catch { /* no usable sign-in transaction */ }
  const params = callback.searchParams;
  if (typeof pending?.returnHash === "string" && pending.returnHash.startsWith("#")) {
    home.hash = pending.returnHash;
    history.replaceState(null, "", home);
  }
  if (!pending || !/^[\w-]{43}$/.test(pending.verifier) ||
      !/^[\w-]{43}$/.test(pending.state) || !Number.isFinite(pending.expires) || pending.expires < Date.now() ||
      params.getAll("state").length !== 1 || pending.state !== params.get("state"))
    return { error: "This sign-in request expired or didn't start in this tab. Try again." };
  if (params.has("error")) return { error: "Are.na sign-in was canceled or denied. Try again when ready." };
  const code = params.get("code");
  if (!code || params.getAll("code").length !== 1 || code.length > 2048)
    return { error: "Are.na did not return a valid sign-in code. Try again." };
  return { code, verifier: pending.verifier, remember: pending.remember === true, revision: pending.revision };
}

export async function exchangeCode(redirect, { code, verifier }) {
  const response = await fetch("https://api.are.na/v3/oauth/token", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(12000),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
    }),
  });
  if (!response.ok) throw new Error("Are.na could not finish sign-in. Try again.");
  const result = await response.json();
  if (!validToken(result.access_token) || !/^bearer$/i.test(result.token_type) ||
      typeof result.scope !== "string" || !result.scope.split(/\s+/).includes("write"))
    throw new Error("Are.na didn't grant upload access. Sign in again and allow write access.");
  return result.access_token;
}
