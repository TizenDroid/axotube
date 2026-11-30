// Marks the runtime as managed by FeatureRegistry so registered feature modules
// skip top-level auto-init and defer lifecycle strictly to FeatureRegistry.
if (typeof window !== "undefined" && window) {
  window.__AXOTUBE_REGISTRY_MANAGED__ = true;
}
