/* global importScripts */
importScripts("./wabac.js");

// ReplayWeb.page's own iframe sandbox allows same-origin scripts. Captured
// documents must not be same-origin with the viewer's token storage. Apply a
// second, opaque-origin sandbox to the replayed content (not the replay UI).
if (self.registration) {
  const upstream = self.sw;
  if (!upstream?.getResponseFor || !upstream.apiPrefix) {
    throw new Error("Incompatible ReplayWeb.page worker; refusing to serve archives.");
  }
  const getResponse = upstream.getResponseFor.bind(upstream);
  upstream.getResponseFor = async (request, event) => {
    const response = await getResponse(request, event);
    if (!response || request.url.startsWith(upstream.apiPrefix)) return response;
    const headers = new Headers(response.headers);
    headers.append("Content-Security-Policy", "sandbox allow-scripts; worker-src 'none'");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
