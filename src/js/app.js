// ResQNet — Application Entry Point
import { initAuth, getAuthState } from './auth.js';
import { startRouter, handleRoute } from './router.js';
import { subscribeNetworkStatus } from './network-status.js';
import { syncPendingOfflineRecords } from './sos.js';
import { showToast } from './notifications.js';

let lastOnlineState = null;

async function bootstrap() {
  await initAuth();

  subscribeNetworkStatus(async (state) => {
    const authState = getAuthState();
    if (lastOnlineState === false && state.online && authState.profile) {
      const res = await syncPendingOfflineRecords(authState.profile);
      if (res.syncedEmergencies > 0 || res.syncedMessages > 0) {
        showToast(
          `Back online — synced ${res.syncedEmergencies} SOS alert(s) and ${res.syncedMessages} message(s).`,
          'success'
        );
      }
      handleRoute();
    }
    lastOnlineState = state.online;
  });

  startRouter();
}

bootstrap().catch((err) => {
  console.error('ResQNet bootstrap error:', err);
  const root = document.getElementById('app-root');
  if (root) {
    root.innerHTML = `<div class="notice notice--error" style="margin:24px;"><span>Failed to initialize ResQNet. Please refresh the page.</span></div>`;
  }
});
