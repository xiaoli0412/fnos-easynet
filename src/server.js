import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AppService } from './app-service.js';
import { createDiagnosticsService } from './diagnostics-service.js';
import { createRequestHandler } from './http.js';
import { MihomoClient } from './mihomo-client.js';
import { DEFAULT_INITIAL_PASSWORD, PasswordStore } from './password-store.js';
import { StateStore } from './state-store.js';
import { TrafficHub } from './traffic-hub.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

function integerEnv(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer port`);
  const value = Number(raw);
  if (value < 1 || value > 65535) throw new Error(`${name} must be between 1 and 65535`);
  return value;
}

export function loadConfig(env = process.env) {
  const initialPassword = env.APP_PASSWORD === undefined || env.APP_PASSWORD === '' ? DEFAULT_INITIAL_PASSWORD : env.APP_PASSWORD;
  if ([...initialPassword].length > 128) throw new Error('APP_PASSWORD must contain at most 128 characters');
  if (!env.MIHOMO_API_SECRET || env.MIHOMO_API_SECRET.length < 16) {
    throw new Error('MIHOMO_API_SECRET must be set to at least 16 characters');
  }
  const configPath = path.resolve(env.EASYNET_CONFIG_PATH || '/config/config.yaml');
  const controllerPort = integerEnv(env, 'MIHOMO_CONTROLLER_PORT', 9097);
  const runtimeOptions = {
    secret: env.MIHOMO_API_SECRET,
    mixedPort: integerEnv(env, 'MIHOMO_MIXED_PORT', 7890),
    controllerPort,
    dnsPort: integerEnv(env, 'MIHOMO_DNS_PORT', 1053),
    allowLan: true,
  };
  return {
    webHost: env.EASYNET_HOST || '0.0.0.0',
    webPort: integerEnv(env, 'EASYNET_PORT', 8080),
    configPath,
    statePath: path.resolve(env.EASYNET_STATE_PATH || path.join(path.dirname(configPath), 'easynet-state.json')),
    authPath: path.resolve(env.EASYNET_AUTH_PATH || path.join(path.dirname(configPath), 'easynet-auth.json')),
    mihomoApi: env.MIHOMO_API_URL || `http://127.0.0.1:${controllerPort}`,
    initialPassword,
    mihomoSecret: env.MIHOMO_API_SECRET,
    runtimeOptions,
    sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('hex'),
    webRoot: path.resolve(env.EASYNET_WEB_ROOT || path.join(REPO_ROOT, 'web')),
    reconcileMs: 5000,
  };
}

export async function startServer(env = process.env, logger = console) {
  const config = loadConfig(env);
  const client = new MihomoClient({ baseUrl: config.mihomoApi, secret: config.mihomoSecret });
  const store = new StateStore(config.statePath);
  const passwordStore = new PasswordStore({ filePath: config.authPath, initialPassword: config.initialPassword });
  await passwordStore.load();
  const service = new AppService({
    store,
    client,
    configPath: config.configPath,
    runtimeOptions: config.runtimeOptions,
    logger,
  });
  const hub = new TrafficHub({ client, logger });
  const diagnostics = createDiagnosticsService({ proxyPort: config.runtimeOptions.mixedPort });
  const requestHandler = createRequestHandler({
    webRoot: config.webRoot,
    passwordStore,
    service,
    trafficHub: hub,
    diagnostics,
    sessionSecret: config.sessionSecret,
    logger,
  });
  const server = http.createServer(requestHandler);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;

  await service.initialize();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.webPort, config.webHost, () => {
      server.off('error', reject);
      resolve();
    });
  });
  hub.start();
  service.startMaintenance();
  logger.info?.(`[easynet] dashboard listening on http://${config.webHost}:${config.webPort}`);

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    service.stop();
    hub.stop();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return { server, service, hub, client, config, passwordStore, close };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then((runtime) => {
    const stop = async (signal) => {
      console.info(`[easynet] received ${signal}, shutting down`);
      await runtime.close();
      process.exit(0);
    };
    process.once('SIGINT', () => { stop('SIGINT').catch(() => process.exit(1)); });
    process.once('SIGTERM', () => { stop('SIGTERM').catch(() => process.exit(1)); });
  }).catch((error) => {
    console.error(`[easynet] startup failed: ${error.message}`);
    process.exit(1);
  });
}
