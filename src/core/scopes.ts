import type { PermissionScope } from "../types/permissions-types";

export type ScopeCheckOptions = {
	/** Resource being accessed, e.g. "website:site_123" */
	resource?: string;
	/** Scopes granted per resource */
	resources?: Record<string, PermissionScope[]>;
	/** Scopes that grant other scopes, e.g. { admin: ["read", "write"] }. Applied transitively. */
	impliedScopes?: Readonly<Record<string, readonly PermissionScope[]>>;
};

/** A map entry the caller set, ignoring inherited names like "constructor". */
function ownValue<T>(
	map: Readonly<Record<string, T>> | undefined,
	key: string | undefined
): T | undefined {
	return map && key !== undefined && Object.hasOwn(map, key)
		? map[key]
		: undefined;
}

/** Every scope a key holds for this check: its own, the resource's, and what they imply. */
function grantedScopes(
	scopes: PermissionScope[] | undefined,
	options: ScopeCheckOptions = {}
): Set<PermissionScope> {
	const resourceScopes = ownValue(options.resources, options.resource) ?? [];
	const granted = new Set<PermissionScope>();
	const pending = [...(scopes ?? []), ...resourceScopes];
	for (let scope = pending.pop(); scope !== undefined; scope = pending.pop()) {
		if (!granted.has(scope)) {
			granted.add(scope);
			pending.push(...(ownValue(options.impliedScopes, scope) ?? []));
		}
	}
	return granted;
}

export function hasScope(
	scopes: PermissionScope[] | undefined,
	requiredScope: PermissionScope,
	options?: ScopeCheckOptions
): boolean {
	return grantedScopes(scopes, options).has(requiredScope);
}

export function hasAnyScope(
	scopes: PermissionScope[] | undefined,
	requiredScopes: PermissionScope[],
	options?: ScopeCheckOptions
): boolean {
	const granted = grantedScopes(scopes, options);
	return requiredScopes.some((scope) => granted.has(scope));
}

export function hasAllScopes(
	scopes: PermissionScope[] | undefined,
	requiredScopes: PermissionScope[],
	options?: ScopeCheckOptions
): boolean {
	const granted = grantedScopes(scopes, options);
	return requiredScopes.every((scope) => granted.has(scope));
}

/** @deprecated Use `hasScope` with `options.resources` instead */
export function hasScopeWithResources(
	globalScopes: PermissionScope[] | undefined,
	resources: Record<string, PermissionScope[]> | undefined,
	requiredScope: PermissionScope,
	options?: ScopeCheckOptions
): boolean {
	return hasScope(globalScopes, requiredScope, { ...options, resources });
}

/** @deprecated Use `hasAnyScope` with `options.resources` instead */
export function hasAnyScopeWithResources(
	globalScopes: PermissionScope[] | undefined,
	resources: Record<string, PermissionScope[]> | undefined,
	requiredScopes: PermissionScope[],
	options?: ScopeCheckOptions
): boolean {
	return hasAnyScope(globalScopes, requiredScopes, { ...options, resources });
}

/** @deprecated Use `hasAllScopes` with `options.resources` instead */
export function hasAllScopesWithResources(
	globalScopes: PermissionScope[] | undefined,
	resources: Record<string, PermissionScope[]> | undefined,
	requiredScopes: PermissionScope[],
	options?: ScopeCheckOptions
): boolean {
	return hasAllScopes(globalScopes, requiredScopes, { ...options, resources });
}
