/**
 * The identity attached to an authenticated request.
 *
 * Populated by `authenticate` and read by `requirePerm` and `scopeProjects`.
 * Never trust a client-supplied copy of this: it is derived from the signed
 * access token only.
 */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;

  /**
   * Permission strings granted to this user's role, copied from the signed
   * access token. `requirePerm` checks membership here instead of querying the
   * database per request.
   */
  permissions: string[];

  /**
   * Project ids this user may touch. Empty array means "no projects", which is
   * different from "all projects". Use `projectScopeAll` for the latter.
   */
  projectIds: string[];

  /** True for roles whose scope is every project. */
  projectScopeAll: boolean;

  /** Client ids this user serves. Multi-client users see a client switcher. */
  clientIds: string[];

  /**
   * Per-user module access overrides from user.moduleAccess.
   * Keyed by module code; value is 'view' | 'add' | 'edit' | 'full'.
   * The permissions array already includes the expanded grants.
   */
  moduleAccess: Record<string, 'view' | 'add' | 'edit' | 'full'>;

  /**
   * Per-user service scope. Non-empty = allow-list of suites the user sees.
   * Empty = fall back to the union of the user's clients' availed services.
   */
  services: string[];
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}
