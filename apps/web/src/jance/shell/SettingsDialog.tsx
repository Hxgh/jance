import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Info, Keyboard, SlidersHorizontal } from "lucide-react";
import { setAppearance } from "~/hooks/useTheme";
import { sections } from "../kit/panel";
import type { ThemeMode } from "../kit/settings";
import { getQuitOnLastWindow, setQuitOnLastWindow, getExternalFileOpenMode, setExternalFileOpenMode, type ExternalFileOpenMode } from "../core/bridge";
import { setDrawerSide, useDrawerSide, type DrawerSide } from "../core/layout";
import { useMessages } from "../core/i18n";
import { ShortcutSettings } from "./ShortcutSettings";
import { version } from "../../../../../package.json";

const mac = /Mac/.test(navigator.platform);

export function SettingsDialog({ locale, theme, changeLocale, close }: {
  locale: string; theme: ThemeMode; changeLocale: (locale: string) => void; close: () => void;
}) {
  const t = useMessages();
  const drawerSide = useDrawerSide();
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<ExternalFileOpenMode>();
  const [quit, setQuit] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const report = (detail: unknown) => window.dispatchEvent(new CustomEvent("file-error", { detail }));
  useEffect(() => {
    void getExternalFileOpenMode().then(setMode, report);
    if (mac) void getQuitOnLastWindow().then(setQuit, report);
  }, []);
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
    onPointerDown={event => { if (event.target === event.currentTarget) close(); }}>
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
                <div>{t("name")}</div>
                <p>Hxgh/jance</p>
              </div>
              <span className="kit-badge about-version">v{version}</span>
            </div>
            <div className="kit-row">
              <div>
                <div>{t("license")}</div>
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
