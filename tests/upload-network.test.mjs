import assert from "node:assert/strict";
import test from "node:test";
import { letCaptureUploadsUseNativeXHR } from "../src/upweb/upload-network.ts";

const origin = "chrome-extension://upweb-fixture";
const captureURL = `${origin}/upweb-control.html?tab=123`;
const storageURL = "https://s3.amazonaws.com/arena_images-temp/uploads/fixture";

test("only the armed capture client's one PDF PUT and one cover PUT skip WABAC", () => {
  const listeners = new Map();
  letCaptureUploadsUseNativeXHR({
    location: new URL(origin),
    addEventListener: (name, fn) => listeners.set(name, fn),
  });
  const arm = (url, id = "capture", type = "window") => {
    let acknowledged = false;
    listeners.get("message")({
      data: "upweb:arm-native-capture-upload",
      source: { url, id, type },
      ports: [{ postMessage: () => { acknowledged = true; }, close() {} }],
    });
    return acknowledged;
  };
  const passes = (options = {}) => {
    let direct = false;
    const {
      clientId = "capture",
      method = "PUT",
      credentials = "same-origin",
      mode = "cors",
      url = storageURL,
      headers = { "Content-Type": "application/pdf" },
    } = options;
    listeners.get("fetch")({
      clientId,
      request: { method, credentials, mode, url, headers: new Headers(headers) },
      stopImmediatePropagation: () => { direct = true; },
    });
    return direct;
  };
  assert.equal(passes(), false);
  assert.equal(arm(`${origin}/w/replayed/upweb-control.html`), false);
  assert.equal(arm("https://example.invalid/upweb-control.html"), false);
  assert.equal(arm(captureURL, "capture", "worker"), false);
  assert.equal(arm(captureURL), true);
  assert.equal(passes({ clientId: "other" }), false);
  assert.equal(passes({ method: "GET" }), false);
  assert.equal(passes({ url: "https://s3.amazonaws.com/other-bucket/capture" }), false);
  assert.equal(passes({ url: "https://example.invalid/arena_images-temp/uploads/fixture" }), false);
  assert.equal(passes({ mode: "no-cors" }), false);
  assert.equal(passes({ credentials: "include" }), false);
  assert.equal(passes({ headers: { "Content-Type": "application/pdf", Authorization: "fixture-only" } }), false);
  assert.equal(passes({ headers: { "Content-Type": "application/octet-stream" } }), false);
  assert.equal(passes(), true);
  assert.equal(passes(), false);
  assert.equal(passes({ headers: { "Content-Type": "image/png" } }), true);
  assert.equal(passes({ headers: { "Content-Type": "image/png" } }), false);
});
