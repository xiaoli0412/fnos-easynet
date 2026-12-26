import { loadConfig } from '../src/server.js';

const config = loadConfig();
const deadline = Date.now() + 15000;
let ready = false;
while (Date.now() < deadline) {
  try {
    const response = await fetch(`${config.mihomoApi}/version`, {
      headers: { Authorization: `Bearer ${config.mihomoSecret}` },
      signal: AbortSignal.timeout(1000),
    });
    if (response.ok) {
      ready = true;
      break;
    }
  } catch {
    // mihomo is still starting; try again shortly.
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}
if (!ready) {
  console.error('[easynet] mihomo controller did not become ready within 15 seconds.');
  process.exit(1);
}
