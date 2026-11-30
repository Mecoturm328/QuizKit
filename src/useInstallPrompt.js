import { useCallback, useSyncExternalStore } from 'react';
const standalone = () => Boolean(window.matchMedia?.('(display-mode: standalone)').matches || window.matchMedia?.('(display-mode: minimal-ui)').matches || window.navigator.standalone);

// beforeinstallprompt is a one-shot window event that Chromium fires once,
// shortly after load. Keeping the event in component state loses it for every
// component that mounts later — the settings page mounts only when the user
// navigates there, so its button would never appear. The event is therefore
// held module-side and shared with all hook instances.
let deferred = null;
let installed = false;
let version = 0;
const listeners = new Set();
const publish = () => {
  version++;
  for (const listener of listeners) listener();
};
if (typeof window !== 'undefined') {
  installed = standalone();
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferred = event;
    publish();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    publish();
  });
  window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', () => {
    installed = standalone();
    publish();
  });
}
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
// The snapshot has to be a stable value, so it is a counter; the state itself
// is read from the module variables after re-render.
const getVersion = () => version;

// iOS Safari never fires beforeinstallprompt — there the user installs from the
// share sheet, so `canInstall` stays false and callers describe that path.
export default function useInstallPrompt() {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  const install = useCallback(async () => {
    if (!deferred) return 'unavailable';
    const event = deferred;
    // The event is single-use; the browser fires a fresh one on a later visit
    // if the user declined.
    deferred = null;
    publish();
    event.prompt();
    const {
      outcome
    } = await event.userChoice;
    return outcome;
  }, []);
  return {
    canInstall: Boolean(deferred) && !installed,
    installed,
    install
  };
}
