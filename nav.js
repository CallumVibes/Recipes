/* Where "back" goes.
 *
 * Pure state -> patch, so the one piece of logic the hardware back button, the
 * on-screen Back button and cooking mode's Done all share can be tested. It
 * earned a file of its own: walking off the end of the history stack blanked
 * the app in an installed PWA and needed a force-close, and a regression there
 * is invisible until someone is standing in a kitchen.
 *
 * Returns a patch to apply, or null meaning "already home, stay put".
 * `releaseWake` on the patch tells the caller to drop the screen wake lock.
 */
export function backFrom(state) {
  const s = state || {};
  switch (s.screen) {
    case 'cook':
      // The ingredients drawer is a layer of its own: close it before leaving.
      if (s.drawerOpen) return { drawerOpen: false };
      return { screen: 'view', drawerOpen: false, releaseWake: true };

    case 'import':
      // Import opened from a blank new recipe returns to it, not to the list.
      if (s.cameFrom === 'edit' && s.editing) return { screen: 'edit', cameFrom: null };
      return toList();

    case 'edit':
      if (s.returnTo === 'view' && s.viewing) return { screen: 'view', editing: null };
      return toList();

    case 'view':
    case 'diag':
    case 'shop':
    case 'staples':
      return toList();

    case 'list':
    case 'setup':
    case 'recover':
    case 'loading':
    default:
      return null;                    // nothing above us; do not leave the app
  }
}

const toList = () => ({
  screen: 'list', editing: null, cameFrom: null, viewing: null,
  returnTo: 'list', drawerOpen: false,
});
