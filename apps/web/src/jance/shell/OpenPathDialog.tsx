import { useLayoutEffect, useRef, useState } from "react";
import { TextCursorInput } from "lucide-react";
import { errorMessage, useMessages } from "../core/i18n";

export function OpenPathDialog({ folder, submit, close }: {
  folder: boolean;
  submit: (raw: string) => Promise<void>;
  close: () => void;
}) {
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const title = t("openPath");

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);

  async function run() {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await submit(value);
      close();
    } catch (reason) {
      setError(reason);
      setBusy(false);
    }
  }

  return <dialog className="finder" ref={dialog} aria-label={title} onCancel={close}
    onPointerDown={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") { e.preventDefault(); void run(); }
    }}>
    <div className="find-input">
      <TextCursorInput />
      <input aria-label={title} placeholder={t(folder ? "openPathRelativePlaceholder" : "openPathPlaceholder")}
        maxLength={4096} autoComplete="off" spellCheck={false} value={value} readOnly={busy}
        onChange={e => { setValue(e.target.value); setError(undefined); }} />
      <kbd>Esc</kbd>
    </div>
    <div className="find-results" role="status" aria-live="polite">
      {error != null && <div className="message error">{errorMessage(t, error)}</div>}
    </div>
  </dialog>;
}
