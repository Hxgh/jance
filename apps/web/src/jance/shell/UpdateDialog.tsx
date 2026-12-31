import { useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import {
  bindDialogBackdropClose,
  formatBytes,
  formatShortDate,
  formatUpdateProgress,
  formatUpdateTrustLine,
  formatVersionTransition,
  renderReleaseNotes,
} from "../kit/panel";
import type { UpdateState } from "../core/bridge";
import { useMessages } from "../core/i18n";

export function UpdateDialog({
  state,
  currentVersion,
  onClose,
  onStartAutoInstall,
  onResume,
  onPause,
  onCancel,
  onInstall,
  onRetryCheck,
  onOpenReleases,
}: {
  state: UpdateState;
  currentVersion: string;
  onClose: () => void;
  onStartAutoInstall: () => void;
  onResume: () => void;
  onPause: () => void;
  onCancel: () => void;
  onInstall: () => void;
  onRetryCheck: () => void;
  onOpenReleases: (url?: string) => void;
}) {
  const t = useMessages();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const notesRef = useRef<HTMLDivElement>(null);
  const installingRef = useRef(state.status === "installing");
  installingRef.current = state.status === "installing";

  useLayoutEffect(() => {
    const el = dialogRef.current!;
    el.showModal();
    const stopBackdrop = bindDialogBackdropClose(el, () => !installingRef.current);
    return () => {
      stopBackdrop();
      if (el.open) el.close();
    };
  }, []);

  useEffect(() => {
    if ((state.status === "available" || state.status === "ready") && notesRef.current) {
      renderReleaseNotes(notesRef.current, state.notes, t("noNotes"));
    }
  }, [state, t]);

  const isZh = t("name") === "简策";
  const trustLine = formatUpdateTrustLine({
    license: "MIT",
    minisign: "required",
    locale: isZh ? "zh-CN" : "en",
  });
  const installing = state.status === "installing";
  const versionBadge =
    state.status === "available"
    || state.status === "downloading"
    || state.status === "paused"
    || state.status === "ready"
    || state.status === "installing"
    || state.status === "restart_required"
      ? formatVersionTransition(currentVersion, state.version)
      : state.status === "error" && state.version
        ? formatVersionTransition(currentVersion, state.version)
        : "";

  let title = t("updateTitle");
  let meta = "";
  let releaseUrl: string | undefined;

  if (state.status === "checking") {
    meta = `v${currentVersion}`;
  } else if (state.status === "available") {
    title = t("updateAvailable");
    meta = [formatShortDate(state.pub_date), formatBytes(state.total), trustLine].filter(Boolean).join(" · ");
    releaseUrl = state.release_url;
  } else if (state.status === "downloading") {
    title = t("downloadingUpdate");
  } else if (state.status === "paused") {
    title = t("downloadPaused");
  } else if (state.status === "ready") {
    title = t("updateReady");
    meta = [formatShortDate(state.pub_date), formatBytes(state.size), trustLine].filter(Boolean).join(" · ");
    releaseUrl = state.release_url;
  } else if (state.status === "installing") {
    title = t("installingUpdate");
  } else if (state.status === "restart_required") {
    title = t("restartRequiredTitle");
  } else if (state.status === "error") {
    title = state.stage === "download"
      ? t("updateDownloadFailed")
      : state.stage === "install"
        ? t("updateInstallFailed")
        : t("updateFailed");
  }

  const prog = state.status === "downloading" || state.status === "paused" ? formatUpdateProgress(state) : null;
  const errorMessage = state.status === "error"
    ? state.message === "unsaved_changes"
      ? t("unsavedUpdateBlocked")
      : state.message
    : "";

  return (
    <dialog
      ref={dialogRef}
      className="kit-dialog kit-modal"
      aria-labelledby="janceUpdateModalTitle"
      onCancel={event => {
        if (installingRef.current) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <div className="kit-modal-head">
          <div className="kit-modal-title-row">
            <strong id="janceUpdateModalTitle">{title}</strong>
            {versionBadge && <span className="kit-badge">{versionBadge}</span>}
          </div>
          {meta && <span className="kit-modal-meta">{meta}</span>}
        </div>
        {!installing && (
          <button
            type="button"
            className="kit-icon-btn ghost"
            aria-label={t("dismiss")}
            onClick={onClose}
          >
            <X />
          </button>
        )}
      </header>

      <div className="kit-modal-body">
        {state.status === "checking" && (
          <div className="kit-progress-box">
            <div className="kit-progress-meta"><span>{t("checkingUpdate")}</span></div>
            <div className="kit-progress-track"><div className="kit-progress-fill indeterminate" /></div>
          </div>
        )}

        {state.status === "available" && <div ref={notesRef} className="kit-notes" />}

        {(state.status === "downloading" || state.status === "paused") && prog && (
          <div className="kit-progress-box">
            <div className="kit-progress-meta">
              <span>{[prog.percent !== null ? `${prog.percent}%` : "", prog.transferred].filter(Boolean).join(" · ")}</span>
              <span>{prog.speed}</span>
            </div>
            <div className="kit-progress-track">
              <div
                className={state.status === "downloading" && prog.percent === null ? "kit-progress-fill indeterminate" : "kit-progress-fill"}
                style={prog.percent !== null ? { width: `${prog.percent}%` } : state.status === "paused" ? { width: "0%" } : undefined}
              />
            </div>
          </div>
        )}

        {state.status === "ready" && (
          <>
            <div className="kit-notice">{t("updateReadyNote")}</div>
            <div ref={notesRef} className="kit-notes" />
          </>
        )}

        {state.status === "installing" && (
          <div className="kit-progress-box">
            <div className="kit-progress-meta"><span>{t("installingUpdate")}</span></div>
            <div className="kit-progress-track"><div className="kit-progress-fill indeterminate" /></div>
          </div>
        )}

        {state.status === "restart_required" && (
          <div className="kit-notice">{t("restartRequiredDesc")}</div>
        )}

        {state.status === "error" && (
          <div className="kit-notice" data-tone="error">{errorMessage}</div>
        )}
      </div>

      <footer>
        <button type="button" className="kit-btn ghost" onClick={() => onOpenReleases(releaseUrl)}>
          GitHub Releases
        </button>
        <div className="kit-modal-actions">
          {state.status === "checking" && (
            <button type="button" className="kit-btn" onClick={onClose}>{t("dismiss")}</button>
          )}
          {state.status === "available" && (
            <>
              <button type="button" className="kit-btn" onClick={onClose}>{t("later")}</button>
              <button type="button" className="kit-btn primary" onClick={onStartAutoInstall}>{t("updateAndRestart")}</button>
            </>
          )}
          {state.status === "downloading" && (
            <>
              <button type="button" className="kit-btn ghost" onClick={onCancel}>{t("cancel")}</button>
              <button type="button" className="kit-btn" onClick={onPause}>{t("pauseUpdate")}</button>
            </>
          )}
          {state.status === "paused" && (
            <>
              <button type="button" className="kit-btn ghost" onClick={onCancel}>{t("cancel")}</button>
              <button type="button" className="kit-btn primary" onClick={onResume}>{t("resumeUpdate")}</button>
            </>
          )}
          {state.status === "ready" && (
            <>
              <button type="button" className="kit-btn" onClick={onClose}>{t("later")}</button>
              <button type="button" className="kit-btn primary" onClick={onInstall}>{t("installAndRestart")}</button>
            </>
          )}
          {state.status === "restart_required" && (
            <button type="button" className="kit-btn primary" onClick={onClose}>{t("dismiss")}</button>
          )}
          {state.status === "error" && (
            <>
              <button type="button" className="kit-btn" onClick={onClose}>{t("dismiss")}</button>
              <button
                type="button"
                className="kit-btn primary"
                onClick={state.stage === "download" ? onResume : state.stage === "install" ? onInstall : onRetryCheck}
              >
                {t("retry")}
              </button>
            </>
          )}
        </div>
      </footer>
    </dialog>
  );
}
