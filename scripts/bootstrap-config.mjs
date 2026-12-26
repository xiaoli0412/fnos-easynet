import { StateStore } from '../src/state-store.js';
import { renderConfig, writeFileAtomic } from '../src/profile.js';
import { loadConfig } from '../src/server.js';

// Used by the container entrypoint so mihomo always has a generated profile to
// start from, including on restarts where TUN was already selected.
const config = loadConfig();
const store = new StateStore(config.statePath);
const state = await store.load();
await writeFileAtomic(config.configPath, renderConfig(state, config.runtimeOptions));
