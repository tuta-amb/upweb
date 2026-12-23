import { STRINGS } from "../copy/runtime.mjs";
const ACTIVATION_TIMEOUT = 5000;
const CHECK_TIMEOUT = 1500;
const unknown = STRINGS.viewer.signIn.migration.anUnrecognizedServiceWorkerIsBlockingRemembered;
const controlled = STRINGS.viewer.signIn.migration.aServiceWorkerControlsThisViewerSo;
const busy = STRINGS.viewer.signIn.migration.theOldReplayWorkerIsRetiredBut;
const retry = STRINGS.viewer.signIn.migration.couldNotRetireTheOldReplayWorker;

async function waitForActivation(registration, scriptURL) {
  const deadline = performance.now() + ACTIVATION_TIMEOUT;
  do {
    const worker = registration.active;
    if (worker?.scriptURL === scriptURL && worker.state === "activated") return worker;
    await new Promise((done) => setTimeout(done, 50));
  } while (performance.now() < deadline);
  throw new Error(STRINGS.viewer.signIn.migration.retirementWorkerDidNotActivate);
}

function checkClients(worker) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(() => finish(), CHECK_TIMEOUT);
    function finish(result) {
      clearTimeout(timeout);
      port1.close();
      port2.close();
      if (typeof result === "boolean") resolve(result);
      else reject(new Error(STRINGS.viewer.signIn.migration.retirementWorkerDidNotConfirmItsClients));
    }
    port1.onmessage = ({ data }) => finish(data);
    try { worker.postMessage("upweb:legacy-replay-idle", [port2]); }
    catch { finish(); }
  });
}

// Only the historical same-origin ReplayWeb.page registration is ours to retire.
// An unexpected worker (including any controller of this viewer) fails closed.
export async function legacyReplayIssue(workers, viewerURL) {
  const scope = new URL("./replay/", viewerURL).href;
  const legacy = new URL("sw.js", scope).href;
  // The shipped ReplayWeb.page component added this query when it registered
  // the worker. Recognize that exact URL as well as the bare historical URL.
  const historical = new URL("sw.js?serveIndex=1", scope).href;
  const retirement = new URL("retire.js", scope).href;
  const knownScripts = new Set([legacy, historical, retirement]);
  const find = async () => (await workers.getRegistrations()).find((entry) => entry.scope === scope);
  if (workers.controller) return controlled;
  const registration = await find();
  if (workers.controller) return controlled;
  if (!registration) return "";
  const known = (entry) => [entry.active, entry.waiting, entry.installing].every(
    (worker) => !worker || knownScripts.has(worker.scriptURL),
  );
  if (!known(registration)) return unknown;
  try {
    const upgraded = registration.active?.scriptURL === retirement && !registration.waiting && !registration.installing
      ? registration
      : await workers.register(retirement, { scope, updateViaCache: "none" });
    const active = await waitForActivation(upgraded, retirement);
    if (!await checkClients(active)) return busy;
    // Do not unregister a changed registration or a worker from another tab/site.
    const current = await find();
    if (workers.controller) return controlled;
    if (current) {
      if (!known(current) || current.active !== active || current.waiting || current.installing) return retry;
      await current.unregister();
    }
    return (await find()) || workers.controller ? retry : "";
  } catch {
    return retry;
  }
}
