export const sessionKey = 'shopgo-auth-tab-v1';
const tabKey = 'shopgo-tab-id';
let documentReady: Promise<void> | undefined;

// A popup can inherit a copy of sessionStorage. Each live document keeps its own
// tab ID locked until unload, including across React remounts and network retries.
function claimTab(): Promise<void> {
  const newId = () => crypto.getRandomValues(new Uint32Array(4)).join('-');
  let id = sessionStorage.getItem(tabKey) ?? newId();
  if (!navigator.locks) {
    try {
      if (window.opener?.sessionStorage.getItem(tabKey) === id) {
        sessionStorage.removeItem(sessionKey);
        id = newId();
      }
    } catch {
      /* A cross-origin opener has separate storage. */
    }
    sessionStorage.setItem(tabKey, id);
    return Promise.resolve();
  }
  return new Promise<void>((ready, reject) => {
    function acquire() {
      sessionStorage.setItem(tabKey, id);
      void navigator.locks
        .request('shopgo-tab:' + id, { ifAvailable: true }, (lock) => {
          if (!lock) {
            sessionStorage.removeItem(sessionKey);
            id = newId();
            acquire();
            return;
          }
          ready();
          return new Promise<void>(() => {});
        })
        .catch(reject);
    }
    acquire();
  });
}

export function ensureTab() {
  return (documentReady ??= Promise.resolve()
    .then(claimTab)
    .catch((error) => {
      documentReady = undefined;
      throw error;
    }));
}
