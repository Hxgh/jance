import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Info, Keyboard, SlidersHorizontal } from "lucide-react";
import { setAppearance } from "~/hooks/useTheme";
import { formatUpdateTrustLine, formatVersionTransition, renderReleaseNotes, sections } from "../kit/panel";
import type { ThemeMode } from "../kit/settings";
import { checkForUpdates, openDefaultAppsSettings, openReleasePage, getQuitOnLastWindow, setQuitOnLastWindow, getExternalFileOpenMode, setExternalFileOpenMode, type ExternalFileOpenMode, type UpdateCheckResult } from "../core/bridge";
import { setDrawerSide, useDrawerSide, type DrawerSide } from "../core/layout";
import { useMessages } from "../core/i18n";
import { ShortcutSettings } from "./ShortcutSettings";
import { version } from "../../../../../package.json";

const mac = /Mac/.test(navigator.platform);
const win = /Win/.test(navigator.platform);

export function SettingsDialog({ locale, theme, changeLocale, close }: {
  locale: string; theme: ThemeMode; changeLocale: (locale: string) => void; close: () => void;
}) {
  const t = useMessages();
  const drawerSide = useDrawerSide();
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const [mode, setMode] = useState<ExternalFileOpenMode>();
  const [quit, setQuit] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const notesRef = useRef<HTMLDivElement>(null);
  const report = (detail: unknown) => window.dispatchEvent(new CustomEvent("file-error", { detail }));
  useEffect(() => {
    mounted.current = true;
    void getExternalFileOpenMode().then(setMode, report);
    if (mac) void getQuitOnLastWindow().then(setQuit, report);
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (updateResult?.status === "available" && notesRef.current) {
      renderReleaseNotes(notesRef.current, updateResult.notes, t("noNotes"));
    }
  }, [updateResult, t]);
  async function handleCheckUpdate() {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const result = await checkForUpdates();
      if (mounted.current) setUpdateResult(result);
    } catch (err) {
      if (mounted.current) {
        setUpdateResult(null);
        const detail = err instanceof Error ? err.message : typeof err === "string" ? err : "";
        setUpdateError(detail || t("updateFailed"));
      }
    } finally {
      if (mounted.current) setCheckingUpdate(false);
    }
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const stopNav = sections(el);
    return () => {
      stopNav();
      if (el.open) el.close();
    };
  }, []);
  async function chooseMode(next: ExternalFileOpenMode) {
    setPending(true);
    try { await setExternalFileOpenMode(next); setMode(next); }
    catch (error) { report(error); }
    finally { setPending(false); }
  }

  return <dialog ref={dialog} className="kit-dialog kit-panel" aria-labelledby="janceSettingsTitle"
    onCancel={event => {
      event.preventDefault();
      if (dialog.current?.querySelector('[data-shortcut-recording="true"]')) return;
      close();
    }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header>
      <strong id="janceSettingsTitle">{t("settings")}</strong>
      <button type="button" onClick={close}>{t("done")}</button>
    </header>
    <div className="kit-content">
      <nav aria-label={t("settings")}>
        <button type="button" data-section="sec-general"><SlidersHorizontal /><span>{t("general")}</span></button>
        <button type="button" data-section="sec-shortcuts"><Keyboard /><span>{t("shortcuts")}</span></button>
        <button type="button" data-section="sec-about"><Info /><span>{t("about")}</span></button>
      </nav>
      <div className="kit-scroll">
        <section id="sec-general">
          <h2>{t("general")}</h2>
          <div className="kit-group">
            <div className="kit-row">
              <div>
                <div>{t("appearance")}</div>
                <p>{t("appearanceDesc")}</p>
              </div>
              <div className="kit-select">
                <select aria-label={t("appearance")} value={theme} onChange={event => setAppearance(event.target.value as ThemeMode)}>
                  {(["system","light","dark"] as const).map(value => <option key={value} value={value}>{t(value)}</option>)}
                </select>
                <ChevronDown />
              </div>
            </div>
            <div className="kit-row">
              <div>
                <div>{t("language")}</div>
                <p>{t("languageDesc")}</p>
              </div>
              <div className="kit-select">
                <select aria-label={t("language")} value={locale} onChange={event => changeLocale(event.target.value)}>
                  <option value="system">{t("system")}</option>
                  <option value="zh-CN">简体中文</option>
                  <option value="en">English</option>
                </select>
                <ChevronDown />
              </div>
            </div>
            <div className="kit-row">
              <div>
                <div>{t("drawerSide")}</div>
                <p>{t("drawerSideDesc")}</p>
              </div>
              <div className="kit-select">
                <select aria-label={t("drawerSide")} value={drawerSide} onChange={event => setDrawerSide(event.target.value as DrawerSide)}>
                  <option value="left">{t("drawerLeft")}</option>
                  <option value="right">{t("drawerRight")}</option>
                </select>
                <ChevronDown />
              </div>
            </div>
            <div className="kit-row">
              <div>
                <div>{t("externalOpenMode")}</div>
                <p>{t("externalOpenModeDesc")}</p>
              </div>
              <div className="kit-select">
                <select aria-label={t("externalOpenMode")} value={mode ?? ""} disabled={!mode || pending}
                  onChange={event => void chooseMode(event.target.value as ExternalFileOpenMode)}>
                  {!mode && <option value="">{t("loading")}</option>}
                  {(["documentWindow","activeWindow","newWindow"] as const).map(value =>
                    <option key={value} value={value}>{t(value)}</option>)}
                </select>
                <ChevronDown />
              </div>
            </div>
            {win && <div className="kit-row">
              <div>
                <div>{t("defaultApps")}</div>
                <p>{t("defaultAppsDesc")}</p>
              </div>
              <button type="button" className="kit-btn" onClick={() => void openDefaultAppsSettings().catch(report)}>
                {t("openSystemSettings")}
              </button>
            </div>}
            {mac && <div className="kit-row">
              <div>
                <div>{t("quitOnLastWindow")}</div>
                <p>{t("quitOnLastWindowDesc")}</p>
              </div>
              <input type="checkbox" role="switch" aria-label={t("quitOnLastWindow")}
                checked={quit ?? false} disabled={quit === undefined || pending}
                onChange={event => {
                  const next = event.target.checked;
                  setPending(true);
                  void setQuitOnLastWindow(next).then(() => setQuit(next), report).finally(() => setPending(false));
                }} />
            </div>}
          </div>
        </section>

        <section id="sec-shortcuts">
          <h2>{t("shortcuts")}</h2>
          <ShortcutSettings />
        </section>

        <section id="sec-about">
          <h2>{t("about")}</h2>
          <div className="kit-group">
            <div className="kit-row">
              <div>
                <div className="flex items-center gap-2">
                  <span>{t("name")}</span>
                  <span className="kit-badge about-version">v{version}</span>
                </div>
                <p data-tone={updateError ? "error" : undefined}>
                  {updateError
                    ? t("updateFailed")
                    : updateResult?.status === "up_to_date"
                      ? t("upToDate")
                      : "Hxgh/jance"}
                </p>
              </div>
              <button type="button" className="kit-btn" disabled={checkingUpdate} onClick={() => void handleCheckUpdate()}>
                {t(checkingUpdate ? "checkingUpdate" : updateError ? "retry" : "checkUpdate")}
              </button>
            </div>
            {updateError && <div className="kit-row">
              <div className="kit-notice col-span-full" data-tone="error">
                {updateError === t("updateFailed") ? updateError : `${t("updateFailed")}: ${updateError}`}
              </div>
            </div>}
            {updateResult?.status === "available" && <div className="kit-row">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span>{t("updateAvailable")}</span>
                  <span className="kit-badge">{formatVersionTransition(version, updateResult.version)}</span>
                </div>
                <p>{formatUpdateTrustLine({ license: "MIT", minisign: "optional", locale: t("name") === "简策" ? "zh-CN" : "en" })}</p>
                <div ref={notesRef} className="kit-notes" />
              </div>
              <button type="button" className="kit-btn primary" onClick={() => void openReleasePage(updateResult.release_url).catch(report)}>
                {t("downloadUpdate")}
              </button>
            </div>}
            {updateResult?.status !== "available" && <div className="kit-row">
              <div>
                <div>{t("releasesPage")}</div>
                <p className="mono">github.com/Hxgh/jance/releases</p>
              </div>
              <button type="button" className="kit-btn" onClick={() => void openReleasePage().catch(report)}>
                GitHub Releases
              </button>
            </div>}
            <div className="kit-row">
              <div>
                <div>{t("license")}</div>
                <p>Jance · © 2026 Jance contributors · MIT</p>
                <p>T3 Code · © 2026 T3 Tools Inc. · MIT</p>
                <p>tauri-kit · © 2026 Tauri Kit contributors · MIT</p>
                <p>Pierre Diffs &amp; Trees · BetterOffice · PDF.js · Tauri · React</p>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </dialog>;
}
