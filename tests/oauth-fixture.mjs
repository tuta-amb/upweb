import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CLIENT_ID } from "../viewer/auth.mjs";

export async function mockOAuth(surface, redirect, token) {
  let authorization, exchanged = 0;
  const fixture = { mismatch: false, badToken: false };
  await surface.route("https://www.are.na/oauth/authorize?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    assert.equal(params.get("client_id"), CLIENT_ID);
    assert.equal(params.get("redirect_uri"), redirect);
    assert.equal(params.get("response_type"), "code");
    assert.equal(params.get("scope"), "write");
    assert.equal(params.get("code_challenge_method"), "S256");
    assert.match(params.get("state"), /^[\w-]{43}$/);
    assert.match(params.get("code_challenge"), /^[\w-]{43}$/);
    authorization = params;
    const callback = new URL(redirect);
    callback.searchParams.set("code", "fixture-authorization-code");
    callback.searchParams.set("state", fixture.mismatch ? "invalid-state" : params.get("state"));
    return route.fulfill({ status: 302, headers: { Location: callback.href } });
  });
  await surface.route("https://api.are.na/v3/oauth/token", async (route) => {
    const req = route.request();
    const headers = await req.allHeaders();
    const fields = new URLSearchParams(req.postData());
    assert.equal(req.method(), "POST");
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.referer, undefined);
    assert.match(headers["content-type"], /^application\/x-www-form-urlencoded/);
    assert.equal(fields.get("client_secret"), null);
    assert.equal(fields.get("code"), "fixture-authorization-code");
    assert.equal(fields.get("grant_type"), "authorization_code");
    assert.equal(fields.get("client_id"), CLIENT_ID);
    assert.equal(fields.get("redirect_uri"), redirect);
    assert.equal(createHash("sha256").update(fields.get("code_verifier")).digest("base64url"), authorization.get("code_challenge"));
    exchanged++;
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: { access_token: fixture.badToken ? "fixture-invalid" : token, token_type: "Bearer", scope: "write" },
    });
  });
  return Object.assign(fixture, { exchanges: () => exchanged });
}
