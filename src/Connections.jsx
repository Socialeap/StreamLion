import { useEffect, useState, useRef } from "react";
import BackupPanel from "./BackupPanel.jsx";
import SupportPanel from "./SupportPanel.jsx";
import SectionHeading from "./SectionHeading.jsx";
import { CalendarDays, FolderSync, HardDrive, FolderOpen } from "lucide-react";
import { fetchRead } from "./network.js";
import {
  connectGoogle,
  forgetGoogleConnection,
  startPersistentGoogle,
  googleCalendarSettings,
  connectGoogleCalendar,
  disableGoogleCalendar,
  googleAccount,
  googleFolderId,
  googleFolderLocation,
  ensureGoogleFolder,
  rememberGoogleFolder,
  moveWorkbookToFolder,
  createWorkbook,
  pickWorkbook,
  readWorkbook,
  hasGoogleSession,
} from "./google";
const localGoogleConfig = {
  clientId: import.meta.env?.VITE_GOOGLE_CLIENT_ID || "",
  apiKey: import.meta.env?.VITE_GOOGLE_PICKER_API_KEY || "",
  appId: import.meta.env?.VITE_GOOGLE_PROJECT_NUMBER || "",
};
export default function Connections({
  bookId,
  googleConnected = false,
  recordStatus,
  onRefresh,
  onWorkbook,
  onDisconnect,
  onSignOut,
  busyCapture,
  onRestore,
  restoreError,
  siteCopy,
  onSiteCopy,
  onBackupBusy,
  onBackupRestored,
  onConnectionBusy,
  onContinue,
  accountPage = false,
  calendarReturn,
}) {
  const PageTitle = accountPage ? "h2" : "h1";
  const [error, setError] = useState(""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [configLoading, setConfigLoading] = useState(true),
    [configLoadError, setConfigLoadError] = useState(false),
    [configAttempt, setConfigAttempt] = useState(0),
    [googleConfig, setGoogleConfig] = useState(null);
  const connected = hasGoogleSession();
  const calendar = googleCalendarSettings();
  const [showCalendarReturn, setShowCalendarReturn] = useState(calendarReturn);
  const [folderId, setFolderId] = useState(googleFolderId());
  const [createdSelection, setCreatedSelection] = useState("");
  const [folderDetails, setFolderDetails] = useState(null);
  const [folderDetailsError, setFolderDetailsError] = useState("");
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderAttempt, setFolderAttempt] = useState(0);
  const account = googleAccount();
  const details =
    connected &&
    folderDetails?.id === folderId &&
    folderDetails.account === account
      ? folderDetails
      : null;
  useEffect(() => {
    let current = true;
    setFolderDetails(null);
    setFolderDetailsError("");
    setFolderLoading(Boolean(connected && folderId));
    if (connected && folderId) {
      googleFolderLocation(folderId)
        .then((result) => {
          if (current) setFolderDetails({ ...result, account });
        })
        .catch(() => {
          if (current)
            setFolderDetailsError(
              "Couldn’t check this folder’s name and location. Your selection and files are kept.",
            );
        })
        .finally(() => {
          if (current) setFolderLoading(false);
        });
    }
    return () => {
      current = false;
    };
  }, [connected, folderId, account, folderAttempt]);
  const createdWorkbook = useRef(null);
  useEffect(() => {
    setFolderId(googleFolderId());
  }, [connected, bookId]);

  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    async function loadGoogleConfig() {
      setConfigLoading(true);
      setConfigLoadError(false);
      try {
        const response = await fetchRead("/api/google-config", {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Google settings unavailable");
        const config = await response.json();
        if (
          !config ||
          typeof config !== "object" ||
          typeof config.clientId !== "string" ||
          typeof config.apiKey !== "string" ||
          typeof config.appId !== "string"
        ) {
          throw new Error("Google settings response was invalid");
        }
        if (current) {
          setGoogleConfig({
            clientId: config.clientId,
            apiKey: config.apiKey,
            appId: config.appId,
            persistentEnabled: config.persistentEnabled === true,
          });
        }
      } catch {
        // Vite dev has no Pages Function, so local QA can use .env.local.
        if (current && import.meta.env?.DEV) {
          setGoogleConfig(localGoogleConfig);
        } else if (current) {
          setGoogleConfig(null);
          setConfigLoadError(true);
        }
      } finally {
        if (current) setConfigLoading(false);
      }
    }
    loadGoogleConfig();
    return () => {
      current = false;
      controller.abort();
    };
  }, [configAttempt]);

  async function act(fn) {
    setBusy(true);
    onConnectionBusy?.(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setFolderId(googleFolderId());
      setBusy(false);
      onConnectionBusy?.(false);
    }
  }
  async function open(id, message = "Workbook verified. Project records stay in Google.") {
    if (!id) return;
    const data = await readWorkbook(id);
    await onWorkbook(id, data);
    setStatus(message);
  }
  return (
    <>
      <header className="page-head">
        <div>
          <PageTitle>Connections</PageTitle>
          <p>Your records in Google. Your workspace in StreamLion.</p>
        </div>
      </header>
      <section
        className="editor section-card"
        aria-label="Google Sheets & Drive"
      >
        <SectionHeading icon={FolderSync}>Google Sheets & Drive</SectionHeading>
        {!(googleConnected && bookId) && (
          <ol className="google-setup-steps" aria-label="Google setup steps">
            <li>
              Sign in with the Google account you want to use for your projects.
              Connect Google opens Google's sign-in and consent screen.
            </li>
            <li>
              Create a workbook or choose an existing StreamLion workbook. Your
              Google account owns these records.
            </li>
            <li>
              Once the workbook is verified, return to Projects. Use this same
              account to reopen your work on another device.
            </li>
          </ol>
        )}
        {!connected && (
          <p className="hint">
            You are not signed in. Device-only records have not been sent to
            Google. Connecting does not automatically move them.
          </p>
        )}
        {googleConnected && bookId && onContinue && (
          <button disabled={busy || busyCapture} onClick={onContinue}>
            Continue to projects
          </button>
        )}
        {!(connected && bookId) && (
          <p>
            {googleConfig?.persistentEnabled
              ? "Connect Google once, then choose where your projects will be saved. We'll reopen your saved workbook when you return."
              : "Connect Google and choose or create the workbook for your projects."}
          </p>
        )}
        {bookId && (
          <div className="connection-records">
            <div>
              <strong>
                {googleConnected
                  ? "Google records connected"
                  : siteCopy
                    ? "Saved site copy"
                    : "Reconnect to refresh records"}
              </strong>
              {siteCopy && !googleConnected && (
                <p className="hint">
                  Last checked {new Date(siteCopy.verifiedAt).toLocaleString()}
                </p>
              )}
              {recordStatus && <p role="status">{recordStatus}</p>}
            </div>
            <button
              className="primary"
              disabled={busy || busyCapture || !connected || !onRefresh}
              onClick={() => act(() => onRefresh())}
            >
              <FolderSync size={20} aria-hidden="true" />
              {busy ? "Refreshing…" : "Refresh from Google"}
            </button>
          </div>
        )}
        {configLoading && <p role="status">Loading Google connection…</p>}
        {!configLoading && configLoadError && (
          <div className="error" role="alert">
            <p>
              Couldn’t load Google connection settings. Check your connection
              and try again.
            </p>
            <button
              type="button"
              disabled={busy || busyCapture}
              onClick={() => setConfigAttempt((attempt) => attempt + 1)}
            >
              Retry
            </button>
          </div>
        )}
        {!configLoading && !configLoadError && !googleConfig?.clientId && (
          <p role="status" className="error">
            Google connection setup is incomplete for this StreamLion app. The
            app owner needs to finish its Google setup.
          </p>
        )}
        {!configLoading &&
          googleConfig?.clientId &&
          (!googleConfig.apiKey || !googleConfig.appId) && (
            <p role="status" className="hint">
              Choosing an existing workbook is temporarily unavailable. You can
              still connect Google and create a workbook.
            </p>
          )}
        {googleAccount() && <p>Connected as {googleAccount()}</p>}
        {connected && onSignOut && (
          <div>
            <button disabled={busy || busyCapture} onClick={onSignOut}>
              Sign out on this device
            </button>
            <p className="hint">
              Keeps your records, drafts, other devices and background
              coordination access.
            </p>
          </div>
        )}
        {restoreError && (
          <div role="alert">
            <p>{restoreError}</p>
            <button
              disabled={busy || busyCapture}
              onClick={() =>
                act(async () => {
                  await onRestore();
                })
              }
            >
              Retry saved connection
            </button>
          </div>
        )}
        <div className="actions">
          <button
            className={connected ? undefined : "primary"}
            disabled={
              busy || busyCapture || configLoading || !googleConfig?.clientId
            }
            onClick={() =>
              act(async () => {
                createdWorkbook.current = null;
                if (googleConfig.persistentEnabled) {
                  startPersistentGoogle();
                  return;
                }
                onDisconnect(true);
                await connectGoogle(googleConfig.clientId);
                if (bookId) {
                  await open(bookId);
                } else {
                  setStatus("Connected. Create or select a workbook.");
                }
              })
            }
          >
            {connected && googleConfig?.persistentEnabled
              ? "Switch Google account"
              : "Connect Google"}
          </button>
          <button
            disabled={busy || busyCapture || !connected}
            onClick={() =>
              act(async () => {
                setCreatedSelection("");
                const b = createdWorkbook.current || (await createWorkbook());
                createdWorkbook.current = b;
                await moveWorkbookToFolder(b.spreadsheetId);
                await open(b.spreadsheetId, "");
                setCreatedSelection(b.spreadsheetId);
                createdWorkbook.current = null;
              })
            }
          >
            {createdWorkbook.current && error ? "Finish workbook setup" : "Create workbook"}
          </button>
          <button
            disabled={
              busy ||
              busyCapture ||
              !connected ||
              configLoading ||
              !googleConfig?.apiKey ||
              !googleConfig?.appId
            }
            onClick={() =>
              act(async () => open(await pickWorkbook(googleConfig)))
            }
          >
            {bookId && connected ? "Switch workbook" : "Choose workbook"}
          </button>
          {connected && (
            <button
              disabled={busy || busyCapture}
              onClick={() =>
                act(async () => {
                  createdWorkbook.current = null;
                  await forgetGoogleConnection();
                  onDisconnect();
                  setStatus(
                    "Disconnected. Google records removed from this view; device drafts remain available when you reconnect to their workbook.",
                  );
                })
              }
            >
              Disconnect
            </button>
          )}
        </div>
        {connected && createdSelection && bookId === createdSelection && (
          <div>
            <p role="status">Workbook created and selected.</p>
            <a href="/api/client-requests">Open Client requests</a>
          </div>
        )}
        {connected && (
          <section className="google-folder" aria-label="StreamLion folder">
            <h3
              className="icon-label"
              title="Your home for StreamLion workbooks and project files in Google Drive."
            >
              <FolderOpen size={20} aria-hidden="true" />
              StreamLion folder
            </h3>
            <p>
              {folderId
                ? "This folder will reopen with your saved Google connection. New workbooks and project files go here."
                : "Set up one home for your workbooks and project files. Creating a workbook also sets this up for you."}
            </p>
            {folderId && (
              <div
                className="google-folder-details"
                aria-label="Selected folder details"
              >
                {details ? (
                  <>
                    <p className="hint">Selected folder</p>
                    <strong className="google-folder-name">
                      {details.name}
                    </strong>
                    <dl>
                      <dt>
                        {details.complete
                          ? "Location"
                          : "Known location (partial)"}
                      </dt>
                      <dd>
                        {details.complete ? "" : "… / "}
                        {details.location}
                      </dd>
                    </dl>
                    {!details.complete && (
                      <p className="hint">
                        Google hasn’t shared the full parent-folder path with
                        StreamLion. Open the folder in Drive to check the
                        complete location.
                      </p>
                    )}
                  </>
                ) : folderDetailsError ? (
                  <p role="status">{folderDetailsError}</p>
                ) : (
                  <p role="status">Checking folder name and location…</p>
                )}
                <p className="hint">Drive address</p>
                <a
                  href={`https://drive.google.com/drive/folders/${folderId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  https://drive.google.com/drive/folders/{folderId}
                </a>
                <button
                  type="button"
                  disabled={busy || busyCapture || folderLoading}
                  onClick={() => setFolderAttempt((n) => n + 1)}
                >
                  {folderLoading
                    ? "Checking folder details…"
                    : details
                      ? "Refresh folder details"
                      : "Retry folder details"}
                </button>
              </div>
            )}
            <div className="actions">
              {!folderId && (
                <button
                  disabled={busy || busyCapture}
                  onClick={() =>
                    act(async () => {
                      setFolderId(await ensureGoogleFolder());
                      setStatus(
                        "StreamLion folder is ready. Choose an existing workbook or create one here.",
                      );
                    })
                  }
                >
                  Set up StreamLion folder
                </button>
              )}
              <button
                disabled={
                  busy ||
                  busyCapture ||
                  configLoading ||
                  !googleConfig?.apiKey ||
                  !googleConfig?.appId
                }
                onClick={() =>
                  act(async () => {
                    const id = await pickWorkbook(googleConfig, true);
                    if (id) {
                      await rememberGoogleFolder(id);
                      setFolderId(id);
                      setStatus(
                        "Folder saved. Existing workbooks and files stay where they are.",
                      );
                    }
                  })
                }
              >
                {folderId ? "Change folder" : "Use an existing folder"}
              </button>
              {folderId && bookId && (
                <button
                  disabled={busy || busyCapture}
                  onClick={() =>
                    act(async () => {
                      if (
                        !window.confirm(
                          "Move the selected workbook into your StreamLion folder? It will inherit that folder’s sharing settings. Existing project files stay where they are.",
                        )
                      )
                        return;
                      await moveWorkbookToFolder(bookId);
                      setStatus("Workbook is in your StreamLion folder.");
                    })
                  }
                >
                  Move selected workbook here
                </button>
              )}
            </div>
            <p className="hint">
              Use the workbook chooser to open an existing Sheet, even if it is
              already in this folder. Changing folders does not move previous
              project files.
            </p>
          </section>
        )}
        {createdWorkbook.current && error && (
          <p>
            A workbook was created. Choose Finish workbook setup to use it,
            or{" "}
            <a
              href={`https://docs.google.com/spreadsheets/d/${createdWorkbook.current.spreadsheetId}/edit`}
              target="_blank"
              rel="noreferrer"
            >
              open it in Google
            </a>
            .
          </p>
        )}
        {bookId && !connected && (
          <p role="status" className="hint">
            Your workbook is remembered on this device. Reconnect Google to load
            it before saving a project there.
          </p>
        )}
        {bookId && (
          <p>
            <a
              href={`https://docs.google.com/spreadsheets/d/${bookId}/edit`}
              target="_blank"
              rel="noreferrer"
            >
              Open selected workbook ↗
            </a>
          </p>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {status && <p role="status">{status}</p>}
        <p className="hint">
          Your projects and field records stay in your Google workbook and
          Drive. You control access to the files you create or choose.
        </p>
      </section>
      {calendar.available && (
        <section className="editor section-card">
          <SectionHeading icon={CalendarDays} tone="blue">
            Google Calendar
          </SectionHeading>
          <p>
            Sync confirmed visits to the primary calendar for {account}. Each
            private event includes the checked address, directions, and any
            on-site contact or arrival details. Edit the visit in StreamLion to
            update or cancel the event. Calendar reserves one hour when the end
            time is blank.
          </p>
          {showCalendarReturn === "cancelled" && (
            <p role="status">Calendar access wasn’t granted.</p>
          )}
          {showCalendarReturn === "failed" && (
            <p role="alert">
              Calendar couldn’t connect. Try again with {account}.
            </p>
          )}
          {calendar.connected ? (
            <>
              <p role="status">Automatic calendar events are on.</p>
              <button
                disabled={busy || busyCapture}
                onClick={() =>
                  act(async () => {
                    await disableGoogleCalendar();
                    setShowCalendarReturn("");
                  })
                }
              >
                Turn off automatic calendar events
              </button>
            </>
          ) : (
            <button
              disabled={busy || busyCapture}
              onClick={connectGoogleCalendar}
            >
              Connect Google Calendar
            </button>
          )}
        </section>
      )}
      {bookId && onSiteCopy && (
        <section className="editor section-card site-copy-control">
          <SectionHeading icon={HardDrive} tone="blue">
            Site copy on this device
          </SectionHeading>
          <p>
            {siteCopy
              ? `Workbook copy checked ${new Date(siteCopy.verifiedAt).toLocaleString()}. It can be read without signing in. New notes and files wait here until you reconnect.`
              : "Keep a read-only copy for site visits with poor reception. Use your own device because it contains project details."}
          </p>
          <button
            disabled={busy || busyCapture || (!siteCopy && !connected)}
            onClick={() => onSiteCopy(!siteCopy)}
          >
            {siteCopy
              ? "Remove workbook copy from this device"
              : "Keep workbook on this device"}
          </button>
          <p className="hint">
            Removing this copy does not delete queued field records or their
            original files. Export them before clearing browser storage.
          </p>
        </section>
      )}
      <BackupPanel
        disabled={busyCapture || busy}
        onBusy={onBackupBusy}
        onRestored={onBackupRestored}
      />
      <SupportPanel />
    </>
  );
}
