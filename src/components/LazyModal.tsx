import { useEffect, useState } from "preact/hooks";
import type { ComponentType } from "preact";

interface LazyModalProps<P extends Record<string, any>> {
  loader: () => Promise<ComponentType<P>>;
  componentProps: P;
  label?: string;
}

/**
 * Zero-dependency Preact dynamic import() wrapper so heavy modals
 * (`SettingsModal`, `AdminModal`) compile into separate async Vite chunks.
 */
export function LazyModal<P extends Record<string, any>>({
  loader,
  componentProps,
  label = "Loading…",
}: LazyModalProps<P>) {
  const [Comp, setComp] = useState<ComponentType<P> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loader()
      .then((Loaded) => {
        if (!cancelled) setComp(() => Loaded);
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [loader]);

  if (err) {
    return (
      <div className="modal-backdrop">
        <div className="modal" role="alert">
          <div className="banner danger">Failed to load dialog: {err}</div>
        </div>
      </div>
    );
  }
  if (!Comp) {
    return (
      <div className="modal-backdrop">
        <div className="modal" role="status" aria-live="polite" style={{ padding: "24px", textAlign: "center" }}>
          <span className="muted">{label}</span>
        </div>
      </div>
    );
  }
  return <Comp {...componentProps} />;
}
