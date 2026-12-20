// @ts-nocheck
import { useRoute as currentRoute } from "#app";

export default defineNuxtRouteMiddleware(() => {
  const route = currentRoute();
  if (!route.meta.public) {
    navigateTo("/login");
  }
});
