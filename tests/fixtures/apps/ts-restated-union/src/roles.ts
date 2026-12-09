export type Role = "admin" | "editor" | "viewer" | "guest" | "owner";

export enum Status {
  Draft = "draft",
  Live = "live",
  Archived = "archived",
}

export const routes = { home: "/", about: "/about", pricing: "/pricing" } as const;
