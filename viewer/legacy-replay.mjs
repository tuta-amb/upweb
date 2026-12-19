const ACTIVATION_TIMEOUT = 5000;
const CHECK_TIMEOUT = 1500;
const blocked = "A service worker is blocking remembered sign-in. Close old replay tabs and reload this viewer.";
const busy = "The old replay worker is retired, but an old replay is still open. Close the other replay tabs and reload this viewer.";
const retry = "Could not retire the old replay worker yet. Reload this viewer to try again.";

async function waitForActivation(registration, scriptURL) {
  const deadline = performance.now() + ACTIVATION_TIMEOUT;
  do {
    const worker = registration.active;
    if (worker?.scriptURL === scriptURL && worker.state === "activated") return worker;
    await new Promise((done) => setTimeout(done, 50));
  } while (performance.now() < deadline);
  throw new Error("Retirement worker did not activate");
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
      else reject(new Error("Retirement worker did not confirm its clients"));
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
  const retirement = new URL("retire.js", scope).href;
  const find = async () => (await workers.getRegistrations()).find((entry) => entry.scope === scope);
  if (workers.controller) return blocked;
  const registration = await find();
  if (workers.controller) return blocked;
  if (!registration) return "";
  const known = (entry) => [entry.active, entry.waiting, entry.installing].every(
    (worker) => !worker || worker.scriptURL === legacy || worker.scriptURL === retirement,
  );
  if (!known(registration)) return blocked;
  try {
    const upgraded = registration.active?.scriptURL === retirement && !registration.waiting && !registration.installing
      ? registration
      : await workers.register(retirement, { scope, updateViaCache: "none" });
    const active = await waitForActivation(upgraded, retirement);
    if (!await checkClients(active)) return busy;
    // Do not unregister a changed registration or a worker from another tab/site.
    const current = await find();
    if (workers.controller) return blocked;
    if (current) {
      if (!known(current) || current.active !== active || current.waiting || current.installing) return retry;
      await current.unregister();
    }
    return (await find()) || workers.controller ? retry : "";
  } catch {
    return retry;
  }
}
