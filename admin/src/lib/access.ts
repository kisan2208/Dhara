/**
 * Who sees which half of the panel. Tested in access.test.ts.
 *
 * Two kinds of account sign in here. An administrator reaches everything. The
 * partner NGO's staff carry the `ngo` label, which opens `/ngo/` and nothing
 * else — the server refuses them every `/admin/` route, so offering them a
 * page built on one would show them an error instead of their work.
 *
 * This decides what to show, never what is permitted. Both prefixes are gated
 * on the caller's label in the function's own entry point, so a doctored
 * client that ignores this file still cannot read or change anything.
 */

export type Role = 'admin' | 'ngo';

export interface NavItem {
  to: string;
  label: string;
}

/** The one page both roles share, and the whole of the NGO's menu. */
const PLANTING: NavItem = { to: '/planting', label: 'Planting requests' };

const ADMIN_NAV: readonly NavItem[] = [
  { to: '/queue', label: 'Review queue' },
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/report', label: 'Impact report' },
  { to: '/users', label: 'Members' },
  { to: '/trees', label: 'Trees' },
  PLANTING,
  { to: '/feedback', label: 'Feedback' },
  { to: '/flags', label: 'Fraud flags' },
  { to: '/redemptions', label: 'Redemptions' },
  { to: '/ai', label: 'AI & settings' },
  { to: '/audit', label: 'Audit log' },
];

const NGO_NAV: readonly NavItem[] = [PLANTING];

/**
 * The role an account's labels grant, or null for neither.
 *
 * An account holding both labels is treated as an administrator: the admin
 * menu already contains the planting page, and `/ngo/` accepts admins, so
 * nothing is lost and the richer whoami check is the honest one to run.
 */
export function roleFromLabels(labels: readonly string[] | undefined | null): Role | null {
  if (!Array.isArray(labels)) return null;
  if (labels.includes('admin')) return 'admin';
  if (labels.includes('ngo')) return 'ngo';
  return null;
}

export function navFor(role: Role): readonly NavItem[] {
  return role === 'admin' ? ADMIN_NAV : NGO_NAV;
}

/** Where a role lands after signing in, and where an unknown path sends it. */
export function homeFor(role: Role): string {
  return role === 'admin' ? '/queue' : PLANTING.to;
}

/**
 * The route that confirms on the server that the account really has the role.
 *
 * An NGO account is checked against `/ngo/whoami`, because `/admin/whoami`
 * refuses it — asking the wrong one would sign out the very staff the planting
 * console exists for.
 */
export function whoamiPath(role: Role): string {
  return role === 'admin' ? '/admin/whoami' : '/ngo/whoami';
}

/**
 * What the sidebar calls this part of the panel.
 *
 * NGO staff are not administrators and the word would be a quiet lie about
 * what their account can do, so theirs is named after the work instead.
 */
export function areaLabel(role: Role): string {
  return role === 'admin' ? 'Admin' : 'Planting';
}
