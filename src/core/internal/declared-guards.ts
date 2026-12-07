import picomatch from "picomatch";
import { doctorInternalDiagnostics } from "../internal-diagnostic-handles.js";
import type { DeclaredGuard, ProjectInfo } from "../primitives.js";
import { isRecord } from "./utils.js";

export function validateConfigGuards(guards: unknown, nuxtConfigManifest?: string): void {
  if (guards === undefined) return;
  const invalid = (reason: string, index?: number) =>
    Object.assign(doctorInternalDiagnostics.DOC0035({ field: "guards", index, reason }), {
      nuxtConfigManifest,
    });
  if (!Array.isArray(guards)) throw invalid("`guards` must be an array.");
  for (const [index, entry] of Array.from(guards as unknown[]).entries()) {
    if (!isRecord(entry)) throw invalid("each guard must be an object.", index);
    const routes = typeof entry.routes === "string" ? [entry.routes] : entry.routes;
    if (
      !Array.isArray(routes) ||
      routes.length === 0 ||
      !routes.every((route) => typeof route === "string" && route.startsWith("/"))
    )
      throw invalid(
        "`routes` must be a route glob starting with /, or a non-empty array of them.",
        index,
      );
    if (typeof entry.guard !== "string" || !/^[A-Za-z_$][\w$]*$/.test(entry.guard))
      throw invalid("`guard` must be the name of the guard function, such as requireAdmin.", index);
    if (
      entry.methods !== undefined &&
      (!Array.isArray(entry.methods) ||
        !entry.methods.every((method) => typeof method === "string" && method.length > 0))
    )
      throw invalid('`methods` must be an array of HTTP methods, such as ["POST"].', index);
  }
}

/** The names of every Declared Guard, so Rules that recognize guards by name know them too. */
export function declaredGuardNames(project: ProjectInfo): string[] {
  return (project.guards ?? []).map(({ guard }) => guard);
}

export function guardRoutes(guard: DeclaredGuard): string[] {
  return typeof guard.routes === "string" ? [guard.routes] : guard.routes;
}

/**
 * Whether `guard` covers a route and method. A route without a method handles every method, so
 * any declaration for its path covers it.
 */
export function guardCoversRoute(guard: DeclaredGuard, route: string, method?: string): boolean {
  if (method && guard.methods && !guard.methods.some((item) => item.toUpperCase() === method))
    return false;
  return guardRoutes(guard).some((glob) => picomatch(glob, { dot: true })(route));
}

export function declaredGuardsFor(
  project: ProjectInfo,
  route: string,
  method?: string,
): DeclaredGuard[] {
  return (project.guards ?? []).filter((guard) => guardCoversRoute(guard, route, method));
}
