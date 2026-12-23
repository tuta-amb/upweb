import { STRINGS } from "../../copy/runtime.mjs";
// XHR exposes native upload byte counts but has no redirect: "error".
// Block Location responses from the approved storage endpoint before the
// browser can resend a capture. Scope this guard to this extension's own PUTs.
export async function guardUploadRedirects() {
  const rules = chrome.declarativeNetRequest;
  const id = 1;
  await rules.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        action: { type: rules.RuleActionType.BLOCK },
        condition: {
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: [rules.ResourceType.XMLHTTPREQUEST],
          requestMethods: [rules.RequestMethod.PUT],
          regexFilter:
            "^https://s3([.-][a-z0-9-]+)?\\.amazonaws\\.com/arena_images-temp/",
          responseHeaders: [{ header: "location" }],
        },
      },
    ],
  });
}

export function putAsset(
  url: URL,
  body: Blob,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<number> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const error = () =>
      reject(new Error(STRINGS.extension.capture.upload.couldNotUploadToAreNaStorageTry));
    xhr.upload.onprogress = ({ loaded }) => progress(loaded);
    xhr.upload.onload = () => progress(body.size);
    xhr.open("PUT", url.href);
    xhr.withCredentials = false;
    xhr.setRequestHeader("Content-Type", body.type);
    xhr.onload = () => {
      if (xhr.responseURL !== url.href) return error();
      resolve(xhr.status);
    };
    xhr.onerror = error;
    xhr.onabort = () => {
      reject(
        new Error(
          signal.reason?.name === "TimeoutError"
            ? STRINGS.extension.capture.upload.theAreNaStorageUploadTimedOutTry
            : STRINGS.extension.capture.upload.theAreNaStorageUploadStopped,
        ),
      );
    };
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    try {
      xhr.send(body);
    } catch {
      signal.removeEventListener("abort", abort);
      error();
    }
  });
}
