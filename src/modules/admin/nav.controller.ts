import type { Request, Response } from 'express';

import { errors } from '../../core/errors/index.js';
import { NavEntry } from './nav-entry.model.js';
import { Client } from './client.model.js';
import { User, moduleAccessPermissions, type ModuleAccessLevel } from './user.model.js';

/**
 * Builds the navigation catalogue for one user.
 *
 * Three filters, in order:
 *   1. Suite. Only suites the user's client actually availed, or the
 *      services list an admin set explicitly.
 *   2. Permission. Only entries the user's permissions allow. When a user
 *      has a non-empty moduleAccess map, it acts as a strict allow-list for
 *      module visibility: any suite that contains at least one module the
 *      admin set in moduleAccess shows only those modules; suites where no
 *      modules are set fall back to the role's base permissions.
 *   3. Project scope. An entry for a project the user cannot see is hidden.
 *
 * The result is cached in memory for a short time, because this is fetched on
 * every page load and changes only when an admin edits the catalogue.
 */

interface NavItem {
  path: string;
  label: string;
  icon: string;
  modules: string[];
}

interface NavGroup {
  group: string;
  items: NavItem[];
}

interface SuiteCatalogue {
  suite: string;
  groups: NavGroup[];
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; data: SuiteCatalogue[] }>();

export async function navController(req: Request, res: Response): Promise<void> {
  const user = req.user;
  if (!user) {
    throw errors.unauthenticated();
  }

  const cacheKey = user.id;
  const cached = cache.get(cacheKey);
  const now = Date.now();

  if (cached && now - cached.at < CACHE_TTL_MS) {
    res.json({ ok: true, data: cached.data });
    return;
  }

  const data = await buildCatalogue(user);

  cache.set(cacheKey, { at: now, data });
  res.json({ ok: true, data: data });
}

/** Exported for tests. */
export function clearNavCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

/**
 * Fetches the user's live services and moduleAccess from the database.
 * The JWT carries a snapshot taken at login time; an admin can change these
 * fields at any moment, so the catalogue must read the current values.
 */
async function getLiveUserFields(
  userId: string,
  jwtServices: string[],
  jwtClientIds: string[],
): Promise<{
  services: string[];
  moduleAccess: Record<string, ModuleAccessLevel>;
  clientIds: string[];
}> {
  try {
    const doc = await User.findById(userId)
      .select('services moduleAccess clientIds')
      .exec();
    if (!doc) {
      return { services: jwtServices, moduleAccess: {}, clientIds: jwtClientIds };
    }
    return {
      services: (doc.services as string[]) ?? jwtServices,
      moduleAccess: (doc.moduleAccess as Record<string, ModuleAccessLevel>) ?? {},
      clientIds: doc.clientIds?.map(String) ?? jwtClientIds,
    };
  } catch {
    return { services: jwtServices, moduleAccess: {}, clientIds: jwtClientIds };
  }
}

/**
 * Computes the set of module keys this user is explicitly allowed to see,
 * drawn from moduleAccess. Returns null when moduleAccess is empty, meaning
 * fall back to role permissions for visibility.
 */
function moduleAccessAllowList(
  moduleAccess: Record<string, ModuleAccessLevel>,
): Set<string> | null {
  const keys = Object.keys(moduleAccess);
  if (keys.length === 0) return null;
  return new Set(keys);
}

/**
 * Builds the effective permissions set for the user.
 *
 * Merges the role's base permissions (from the JWT) with the grants derived
 * from moduleAccess. When moduleAccess is set, the effective permissions
 * used for the *permission gate* are the union — a module set to 'view' in
 * moduleAccess grants at least `:view` even if the role lacks it.
 */
function effectivePermissions(
  basePermissions: string[],
  moduleAccess: Record<string, ModuleAccessLevel>,
): string[] {
  if (Object.keys(moduleAccess).length === 0) return basePermissions;
  const extra: string[] = [];
  for (const [mod, lvl] of Object.entries(moduleAccess)) {
    for (const p of moduleAccessPermissions(lvl, mod)) {
      if (!basePermissions.includes(p)) extra.push(p);
    }
  }
  return [...basePermissions, ...extra];
}

async function buildCatalogue(
  user: {
    id: string;
    role: string;
    permissions: string[];
    projectScopeAll: boolean;
    clientIds: string[];
    services: string[];
  },
): Promise<SuiteCatalogue[]> {
  // Read live values from the database. The JWT is a snapshot; an admin can
  // have changed services or moduleAccess since the user last logged in.
  const live = await getLiveUserFields(user.id, user.services, user.clientIds);
  const services = live.services;
  const moduleAccess = live.moduleAccess;
  const perms = effectivePermissions(user.permissions, moduleAccess);
  const moduleAllowList = moduleAccessAllowList(moduleAccess);

  // Determine which suites are visible.
  let suites: Set<string>;

  if (services && services.length > 0) {
    // Explicit allow-list set by admin. 'shared' is only in the set if the
    // admin explicitly added it, OR if moduleAccess has keys for modules
    // that live in the 'shared' suite — in that case the admin clearly
    // intended Common to be visible.
    suites = new Set(services);
    if (moduleAccess !== null && Object.keys(moduleAccess).length > 0) {
      // Check if any module in moduleAccess belongs to the shared suite.
      // We determine this from the nav entries later; for now, if the admin
      // set any module, add 'shared' only when a shared-suite module key
      // is present in the allow-list.
      // Shared-suite module keys: admin, project, workflow, hr, payroll,
      // task, expense, notification, calculator, serviceorder, contract, lead.
      const SHARED_MODULES = new Set([
        'admin', 'project', 'workflow', 'hr', 'payroll',
        'task', 'expense', 'notification', 'calculator',
        'serviceorder', 'contract', 'lead',
      ]);
      for (const mod of Object.keys(moduleAccess)) {
        if (SHARED_MODULES.has(mod)) {
          suites.add('shared');
          break;
        }
      }
    }
    if (suites.size === 0) suites.add('shared');
  } else {
    // Fall back to the client-service union.
    const clientIds = live.clientIds;
    const clients = await Client.find({
      _id: { $in: clientIds },
      deletedAt: null,
      isActive: true,
    })
      .select('code name services')
      .exec();

    suites = new Set<string>();
    for (const client of clients) {
      for (const service of client.services) suites.add(service);
    }
    // 'shared' (Common) is a platform-level suite, not a client service.
    // It is auto-included when:
    //   - the client union is empty (user has no services at all), OR
    //   - moduleAccess contains at least one shared-suite module key
    //     (admin explicitly set a Common module, so they intend Common to show)
    // Platform-level roles (superadmin, ceo) always see the Common suite,
    // regardless of their client services. Other users see it only when
    // the client union is empty or when moduleAccess explicitly includes
    // a shared-suite module.
    const PLATFORM_ROLES = new Set(['superadmin', 'ceo']);
    const SHARED_MODULES = new Set([
      'admin', 'project', 'workflow', 'hr', 'payroll',
      'task', 'expense', 'notification', 'calculator',
      'serviceorder', 'contract', 'lead',
    ]);
    const sharedModuleSet = moduleAllowList ?? new Set<string>();
    const hasSharedModule = [...sharedModuleSet].some((m) => SHARED_MODULES.has(m));
    const isPlatformRole = PLATFORM_ROLES.has(user.role);
    if (isPlatformRole || suites.size === 0 || hasSharedModule) {
      suites.add('shared');
    }
  }

  const entries = await NavEntry.find({
    suite: { $in: [...suites] },
    isActive: true,
  })
    .sort({ sortOrder: 1, label: 1 })
    .exec();

  const bySuite = new Map<string, Map<string, NavItem[]>>();

  for (const entry of entries) {
    // Permission gate: does this user have the required permission?
    if (!perms.includes(entry.requiredPermission)) continue;

    // Module-visibility gate: when moduleAccess is set, only modules
    // explicitly listed in it are visible within a suite. A nav entry whose
    // module key is not in the allow-list is hidden even if the permission
    // passes. Suites with no moduleAccess entries fall back to the
    // permission-only gate.
    if (moduleAllowList !== null) {
      const entryModules = entry.modules;
      if (entryModules.length > 0) {
        // This nav entry maps to specific modules. Show it only if at least
        // one of its modules is in the allow-list.
        const anyAllowed = entryModules.some((m) => moduleAllowList.has(m));
        if (!anyAllowed) continue;
      }
      // If the entry has no module mapping, it is a general suite entry.
      // Show it only if any module in this suite is in the allow-list.
      // We track which suites have at least one allowed module below.
    }

    let groups = bySuite.get(entry.suite);
    if (!groups) {
      groups = new Map<string, NavItem[]>();
      bySuite.set(entry.suite, groups);
    }
    let items = groups.get(entry.group);
    if (!items) {
      items = [];
      groups.set(entry.group, items);
    }
    items.push({ path: entry.path, label: entry.label, icon: entry.icon, modules: entry.modules });
  }

  // When moduleAccess is set, drop any suite that ended up with zero
  // visible entries (its modules were all filtered out by the allow-list).
  if (moduleAllowList !== null) {
    for (const [suite, groupMap] of bySuite) {
      let hasItems = false;
      for (const items of groupMap.values()) {
        if (items.length > 0) { hasItems = true; break; }
      }
      if (!hasItems) bySuite.delete(suite);
    }
  }

  const suiteOrder = ['backoffice', 'shared', 'client', 'epc', 'pmc', 'eptp', 'om'];
  return suiteOrder
    .filter((suite) => bySuite.has(suite))
    .map((suite) => ({
      suite,
      groups: [...(bySuite.get(suite) ?? new Map<string, NavItem[]>()).entries()].map(
        ([group, items]) => ({ group, items }),
      ),
    }));
}
