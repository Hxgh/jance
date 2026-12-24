import { useLayoutEffect, useRef, useState } from "react";
import { getDraft, revertDraft, saveAllDrafts, useSaving } from "../core/drafts";
import { saveErrorMessage, useMessages } from "../core/i18n";

export type CloseRequest = {
  scope: "tabs" | "project" | "window" | "quit"; keys: string[]; proceed: () => void;
  onCancel?: () => void; deferDiscard?: boolean;
};
export type GuardClose = (request: CloseRequest) => void;

export function UnsavedDialog({ request, cancel }: { request: CloseRequest; cancel: () => void }) {
  const { scope, keys, proceed } = request;
  const t = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useSaving(keys) || saving;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
    return () => el.close();
  }, []);
  function dismiss() {
    cancel();
    request.onCancel?.();
  }
  function close() {
    cancel();
    proceed();
  }
  async function save() {
    setSaving(true);
    if (await saveAllDrafts(keys)) close();
    else { setFailed(true); setSaving(false); }
  }
  return <dialog ref={dialog} className="jance-confirm" aria-label={t("unsaved")}
    onCancel={event => { event.preventDefault(); if (!saving) dismiss(); }}>
    <h2 className="jance-confirm-title">
      <span>{t("saveQuestion")}</span>
      {keys.length > 1 && <span className="jance-confirm-count">{keys.length}</span>}
    </h2>
    <ul className="jance-confirm-list">
      {keys.map(key => {
        const draft = getDraft(key);
        return <li key={key} title={key}>
          <span className="dirty-dot" aria-hidden="true" />
          <span className="jance-confirm-path">{draft?.path || draft?.name || key}</span>
          {failed && draft?.dirty && <span className="jance-confirm-err">
            {saveErrorMessage(t, draft.conflict ? "conflict" : draft.saveError ?? "")}
          </span>}
        </li>;
      })}
    </ul>
    <footer className="jance-confirm-footer">
      <button type="button" className="jance-btn is-danger-ghost" disabled={busy} onClick={() => {
        if (!request.deferDiscard) keys.forEach(revertDraft);
        close();
      }}>
        {t(scope === "quit" ? "discardQuit" : scope === "window" ? "discardClose" : "dontSave")}
      </button>
      <div className="jance-confirm-actions">
        <button type="button" data-cancel className="jance-btn is-outline" disabled={saving} onClick={dismiss}>{t("cancel")}</button>
        <button type="button" className="jance-btn is-primary" disabled={busy} onClick={() => void save()}>
          {t(scope === "quit" ? "saveQuit" : scope === "window" ? "saveAllClose" : scope === "project" ? "saveClose" : "save")}
        </button>
      </div>
    </footer>
  </dialog>;
}
