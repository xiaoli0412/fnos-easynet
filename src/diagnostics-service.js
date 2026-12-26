// Server-side composition for live exit intelligence. Requests leave through
// the running mihomo mixed port so results reflect the selected route.
import {
  createIpIntelligence, createProxyFetch, createServiceReachability, getDefaultServiceTargets,
} from './diagnostics.js';

export function createDiagnosticsService(options = {}) {
  const proxyPort = Number(options.proxyPort ?? 7890);
  const targets = getDefaultServiceTargets();
  const ipFetchImpl = options.ipFetchImpl ?? createProxyFetch({
    proxyPort,
    allowedHosts: ['ipwho.is', 'ip-api.com'],
    timeoutMs: 6500,
    maxResponseBytes: 256 * 1024,
  });
  const serviceFetchImpl = options.serviceFetchImpl ?? createProxyFetch({
    proxyPort,
    allowedHosts: targets.map((target) => new URL(target.url).hostname),
    timeoutMs: 6000,
    maxResponseBytes: 64 * 1024,
    // Reachability only needs the status line and a bounded challenge sample.
    // Large but healthy homepages must not be classified as unreachable.
    truncateResponses: true,
  });
  const ip = createIpIntelligence({ ...(options.ipOptions ?? {}), fetchImpl: ipFetchImpl });
  const services = createServiceReachability({
    ...(options.serviceOptions ?? {}),
    targets,
    fetchImpl: serviceFetchImpl,
    timeoutMs: 5500,
    concurrency: 4,
    overallTimeoutMs: 18000,
  });
  let ipFlight = null;
  let servicesFlight = null;

  return {
    async probeIp() {
      if (!ipFlight) ipFlight = ip.probe().finally(() => { ipFlight = null; });
      return ipFlight;
    },
    async probeServices() {
      if (!servicesFlight) servicesFlight = services.probe().finally(() => { servicesFlight = null; });
      return servicesFlight;
    },
    getTargets() {
      return getDefaultServiceTargets();
    },
  };
}
