// Cast receiver. When a phone casts to the TV, the standalone app
// loads this module's appPath with the cast payload appended as URL query
// params. This module maps those params to a resolveCommand payload and waits
// for a real YouTube resolver before dispatching it.
import { dispatchNativeCommandWhenReady } from "../shared/nativeCommand.js";

function parseQuery(queryString) {
  if (!queryString || queryString.length <= 1) return {};
  const params = {};
  const pairs = queryString.substring(1).split("&");
  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i];
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq === -1) {
      params[decodeURIComponent(pair.replace(/\+/g, " "))] = "";
      continue;
    }
    const key = decodeURIComponent(pair.substring(0, eq).replace(/\+/g, " "));
    const value = decodeURIComponent(pair.substring(eq + 1).replace(/\+/g, " "));
    params[key] = value;
  }
  return params;
}

function buildCommand(params) {
  if (!params || typeof params !== "object") return null;
  if (params.v) {
    const watch = { videoId: params.v };
    if (params.list) watch.playlistId = params.list;
    return { watchEndpoint: watch };
  }
  if (params.list) return { playlistEndpoint: { playlistId: params.list } };
  const query = params.search_query || params.q;
  if (query) return { searchEndpoint: { query } };
  if (params.browseId) return { browseEndpoint: { browseId: params.browseId } };
  return null;
}

export function initCastReceiver() {
  try {
    const params = parseQuery(location.search);
    dispatchNativeCommandWhenReady(buildCommand(params));
  } catch (err) {}
}
