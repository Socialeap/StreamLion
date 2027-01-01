import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  Upload,
  MapPin,
  Users,
  CalendarDays,
  ClipboardList,
  Wallet,
  FolderOpen,
  ClipboardCheck,
} from "lucide-react";
import SectionHeading from "./SectionHeading.jsx";
import ProjectTemplatePicker from "./ProjectTemplatePicker.jsx";
import {
  PROJECT_FIELDS,
  validateFields,
  parseIntake,
  legacyFields,
  intakeFor,
} from "./project-schema";
import { readDraft, writeDraft, clearDraft, projectDraftKey } from "./drafts";
import { downloadURL } from "./storage";
import DownloadNotice from "./DownloadNotice.jsx";
import { reusableFields } from "./workflow";
import HelpTip, { FIELD_HELP, GROUP_HELP } from "./FieldHelp";
import BriefImporter from "./BriefImporter.jsx";
import { fillEmptyBriefFields, readPendingBrief } from "./brief-import.js";
import { CURRENCIES } from "./setup-assistant.js";
import LocationTimezone from "./LocationTimezone.jsx";
import {
  applyProjectTemplate,
  projectSourceText,
  projectTemplateFor,
  templateSourceNotes,
  withProjectTemplate,
} from "./project-templates.js";
import {
  TIME_ZONES,
  validTimeZone,
  timeZoneLabel,
  searchTimeZones,
} from "./time-zones.js";

const CURRENCY_CODES =
  typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("currency")
    : CURRENCIES;

const STEPS = [
  { label: "Template", group: null, title: "Industry & template" },
  { label: "Project", group: "Project", title: "Identify the project" },
  { label: "Location", group: "Location", title: "Where is the site?" },
  { label: "People", group: "Contacts", title: "Who is involved?" },
  { label: "Visit", group: "Schedule", title: "When is the visit?" },
  { label: "Work", group: "Scope", title: "What needs to be captured?" },
  { label: "Payment", group: "Money", title: "What are the payment details?" },
  { label: "Files", group: "Documents", title: "Which files are needed?" },
  { label: "Finish", group: "Review", title: "Review and save" },
];
const STEP_ICONS = [
  FileText,
  FileText,
  MapPin,
  Users,
  CalendarDays,
  ClipboardList,
  Wallet,
  FolderOpen,
  ClipboardCheck,
];

export default function ProjectEditor({
  project,
  canChangeTemplate = !project,
  draftId,
  onSave,
  onScrollToTop = (behavior) => window.scrollTo?.({ top: 0, behavior }),
  onCancel,
  onConnectGoogle,
  onRefreshProjects,
  bookId,
  googleReady = false,
  draftScope = "local",
  savedStep = null,
  savedNotice = "",
  templates = [],
  defaults = {},
  usualDeliverables = [],
}) {
  const key = projectDraftKey(draftScope, project?.id || draftId || "new");
  const initial = project
    ? legacyFields(project)
    : Object.fromEntries(PROJECT_FIELDS.map((field) => [field.key, ""]));
  const cached = readDraft(key);
  const baseline = JSON.stringify(initial);
  const [draftBase, setDraftBase] = useState(cached?.base || baseline);
  const [stale, setStale] = useState(
    !!cached?.base && cached.base !== baseline,
  );
  // Provider identity from setup fills a fresh project only. The draft
  // baseline stays blank so it never reads as a changed Google record.
  const [fields, setFields] = useState(
    () => cached?.fields || (project ? initial : { ...initial, ...defaults }),
  );
  const projectTemplate = projectTemplateFor(fields);
  const firstStep =
    savedStep ??
    (project || Object.values(cached?.fields || {}).some(Boolean) ? 1 : 0);
  const [step, setStep] = useState(firstStep);
  const [furthest, setFurthest] = useState(
    project ? STEPS.length - 1 : firstStep,
  );
  const [error, setError] = useState("");
  const [exportText, setExportText] = useState("");
  const [exportUrl, setExportUrl] = useState("");
  useEffect(
    () => () => {
      if (exportUrl) setTimeout(() => URL.revokeObjectURL(exportUrl), 10000);
    },
    [exportUrl],
  );
  const [exportError, setExportError] = useState("");
  const [zoneSearch, setZoneSearch] = useState("");
  const zoneResults = searchTimeZones(zoneSearch);
  const [downloadName, setDownloadName] = useState("");
  const [saveNotice, setSaveNotice] = useState(savedNotice);
  const [busy, setBusy] = useState(false);
  const [json, setJson] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const importFileRef = useRef(null);
  const [importStatus, setImportStatus] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const progressRef = useRef(null);
  const stepHeading = useRef(null);
  const focusStep = useRef(false);
  const current =
    projectTemplate?.visits && step === 5
      ? { ...STEPS[step], title: "What should both visits cover?" }
      : STEPS[step];

  useEffect(() => {
    setExportText("");
    setExportUrl("");
    setExportError("");
    setDownloadName("");
  }, [fields]);

  useEffect(() => {
    const rail = progressRef.current;
    const activeStep = rail?.querySelector('[aria-current="step"]');
    if (!rail || !activeStep || !rail.scrollTo) return;
    const railBox = rail.getBoundingClientRect();
    const buttonBox = activeStep.getBoundingClientRect();
    rail.scrollTo({
      left:
        rail.scrollLeft +
        buttonBox.left -
        railBox.left +
        buttonBox.width / 2 -
        railBox.width / 2,
      behavior: "smooth",
    });
  }, [step]);

  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    stepHeading.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (importOpen && step === 0) importFileRef.current?.focus();
  }, [importOpen, step]);

  async function importFile(event) {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    try {
      if (file.size > 150000) {
        setError("That file is too large. Choose one project file.");
        return;
      }
      importText(await file.text());
    } catch {
      setError(
        "Could not read that file. Choose it again, or paste the project JSON below.",
      );
    } finally {
      input.value = "";
    }
  }

  function goTo(next) {
    const target = Math.max(0, Math.min(STEPS.length - 1, next));
    setStep(target);
    setFurthest((value) => Math.max(value, target));
    try {
      onScrollToTop("smooth");
    } catch {
      // A browser without smooth scrolling still gets the next step.
    }
  }

  function update(next) {
    setFields(next);
    setReviewed(false);
    setSaveNotice("");
    try {
      writeDraft(key, { fields: next, base: draftBase });
      setError("");
    } catch {
      setError(
        "This device could not keep the draft. Download a backup before leaving.",
      );
    }
  }

  function importText(text) {
    try {
      const imported = parseIntake(text);
      const template = canChangeTemplate
        ? projectTemplateFor(imported) || projectTemplate
        : projectTemplate;
      update(withProjectTemplate(imported, template));
      setJson("");
      setImportStatus("Details added. Review each step before saving.");
      goTo(1);
    } catch (exception) {
      setError(exception.message);
    }
  }

  function usePreparedBrief(proposed) {
    const base = canChangeTemplate
      ? withProjectTemplate(fields, undefined)
      : { ...fields, sourceNotes: projectSourceText(fields) };
    const prepared = fillEmptyBriefFields(base, proposed);
    const next = projectTemplate
      ? applyProjectTemplate(prepared, projectTemplate)
      : prepared;
    // Keep the recovery reference if the device cannot safely persist the draft.
    writeDraft(key, { fields: next, base: draftBase });
    setFields(next);
    setReviewed(false);
    setSaveNotice("");
    setError("");
    setImportStatus(
      "Prepared details added to empty fields. Review every step before saving.",
    );
    goTo(1);
  }

  async function save(asReviewed) {
    // A save can assign an ID/remount this editor. Keep the paid recovery
    // reference bound to its original draft until import, discard or failure.
    // Read storage at action time: the importer may have unmounted on navigation.
    if (readPendingBrief(key)) {
      setError(
        "Recover this brief before saving. Use or discard its prepared details first. Your draft stays on this device.",
      );
      goTo(0);
      return;
    }
    if (stale) {
      setError(
        "This project changed in Google. Download your draft, then load the current record before saving.",
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const savedFields = validateFields(fields);
      await onSave(savedFields, project, asReviewed, draftId, draftScope, step);
      clearDraft(key);
      if (!asReviewed) {
        setDraftBase(JSON.stringify(savedFields));
        setSaveNotice(
          bookId
            ? "Draft saved in Google. Keep editing, or return to Projects when ready."
            : "Draft saved on this device. Keep editing, or return to Projects when ready.",
        );
      }
    } catch (exception) {
      setError(exception.message);
      if (!fields.title.trim()) goTo(1);
      else onScrollToTop("smooth");
    } finally {
      setBusy(false);
    }
  }

  function exportDraft() {
    setExportError("");
    setExportText("");
    setExportUrl("");
    setDownloadName("");
    try {
      const text = JSON.stringify(intakeFor(fields), null, 2);
      setExportText(text);
      const url = URL.createObjectURL(
        new Blob([text], { type: "application/json" }),
      );
      setExportUrl(url);
      downloadURL(url, "streamlion-project.json");
      setDownloadName("streamlion-project.json");
    } catch (exception) {
      setExportError(`Could not start the download: ${exception.message}`);
    }
  }

  return (
    <section
      className={`project-editor wizard ${step === 0 && !fields.title.trim() ? "wizard-starting" : ""}`}
    >
      <header className="page-head">
        <div>
          <h1 title="Choose a template, use an existing brief, or enter the project details.">
            {project ? "Edit project" : "Create project"}
          </h1>
          <p>One step at a time. You can leave unknown details blank.</p>
        </div>
        <div className="editor-header-actions">
          {bookId && !googleReady && (
            <button type="button" disabled={busy} onClick={onConnectGoogle}>
              Reconnect Google
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={
              busy || stale || !fields.title.trim() || (bookId && !googleReady)
            }
            onClick={() => save(false)}
            title={
              bookId
                ? "Save this draft to your selected Google workbook."
                : "Save this draft on this device."
            }
          >
            {busy
              ? "Saving…"
              : bookId
                ? "Save draft to Google"
                : "Save draft on device"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            title="Return to your project list. Your changes stay on this device."
          >
            Back to projects
          </button>
        </div>
      </header>
      {!bookId && step > 0 && (
        <p className="hint editor-save-location" role="status">
          No Google workbook is selected. Saving a draft here keeps it on this
          device. Connect Google to save it in your workbook.
        </p>
      )}
      {bookId && !googleReady && (
        <p className="hint editor-save-location" role="status">
          Your Google workbook is selected, but your connection needs to be
          renewed before you can save to it. Your edits remain on this device.
        </p>
      )}
      {error && (
        <p role="alert" className="error editor-save-error">
          {error}
        </p>
      )}
      {saveNotice && (
        <p role="status" className="hint editor-save-location">
          {saveNotice}
        </p>
      )}

      <nav
        ref={progressRef}
        className={`wizard-progress ${step === 0 ? "at-start" : ""}`}
        aria-label="Project creation steps"
      >
        <ol>
          {STEPS.map((item, index) => (
            <li key={item.label}>
              <button
                type="button"
                className={
                  index === step
                    ? "current"
                    : index <= furthest
                      ? "visited"
                      : ""
                }
                disabled={busy}
                onClick={() => goTo(index)}
                aria-current={index === step ? "step" : undefined}
                aria-label={`Step ${index + 1}: ${item.title}`}
                title={`Step ${index + 1}: ${item.title}`}
              >
                <span className="step-number">{index + 1}</span>
                <span className="step-label">{item.label}</span>
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {step > 0 && (
        <label className="mobile-section-picker">
          Go to section
          <select
            value={step}
            disabled={busy}
            onChange={(event) => goTo(Number(event.target.value))}
          >
            {STEPS.map((item, index) => (
              <option key={item.label} value={index}>
                {index + 1}. {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {step > 0 && (
        <div
          className="wizard-step-actions"
          role="group"
          aria-label="Project step navigation"
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              focusStep.current = true;
              goTo(step - 1);
            }}
            title="Go to the previous step. Your entries are kept."
          >
            <ArrowLeft size={16} aria-hidden="true" /> Back
          </button>
          {step < STEPS.length - 1 && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => {
                focusStep.current = true;
                goTo(step + 1);
              }}
              title="Go to the next step. Unknown fields may be left blank."
            >
              Continue <ArrowRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      <form onSubmit={(event) => event.preventDefault()}>
        <div
          className={step === 0 ? "wizard-body" : "wizard-body section-card"}
        >
          <div className={`wizard-heading${step === 0 ? " wizard-template-heading" : ""}`}>
            <span className="wizard-eyebrow">
              Step {step + 1} of {STEPS.length}
            </span>
            <div
              className="heading-with-help"
              ref={stepHeading}
              tabIndex={-1}
            >
              <SectionHeading icon={STEP_ICONS[step]} tone="blue">
                {current.title}
              </SectionHeading>
              <HelpTip
                label={current.title}
                text={
                  current.group
                    ? GROUP_HELP[current.group]
                    : "Choose a project template. You can also import a brief or enter your own details."
                }
              />
            </div>
            {step > 0 && (
              <p>
                {GROUP_HELP[current.group]} Leave anything you do not know
                blank.
              </p>
            )}
          </div>

          {step === 0 ? (
            <div className="wizard-start">
              {canChangeTemplate ? (
                <ProjectTemplatePicker
                  selected={projectTemplate}
                  disabled={busy || stale}
                  onSelect={(template) => {
                    update(withProjectTemplate(fields, template));
                    focusStep.current = true;
                    goTo(1);
                  }}
                />
              ) : (
                <p className="wizard-intro">
                  Project template:{" "}
                  <strong>{projectTemplate?.intake.name || "General Project"}</strong>
                </p>
              )}
              <div className="intake-choices">
                <BriefImporter
                  draftKey={key}
                  fields={fields}
                  onUse={usePreparedBrief}
                  disabled={busy}
                />
                <section aria-label="Import a project file">
                  <Upload size={28} aria-hidden="true" />
                  <h3>Import a project file</h3>
                  <p>
                    Restore a StreamLion project export, then review its details
                    before saving.
                  </p>
                  <p>
                    Open a client project brief (JSON) using the same import
                    below. It fills a local draft for your review; it does not
                    automatically write to Google or approve the scope. Agree
                    the details with your client before saving the project.
                  </p>
                  <div className="brief-actions">
                    <button
                      type="button"
                      disabled={busy}
                      aria-expanded={importOpen}
                      aria-controls="saved-project-import"
                      onClick={() => setImportOpen((open) => !open)}
                    >
                      <Upload size={16} aria-hidden="true" />
                      Import saved project details
                    </button>
                  </div>
                  {importOpen && (
                    <div id="saved-project-import" className="brief-import">
                      <p>
                        Choose a StreamLion .json project export or a client
                        project brief (JSON). StreamLion will fill in the
                        project steps for you to review before saving the
                        project.
                      </p>
                      <label className="file-label">
                        Choose project file (.json)
                        <input
                          ref={importFileRef}
                          type="file"
                          disabled={busy}
                          accept=".json,application/json"
                          onChange={importFile}
                        />
                      </label>
                      <label htmlFor="project-import">
                        Or, paste the project details here:
                      </label>
                      <p id="project-paste-help" className="hint">
                        Paste the complete JSON from your project export. Do not
                        paste the original PDF text or email thread here.
                      </p>
                      <textarea
                        id="project-import"
                        aria-describedby="project-paste-help"
                        disabled={busy}
                        value={json}
                        onChange={(event) => setJson(event.target.value)}
                        rows={4}
                      />
                      <button
                        type="button"
                        disabled={busy || !json.trim()}
                        onClick={() => importText(json)}
                      >
                        Use these details
                      </button>
                    </div>
                  )}
                </section>
                <section>
                  <FileText size={28} aria-hidden="true" />
                  <h3>I'll add the basics</h3>
                  <p>
                    Start with a name, site, and visit. The other sections can
                    wait until you need them.
                  </p>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => goTo(1)}
                    title="Start filling in the project details yourself."
                  >
                    Enter details myself
                  </button>
                </section>
              </div>
              {templates.length > 0 && (
                <label>
                  Start with an approved client checklist
                  <select
                    defaultValue=""
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === "") return;
                      const index = Number(value);
                      if (!Number.isInteger(index) || index < 0) return;
                      const template = templates[index];
                      if (template) {
                        update({
                          ...fields,
                          ...reusableFields(template.project, true),
                          ...(template.plan?.requirements.length
                            ? {
                                deliverables: template.plan.requirements
                                  .map((item) => item.label)
                                  .join("\n"),
                              }
                            : {}),
                          sourceNotes: projectTemplate
                            ? templateSourceNotes(
                                projectTemplate,
                                `Provider-approved client defaults from ${template.project.title}. Review against the current brief.`,
                              )
                            : `Provider-approved client defaults from ${template.project.title}. Review against the current brief.`,
                        });
                        goTo(1);
                      }
                    }}
                  >
                    <option value="">Choose a client (optional)</option>
                    {templates.map((template, index) => (
                      <option key={template.project.id} value={index}>
                        {template.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <section
                className="workbook-guide"
                aria-label="Where this project is saved"
              >
                <h3>Save destination</h3>
                {bookId && googleReady ? (
                  <p>
                    Your Google workbook is connected.{" "}
                    <a
                      href={`https://docs.google.com/spreadsheets/d/${bookId}/edit`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open workbook ↗
                    </a>
                  </p>
                ) : bookId ? (
                  <p>
                    Your workbook is selected on this device, but Google is not
                    connected right now.{" "}
                    <button type="button" onClick={onConnectGoogle}>
                      Reconnect Google to save
                    </button>
                  </p>
                ) : (
                  <p>
                    This draft stays on this device.{" "}
                    <button type="button" onClick={onConnectGoogle}>
                      Connect Google and choose a workbook
                    </button>
                  </p>
                )}
                <p className="hint">
                  Review prepared or imported details here, then save the
                  project to the destination above when you are ready.
                </p>
              </section>
            </div>
          ) : (
            <fieldset className="wizard-fields" disabled={busy}>
              <legend className="sr-only">{current.group}</legend>
              {current.group === "Project" && (
                <section
                  className="project-template-brief"
                  aria-label={projectTemplate ? "Client brief" : "Project template"}
                >
                  <h3>{projectTemplate?.intake.name || "General Project"}</h3>
                  {canChangeTemplate && (
                    <button
                      type="button"
                      onClick={() => {
                        focusStep.current = true;
                        goTo(0);
                      }}
                    >
                      Change project template
                    </button>
                  )}
                  {projectTemplate && (
                    <>
                      <details>
                        <summary>Review client brief questions</summary>
                        <ul>
                          {projectTemplate.intake.questions.map(
                            ({ field, label, required }) => (
                              <li key={field}>
                                {label}
                                {required ? " (required for agreement)" : ""}
                              </li>
                            ),
                          )}
                        </ul>
                      </details>
                      {!project && !fields.title.trim() && (
                        <a
                          href={`/api/client-requests?projectTemplate=${encodeURIComponent(projectTemplate.id)}#coord-invite`}
                        >
                          Start a client request with this template
                        </a>
                      )}
                    </>
                  )}
                </section>
              )}
              {current.group === "Contacts" &&
                !fields.contact1Name &&
                !fields.contact2Name && (
                  <p className="hint">
                    Confirm who to check in with at the site. Leave the on-site
                    contact fields blank until you know.
                  </p>
                )}
              {current.group === "Schedule" &&
                fields.proposedTimes &&
                !fields.startLocal && (
                  <p className="hint">
                    The proposed time is recorded below. Add the exact start
                    time and time zone once confirmed.
                  </p>
                )}
              {current.group === "Money" &&
                !PROJECT_FIELDS.some(
                  (field) => field.group === "Money" && fields[field.key],
                ) && (
                  <p className="hint">
                    Payment details are blank. Add the fee, currency and any
                    terms once you have them.
                  </p>
                )}
              <div className="form-row">
                {PROJECT_FIELDS.filter(
                  (field) => field.group === current.group,
                ).map((field) => {
                  const id = `project-${field.key}`;
                  const serviceQuestion = projectTemplate?.production && projectTemplate.intake.questions.find(
                    ({ field: key }) => key === field.key,
                  );
                  const fieldLabel = field.key === "scope" && projectTemplate?.production
                    ? "Shot list and coverage"
                    : field.label;
                  return (
                    <div
                      key={field.key}
                      className={`field ${field.type === "textarea" ? "wide" : ""}`}
                    >
                      <div className="field-title">
                        <label htmlFor={id}>{fieldLabel}</label>
                        <HelpTip
                          label={fieldLabel}
                          text={serviceQuestion?.help || FIELD_HELP[field.key]}
                        />
                      </div>
                      {field.key === "scope" && serviceQuestion && (
                        <small className="hint">{serviceQuestion.help}</small>
                      )}
                      {field.type === "textarea" ? (
                        <textarea
                          id={id}
                          value={
                            field.key === "sourceNotes"
                              ? projectSourceText(fields)
                              : fields[field.key]
                          }
                          rows={3}
                          onChange={(event) =>
                            update({
                              ...fields,
                              [field.key]:
                                field.key === "sourceNotes" && projectTemplate
                                  ? templateSourceNotes(
                                      projectTemplate,
                                      event.target.value,
                                    )
                                  : event.target.value,
                            })
                          }
                        />
                      ) : field.key === "timeZone" ? (
                        <>
                          <LocationTimezone
                            compact
                            fields={fields}
                            onUse={(timeZone) =>
                              update({ ...fields, timeZone })
                            }
                          />
                          {fields.timeZone && (
                            <p className="hint">
                              Current time zone:{" "}
                              {timeZoneLabel(fields.timeZone)}
                            </p>
                          )}
                          <details className="quiet-details">
                            <summary>Choose a different time zone</summary>
                            <label htmlFor={`${id}-search`}>
                              Find a time zone
                            </label>
                            <input
                              id={`${id}-search`}
                              type="search"
                              placeholder="Time-zone city or supported location"
                              value={zoneSearch}
                              onChange={(event) =>
                                setZoneSearch(event.target.value)
                              }
                            />
                            {zoneResults.noMatches && (
                              <p role="status" className="hint">
                                No matching time-zone name or supported
                                location. The full list is shown below. Choose a
                                nearby major city in the same time zone, or
                                clear the search to browse.
                              </p>
                            )}
                            {zoneResults.note && (
                              <p role="status" className="hint">
                                {zoneResults.note}
                              </p>
                            )}
                            <select
                              id={id}
                              value={fields.timeZone}
                              onChange={(event) =>
                                update({
                                  ...fields,
                                  timeZone: event.target.value,
                                })
                              }
                            >
                              <option value="">Select visit time zone</option>
                              {fields.timeZone &&
                                !TIME_ZONES.includes(fields.timeZone) && (
                                  <option
                                    value={fields.timeZone}
                                    disabled={!validTimeZone(fields.timeZone)}
                                  >
                                    {fields.timeZone} (saved value)
                                  </option>
                                )}
                              {TIME_ZONES.filter(
                                (zone) =>
                                  zone === fields.timeZone ||
                                  zoneResults.options.includes(zone),
                              ).map((zone) => (
                                <option key={zone} value={zone}>
                                  {timeZoneLabel(zone)}
                                </option>
                              ))}
                            </select>
                            <p className="hint">
                              Required for scheduled times. Choose the visit
                              location’s zone.
                            </p>
                          </details>
                        </>
                      ) : field.key === "currency" ? (
                        <select
                          id={id}
                          value={fields.currency}
                          onChange={(event) =>
                            update({ ...fields, currency: event.target.value })
                          }
                        >
                          <option value="">Select currency (unknown)</option>
                          {fields.currency &&
                            !CURRENCY_CODES.includes(fields.currency) && (
                              <option
                                value={fields.currency}
                                disabled={!/^[A-Z]{3}$/.test(fields.currency)}
                              >
                                {fields.currency} (saved value — select
                                currency)
                              </option>
                            )}
                          {CURRENCY_CODES.map((code) => (
                            <option key={code} value={code}>
                              {code}
                            </option>
                          ))}
                        </select>
                      ) : field.type === "appointment" ? (
                        <select
                          id={id}
                          value={fields[field.key]}
                          onChange={(event) =>
                            update({
                              ...fields,
                              [field.key]: event.target.value,
                            })
                          }
                        >
                          <option value="">Unknown</option>
                          <option value="proposed">Proposed</option>
                          <option value="confirmed">Confirmed</option>
                        </select>
                      ) : (
                        <input
                          id={id}
                          type={
                            ["money", "number"].includes(field.type)
                              ? "text"
                              : field.type
                          }
                          inputMode={
                            ["money", "number"].includes(field.type)
                              ? "decimal"
                              : undefined
                          }
                          value={fields[field.key]}
                          required={field.key === "title"}
                          onChange={(event) =>
                            update({
                              ...fields,
                              [field.key]: event.target.value,
                            })
                          }
                        />
                      )}
                      {field.key === "currency" && (
                        <p className="hint">
                          Select the project's currency: USD for US dollars, EUR
                          for euros, or the appropriate code. Leave unknown only
                          when no amounts are entered.
                        </p>
                      )}
                      {field.key === "deliverables" &&
                        usualDeliverables.length > 0 &&
                        !fields.deliverables.trim() && (
                          <button
                            type="button"
                            className="usual-deliverables"
                            onClick={() =>
                              update({
                                ...fields,
                                deliverables: usualDeliverables.join("\n"),
                              })
                            }
                          >
                            Add my usual deliverables
                          </button>
                        )}
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}

          {step === STEPS.length - 1 && (
            <div className="finish-review">
              <label className="check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={reviewed}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                I checked these details against the source documents
              </label>
              <p className="hint">
                Quoted fees, invoices, and payments are separate. An estimate
                does not confirm an end time.
              </p>
              <button
                type="button"
                className="primary finish-save"
                disabled={
                  busy || stale || !reviewed || (bookId && !googleReady)
                }
                onClick={() => save(true)}
                title="Save the project after checking its details against the source documents."
              >
                {busy ? "Saving…" : "Save reviewed project"}
              </button>
              <details className="quiet-details">
                <summary title="Download a copy of the details entered so far.">
                  Need a backup?
                </summary>
                <button type="button" onClick={exportDraft}>
                  Download project details
                </button>
                <DownloadNotice
                  fileName={downloadName}
                  label="Project details"
                  requested
                />
                {exportError && (
                  <>
                    <p role="alert" className="error">
                      {exportError}
                    </p>
                    {/currency/i.test(exportError) && (
                      <button type="button" onClick={() => goTo(6)}>
                        Review currency in Payment
                      </button>
                    )}
                    {/time zone/i.test(exportError) && (
                      <>
                        <p className="hint">
                          In step 5, Visit, select the time zone for the visit
                          location. For New York, choose America / New York.
                        </p>
                        <button type="button" onClick={() => goTo(4)}>
                          Review time zone in Visit
                        </button>
                      </>
                    )}
                  </>
                )}
                {exportUrl && (
                  <p className="hint">
                    If no file appears,{" "}
                    <a href={exportUrl} download="streamlion-project.json">
                      save the project details file directly
                    </a>
                    .
                  </p>
                )}
                {exportText && (
                  <details>
                    <summary>Copy project details instead</summary>
                    <p>
                      If no file appears in Downloads, copy all the JSON below
                      and keep it somewhere private. It contains your project
                      details.
                    </p>
                    <textarea
                      aria-label="Project details JSON"
                      readOnly
                      rows={8}
                      value={exportText}
                    />
                  </details>
                )}
              </details>
            </div>
          )}

          {step !== STEPS.length - 1 && exportError && (
            <p role="alert" className="error">
              {exportError}
            </p>
          )}
          {stale && (
            <section className="error">
              <p>
                This draft was started from an older record. Download it before
                loading current values.
              </p>
              <button
                type="button"
                onClick={() => {
                  setFields(initial);
                  setStale(false);
                  setDraftBase(baseline);
                  clearDraft(key);
                  setReviewed(false);
                }}
              >
                Load current record
              </button>
            </section>
          )}
          {importStatus && step > 0 && (
            <p role="status" className="import-status">
              {importStatus}
            </p>
          )}
        </div>
      </form>
    </section>
  );
}
