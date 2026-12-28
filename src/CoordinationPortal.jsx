import CompletionDelivery from "./CompletionDelivery.jsx";
import { SubmittedPricing, FormPricingControls } from "./PricingEstimate.jsx";
import ProviderBrand from "./ProviderBrand.jsx";
import React, {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PROJECT_FIELDS } from "./project-schema.js";
import NotificationSettings from "./NotificationSettings.jsx";
import IntakeTemplateSettings from "./IntakeTemplateSettings.jsx";
import ArchiveRecoverySettings from "./ArchiveRecoverySettings.jsx";
import ProspectIntake from "./ProspectIntake.jsx";
import RequestAssistant from "./RequestAssistant.jsx";
import { jobMilestones } from "./job-progress.js";
import { assistantSupported } from "./request-assistant.js";
import RequestProgress from "./RequestProgress.jsx";
import { AppHeader, SectionNavigation } from "./AppNavigation.jsx";
import ProjectValue from "./ProjectValue.jsx";
import BriefPrivacyNotice from "./BriefPrivacyNotice.jsx";
import {
  ArchiveRestore,
  Bell,
  BookOpen,
  Check,
  ClipboardList,
  FileCheck2,
  FileText,
  FolderOpen,
  LayoutDashboard,
  ListChecks,
  LogIn,
  MessageSquare,
  Send,
  Settings,
  ShieldCheck,
} from "lucide-react";
import QRCode from "qrcode";
import { estimateMoney } from "./capture-estimate.js";
import {
  activeIntakeQuestions,
  pinIntakeTemplate,
  projectIntakeRecord,
  TM_CAPTURE_PRESET,
} from "./intake-templates.js";
import {
  PROJECT_TEMPLATES,
  projectTemplateById,
  projectTemplateFromIntake,
  projectTemplateIntakeId,
} from "./project-templates.js";
import { openIntakePreview } from "./IntakePreview.jsx";
import { startCoordinationRefresh } from "./coordination-refresh.js";
import { subscribeUpdate, updateReady, applyUpdate } from "./updates.js";
import { downloadClientWorkOrder } from "./client-work-order.js";
import {
  coordinationDraftKey,
  readCoordinationDraft,
  writeCoordinationDraft,
  clearCoordinationDraft,
  clearCoordinationDrafts,
} from "./coordination-drafts.js";
import {
  CLIENT_FIELDS,
  isMaterialField,
  REQUIRED_FIELDS,
  readiness,
  CREDIT_UNIT,
  stableJSON,
} from "./client-workflow.js";
const labels = Object.fromEntries(PROJECT_FIELDS.map((f) => [f.key, f.label]));
const groups = [
  "Project",
  "Location",
  "Contacts",
  "Scope",
  "Schedule",
  "Money",
  "Documents",
];
const privateFields = new Set([
  "requesterEmail",
  "sourceNotes",
  "unresolved",
  "approxHours",
  "siteHours",
  "driveFolderUrl",
  "reference",
]);
const states = {
  draft: "Draft request",
  submitted: "Submitted",
  clarification: "Needs clarification",
  awaiting_agreement: "Awaiting agreement",
  activation_pending: "Confirming — recovery in progress",
  delivery_pending:
    "Verifying Completion Brief delivery — retry the original operation",
  confirmed: "Brief agreed",
  in_progress: "In progress",
  work_completed: "Work completed · delivery pending",
  delivered: "Delivered",
  closed: "Closed · read-only",
  cancelled: "Cancelled · read-only",
  declined: "Request declined · read-only",
  expired: "Request expired · read-only",
  archived: "Archived",
};
const date = (value) => (value ? new Date(value).toLocaleString() : "");
const workOrderSections = [
  { label: "Brief", icon: ClipboardList },
  { label: "Agreement", icon: FileCheck2 },
  { label: "Updates", icon: MessageSquare },
  { label: "Files", icon: FolderOpen },
  { label: "Progress", icon: ListChecks },
];
function openSectionDetails(id) {
  const section = document.getElementById(id);
  const details = section?.matches("details")
    ? section
    : section?.querySelector("details");
  if (details) details.open = true;
}
export async function coordinationAPI(path, body, subject) {
  const response = await fetch("/api/coordination/" + path, {
    credentials: "same-origin",
    ...(body
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(subject ? { "X-StreamLion-Account": subject } : {}),
          },
          body: JSON.stringify(body),
        }
      : {}),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("Connection unavailable. Your form remains open.");
  }
  if (!response.ok) {
    const error = new Error(data.error || "Please try again.");
    error.status = response.status;
    error.code = data.code;
    error.serviceUnavailable = data.enabled === false;
    throw error;
  }
  return data;
}
const pendingTemplateKey = "streamlion-pending-client-template";

export default function CoordinationPortal({
  client = false,
  api = coordinationAPI,
}) {
  const [startingProjectTemplate] = useState(() => {
    if (client || typeof window === "undefined") return undefined;
    const params = new URLSearchParams(window.location.search);
    const explicit = params.get("projectTemplate");
    try {
      const pending = window.sessionStorage.getItem(pendingTemplateKey);
      return projectTemplateById(explicit ?? (params.has("job") ? null : pending));
    } catch {
      return projectTemplateById(explicit);
    }
  });
  useEffect(() => {
    if (!startingProjectTemplate) return;
    try {
      window.sessionStorage.setItem(pendingTemplateKey, startingProjectTemplate.id);
    } catch {
      // The template remains available in the current page.
    }
  }, [startingProjectTemplate]);
  const initialTemplate = startingProjectTemplate
    ? "preset:" + startingProjectTemplate.id
    : "";
  const [status, setStatus] = useState(null),
    [jobs, setJobs] = useState([]),
    [pending, setPending] = useState([]),
    [archives, setArchives] = useState([]);
  const [templates, setTemplates] = useState([]),
    [selectedTemplate, setSelectedTemplate] = useState(initialTemplate);
  const [selected, setSelected] = useState(() =>
      typeof window === "undefined"
        ? null
        : new URLSearchParams(window.location.search).get("job"),
    ),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [branding, setBranding] = useState(null);
  const [brand, setBrand] = useState(""),
    [consent, setConsent] = useState(false),
    [email, setEmail] = useState(""),
    [title, setTitle] = useState(""),
    [contactName, setContactName] = useState(""),
    [companyName, setCompanyName] = useState("");
  const [forms, setForms] = useState([]),
    [verificationRequired, setVerificationRequired] = useState(false),
    [clientBudget, setClientBudget] = useState(null),
    [links, setLinks] = useState([]),
    [shareLink, setShareLink] = useState(!startingProjectTemplate),
    [createdInvitation, setCreatedInvitation] = useState(null),
    [prepareBrief, setPrepareBrief] = useState(false),
    [prospect, setProspect] = useState(null),
    [prospectToken, setProspectToken] = useState(""),
    [intakeView, setIntakeView] = useState("chat"),
    [intakeSeed, setIntakeSeed] = useState(null);
  const [verified, setVerified] = useState(false),
    [showClosed, setShowClosed] = useState(false),
    [verification, setVerification] = useState("");
  const [workOrderTab, setWorkOrderTab] = useState("Brief");
  const [access, setAccess] = useState("loading");
  const requestRef = useRef(null);
  const [synthetic, setSynthetic] = useState(false);
  const [mail, setMail] = useState(null);
  const [activity, setActivity] = useState([]);
  const [refreshStatus, setRefreshStatus] = useState(null),
    [capacity, setCapacity] = useState(null);
  const refreshRef = useRef(null),
    loadRef = useRef(null);
  const updateAvailable = useSyncExternalStore(subscribeUpdate, updateReady);
  const jobId =
    typeof window === "undefined"
      ? ""
      : new URLSearchParams(window.location.search).get("job") || "";
  function reportAccessError(e) {
    if (e.serviceUnavailable || [401, 403].includes(e.status)) {
      setStatus(null);
      setJobs([]);
      setPending([]);
      setArchives([]);
      setTemplates([]);
      setSelectedTemplate(initialTemplate);
      setMail(null);
      setCapacity(null);
      setRefreshStatus(null);
      setBrand("");
      setActivity([]);
      setVerified(false);
      refreshRef.current = null;
      setAccess(
        e.serviceUnavailable
          ? "unavailable"
          : client
            ? "verification"
            : e.status === 401
              ? "sign_in"
              : "core_required",
      );
    } else if (!e.status && !status && !verified) setAccess("offline");
    if (!client || e.status !== 401 || e.projectMismatch) setError(e.message);
  }
  async function retryAccess() {
    setError("");
    setAccess("loading");
    try {
      await load();
    } catch (e) {
      reportAccessError(e);
    }
  }
  async function load({ conditional = false } = {}) {
    while (loadRef.current) {
      if (conditional) return loadRef.current;
      await loadRef.current.catch(() => {});
    }
    const task = loadView(conditional);
    loadRef.current = task;
    try {
      return await task;
    } finally {
      if (loadRef.current === task) loadRef.current = null;
    }
  }
  function rememberRefresh(data) {
    refreshRef.current = data.refresh || null;
    setRefreshStatus(data.refresh || null);
  }
  async function loadView(conditional) {
    const suffix =
      conditional && refreshRef.current?.token
        ? "?refresh=" + encodeURIComponent(refreshRef.current.token)
        : "";
    if (client) {
      const data = await api("client/job" + suffix);
      if (data.unchanged) {
        rememberRefresh(data);
        return data;
      }
      const requestedJob = new URLSearchParams(window.location.search).get(
        "job",
      );
      if (requestedJob && data.job.id !== requestedJob) {
        const wrongProject = new Error(
          "Verify your email for this project. Your existing session belongs to a different project.",
        );
        wrongProject.status = 401;
        wrongProject.projectMismatch = true;
        throw wrongProject;
      }
      rememberRefresh(data);
      setSynthetic(Boolean(data.synthetic));
      setJobs([data.job]);
      setSelected(data.job.id);
      setBrand(data.brand);
      setBranding(data.branding || { name: data.brand });
      setActivity(data.activity || []);
      setVerified(true);
      setVerification("");
      if (requestRef.current?.path === "client/verify")
        requestRef.current = null;
      setAccess("ready");
      return { jobs: [data.job] };
    } else {
      let result;
      if (conditional && status?.connected) {
        result = await api("provider/jobs" + suffix);
        if (result.unchanged) {
          rememberRefresh(result);
          return result;
        }
      }
      const data = await api("provider/status");
      setSynthetic(Boolean(data.synthetic));
      setStatus(data);
      setBranding(data.branding || null);
      if (data.branding?.name) setBrand(data.branding.name);
      setAccess("ready");
      if (data.connected) {
        result ||= await api("provider/jobs");
        rememberRefresh(result);
        setCapacity(result.capacity || null);
        setJobs(result.jobs);
        setTemplates(result.templates || []);
        setSelectedTemplate((value) =>
          value === "preset:tm-spatial" ||
          PROJECT_TEMPLATES.some(({ id }) => value === "preset:" + id) ||
          (result.templates || []).some((t) => t.id === value)
            ? value
            : initialTemplate,
        );
        setPending(result.pending);
        setArchives(result.archives || []);
        setMail(result.mail);
        setActivity(result.activity || []);
        setLinks(result.links || []);
        setForms(result.forms || []);
        return result;
      }
      refreshRef.current = null;
      setJobs([]);
      setTemplates([]);
      setSelectedTemplate(initialTemplate);
      return { jobs: [] };
    }
  }
  useEffect(() => {
    if (!client || !verified) return;
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = "/api/coordination/client/manifest";
    document.head.appendChild(link);
    return () => link.remove();
  }, [client, verified]);
  useEffect(() => {
    let active = true;
    const newClientLink = () => {
      if (
        ["verify", "form", "access"].some((key) =>
          new URLSearchParams(window.location.hash.slice(1)).get(key),
        )
      )
        window.location.reload();
    };
    if (client) window.addEventListener("hashchange", newClientLink);
    const cleanup = () => {
      active = false;
      if (client) window.removeEventListener("hashchange", newClientLink);
    };
    if (client) {
      const fragments = new URLSearchParams(window.location.hash.slice(1));
      const formToken = fragments.get("form"),
        statusToken = fragments.get("access");
      if (formToken) {
        setProspectToken(formToken);
        api("public/open", { token: formToken })
          .then((data) => {
            if (active) {
              setProspect(data);
              setBrand(data.brand);
              setBranding(data.branding || { name: data.brand });
              setAccess("prospect");
            }
          })
          .catch((e) => {
            if (active) reportAccessError(e);
          });
        return cleanup;
      }
      if (statusToken) {
        api("client/access", { token: statusToken, jobId })
          .then(() => {
            window.history.replaceState(
              null,
              "",
              window.location.pathname + window.location.search,
            );
            return load();
          })
          .catch((e) => {
            if (active) reportAccessError(e);
          });
        return cleanup;
      }
      const invitation = new URLSearchParams(window.location.hash.slice(1)).get(
        "invite",
      );
      if (invitation) {
        setProspectToken(invitation);
        api("prospect/open", { token: invitation })
          .then((data) => {
            if (active) {
              setProspect(data);
              setBrand(data.brand);
              setBranding(data.branding || { name: data.brand });
              setAccess("prospect");
            }
          })
          .catch((e) => {
            if (active) reportAccessError(e);
          });
        return cleanup;
      }
      const token = new URLSearchParams(window.location.hash.slice(1)).get(
        "verify",
      );
      if (token) {
        setVerification(token);
        setAccess("verification");
        window.history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
        return cleanup;
      }
    }
    load().catch((e) => {
      if (active) reportAccessError(e);
    });
    return cleanup;
  }, []);
  useEffect(() => {
    if (busy || !(client ? verified : status?.connected)) return;
    return startCoordinationRefresh({
      refresh: load,
      pollMs: () => refreshRef.current?.pollAfterMs || 15000,
      onError: (e) => {
        reportAccessError(e);
      },
    });
  }, [client, verified, status?.connected, busy]);
  async function perform(path, body) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    requestRef.current = { path, body };
    let verificationAcknowledged = false,
      writeAcknowledged = false;
    try {
      const result = await api(path, body, status?.subject);
      writeAcknowledged = true;
      if (path === "client/verify") {
        verificationAcknowledged = true;
        setVerification("");
        requestRef.current = null;
      }
      const loaded = path !== "client/logout" ? await load() : null;
      requestRef.current = null;
      return {
        ...result,
        latestJob:
          loaded?.jobs?.find((j) => j.id === body.jobId) ||
          (client ? loaded?.jobs?.[0] : null),
      };
    } catch (e) {
      if (
        !writeAcknowledged &&
        e.status === 400 &&
        (e.code === "invalid_project_fields" ||
          (path === "provider/connect" && e.code === "coordination_selection_required"))
      )
        requestRef.current = null;
      reportAccessError(e);
      if (path === "client/verify") {
        if (
          !verificationAcknowledged &&
          !e.serviceUnavailable &&
          [401, 403].includes(e.status)
        ) {
          setVerification("");
          requestRef.current = null;
          setMessage(
            "This private link is expired or already used. Request a new private link below.",
          );
        } else if (
          verificationAcknowledged &&
          !e.serviceUnavailable &&
          ![401, 403].includes(e.status)
        ) {
          setAccess("offline");
        }
      }
    } finally {
      setBusy(false);
    }
  }
  const selectedJob = jobs.find((j) => j.id === selected);
  // Pricing that decides budgets per client asks on each new request link.
  const budgetChoice = (() => {
    const profile =
      templates.find((t) => t.id === selectedTemplate)?.config.pricingProfile ||
      "default";
    const config = (status?.pricingProfiles || []).find(
      (p) => p.id === profile,
    )?.config;
    return config?.budgetPerClient ? config : null;
  })();
  const visibleForms =
    createdInvitation?.form &&
    !forms.some((f) => f.id === createdInvitation.form.id)
      ? [createdInvitation.form, ...forms]
      : forms;
  function selectRequest(id) {
    setSelected(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("job", id);
    else url.searchParams.delete("job");
    window.history.replaceState(null, "", url.pathname + url.search);
  }
  useEffect(() => {
    if (!selectedJob) return;
    setCreatedInvitation((previous) =>
      previous?.jobId === selectedJob.id ? previous : { jobId: selectedJob.id },
    );
    setTitle(selectedJob.fields.title || "");
    setEmail(selectedJob.fields.requesterEmail || "");
    setContactName(selectedJob.fields.requesterName || "");
    setCompanyName(selectedJob.fields.companyName || "");
    const workflow = projectTemplateFromIntake(selectedJob.intake);
    setSelectedTemplate(
      workflow
        ? "preset:" + workflow.id
        : selectedJob.intake?.id === "intake-tm-spatial"
          ? "preset:tm-spatial"
          : selectedJob.intake?.id || "",
    );
  }, [
    selectedJob?.id,
    selectedJob?.fields.title,
    selectedJob?.fields.requesterEmail,
    selectedJob?.fields.requesterName,
    selectedJob?.fields.companyName,
  ]);
  useEffect(() => setWorkOrderTab("Brief"), [selectedJob?.id]);
  const operation = () => crypto.randomUUID();
  async function command(job, action, extra = {}) {
    return perform((client ? "client" : "provider") + "/command", {
      operation: operation(),
      jobId: job.id,
      command: { action, expectedRevision: job.revision, ...extra },
    });
  }
  const providerReady = !client && status?.connected;
  const waitingForClient =
    providerReady &&
    selectedJob &&
    links.some((link) => link.jobId === selectedJob.id && !link.claimedAt) &&
    !prepareBrief &&
    !selectedJob.submittedAt;
  const workOrderAvailable = Boolean(
    selectedJob && (client ? verified : providerReady && !waitingForClient),
  );
  const sections = [
    { id: "coord-overview", label: "Overview", icon: LayoutDashboard },
    ...(client && prospect && !verified
      ? [{ id: "coord-intake", label: "Request", icon: ClipboardList }]
      : []),
    ...(access !== "ready" && access !== "prospect"
      ? [
          {
            id: "coord-access",
            label:
              access === "sign_in" || access === "verification"
                ? "Sign in"
                : "Access",
            icon: LogIn,
          },
        ]
      : []),
    ...(!client && status && !status.connected
      ? [{ id: "coord-setup", label: "Setup", icon: Settings }]
      : []),
    ...(providerReady
      ? [
          { id: "coord-invite", label: "Invite", icon: Send },
          ...(visibleForms.length
            ? [{ id: "coord-public-forms", label: "Forms", icon: FileText }]
            : []),
          { id: "coord-projects", label: "Projects", icon: FolderOpen },
          ...(pending.length
            ? [
                {
                  id: "coord-pending",
                  label: "Pending save",
                  icon: ArchiveRestore,
                },
              ]
            : []),
          ...(selectedJob
            ? [
                {
                  id: "coord-selected-request",
                  label: "Selected request",
                  icon: ClipboardList,
                },
              ]
            : []),
        ]
      : []),
    ...(workOrderAvailable
      ? workOrderSections.map(({ label, icon }) => ({
          id: "coord-work-" + label.toLowerCase(),
          label,
          icon,
          onSelect: () => setWorkOrderTab(label),
        }))
      : []),
    ...(!client &&
    (providerReady || (access !== "ready" && access !== "loading"))
      ? [
          {
            id: "coord-request-guide",
            label: "Guide",
            icon: BookOpen,
            onSelect: () => openSectionDetails("coord-request-guide"),
          },
        ]
      : []),
    ...(providerReady || (client && verified)
      ? [
          {
            id: "coord-notifications",
            label: "Notifications",
            icon: Bell,
            onSelect: () => openSectionDetails("coord-notifications"),
          },
        ]
      : []),
    ...(providerReady
      ? [
          {
            id: "coord-services",
            label: "Services",
            icon: Settings,
            onSelect: () => openSectionDetails("coord-services"),
          },
          {
            id: "coord-recovery",
            label: "Recovery",
            icon: ArchiveRestore,
            onSelect: () => openSectionDetails("coord-recovery"),
          },
          {
            id: "coord-provider-access",
            label: "Provider access",
            icon: ShieldCheck,
          },
        ]
      : []),
    ...(client && verified
      ? [
          {
            id: "coord-client-access",
            label: "Client access",
            icon: ShieldCheck,
          },
        ]
      : []),
  ];
  // Shared forms and invitations open the guided request assistant; the
  // one-page form stays one tap away.
  if (
    client &&
    prospect &&
    !verified &&
    intakeView === "chat" &&
    assistantSupported(prospect)
  )
    return (
      <RequestAssistant
        key={prospectToken}
        initial={intakeSeed}
              descriptor={prospect}
        token={prospectToken}
        api={api}
        onShowForm={(seed) => {
          setIntakeSeed(seed);
          setIntakeView("form");
        }}
      />
    );
  return (
    <div className="coord-shell has-section-navigation">
      <AppHeader
        disabled={busy || Boolean(verification)}
        account={client ? "" : status?.email || ""}
        accountLabel={
          client
            ? verified
              ? "Client access: private project open"
              : prospect
                ? "Client access: work-order request"
                : "Client access: verify your private link"
            : status?.email && status.workbook
              ? `Account: ${status.email}. Google connected · workbook selected`
              : undefined
        }
        connected={client ? verified : Boolean(status)}
        checking={access === "loading"}
        manual={!client}
        onAccount={
          client
            ? () => {
                const section = document.getElementById(
                  verified
                    ? "coord-client-access"
                    : prospect
                      ? "coord-intake"
                      : "coord-access",
                );
                section?.focus({ preventScroll: true });
                section?.scrollIntoView?.({ block: "start" });
              }
            : undefined
        }
      />
      <main>
        {client && branding?.name && (
          <ProviderBrand branding={branding} recipient />
        )}
        {updateAvailable && (
          <p className="coord-notice">
            {verification
              ? "An app update is ready. Finish opening your private link first."
              : "An app update is ready. Save any edits first."}{" "}
            <button
              disabled={busy || Boolean(verification)}
              onClick={applyUpdate}
            >
              Update StreamLion
            </button>
          </p>
        )}
        {(synthetic || refreshStatus) && (
          <details className="coord-page-status">
            <summary>{synthetic ? "Test preview status" : "Data refresh status"}</summary>
            {synthetic && (
              <p>This preview uses sample data. It sends no email, writes nothing to Google, and makes no charges.</p>
            )}
            {refreshStatus && (
              <p>Last verified {date(refreshStatus.verifiedAt)}. Data refreshes while this page is open.</p>
            )}
          </details>
        )}
        {!client && status?.delivery?.email === false && (
          <p className="coord-notice" role="status">
            {status.delivery.retryAt
              ? `Email send limit reached. Email invitations and confirmations can resume after ${date(status.delivery.retryAt)}. Public forms without confirmation remain available.`
              : "Email delivery is paused. Public forms without email confirmation remain available."}
          </p>
        )}
        {!client && capacity?.capacityWarning && (
          <p className="coord-notice" role="status">
            This workbook is approaching its history limit. Arrange a reviewed
            workbook rollover before adding more history. Archiving retains the
            original records.
          </p>
        )}
        <div
          className="coord-heading coord-section"
          id="coord-overview"
          tabIndex={-1}
        >
          <div>
            <h1>
              {selectedJob
                ? selectedJob.fields.title || "New request"
                : client
                  ? "Your capture project"
                  : "Client requests"}
            </h1>
            <p>
              {client
                ? "Agree the work with your provider, keep changes with the project, and follow saved progress and delivery links."
                : "Keep client instructions, agreed changes and progress in one shared project record."}
            </p>
          </div>
          {!client && status?.connected && (
            <div className="coord-wallet">
              <strong>
                {Math.floor(status.wallet.available / CREDIT_UNIT)} credits
              </strong>
              <span>
                {status.projectMicros / CREDIT_UNIT} per job, at first delivery
              </span>
              <a href="/api/credits">Project cost &amp; benefits</a>
            </div>
          )}
        </div>
        {error && (
          <div role="alert" className="coord-alert">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="coord-notice">
            {message}
          </div>
        )}
        {client && verified && (
          <div id="coord-notifications" className="coord-section" tabIndex={-1}>
            <NotificationSettings
              key={"notifications-" + (client ? selected : status?.subject)}
              role={client ? "client" : "provider"}
              subject={status?.subject}
              api={api}
            />
          </div>
        )}
        {client && prospect && !verified && (
          <div id="coord-intake" className="coord-section" tabIndex={-1}>
            <ProspectIntake
              descriptor={prospect}
              token={prospectToken}
              api={api}
              initial={intakeSeed}
              onShowAssistant={
                assistantSupported(prospect)
                  ? (draft) => { setIntakeSeed(draft); setIntakeView("chat"); }
                  : undefined
              }
            />
          </div>
        )}
        {requestRef.current && error && (
          <div className="coord-actions">
            <button
              disabled={busy}
              onClick={() =>
                perform(requestRef.current.path, requestRef.current.body)
              }
            >
              Retry original request
            </button>
            <button
              disabled={busy}
              onClick={() => {
                requestRef.current = null;
                setError("");
                load().catch((e) => setError(e.message));
              }}
            >
              Review current status
            </button>
          </div>
        )}
        {client && !verified && access === "verification" && (
          <section
            className="coord-card coord-signin coord-section"
            id="coord-access"
            tabIndex={-1}
          >
            {verification ? (
              <>
                <h2>Verify your private link</h2>
                <p>Continue to this project. Your link can be used once.</p>
                <button
                  disabled={busy}
                  onClick={() =>
                    perform("client/verify", { token: verification })
                  }
                >
                  Verify and open project
                </button>
              </>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  setError("");
                  try {
                    const result = await api("client/request", {
                      jobId,
                      email,
                    });
                    setMessage(result.message);
                  } catch (e) {
                    setError(e.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <h2>Open your project</h2>
                <p>
                  Use the email address your provider invited. No account or app
                  installation is needed.
                </p>
                {!jobId && (
                  <p>Open the project link shared by your provider.</p>
                )}
                <label>
                  Your email
                  <input
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <button disabled={busy || !jobId}>
                  Email me a private link
                </button>
              </form>
            )}
          </section>
        )}
        {access !== "ready" &&
          access !== "prospect" &&
          !(client && access === "verification") && (
            <CoordinationAccess
              access={access}
              client={client}
              retry={retryAccess}
            />
          )}
        {!client && status && !status.connected && (
          <section
            className="coord-card coord-section"
            id="coord-setup"
            tabIndex={-1}
          >
            <h2>Enable your client workspace</h2>
            <p>
              Set your business name and operational contact details in{" "}
              <a href="/?page=Account">Account → Your business details</a>.
              Choose your workbook and private Drive folder in{" "}
              <a href="/?page=Connections">Connections</a>, then enable
              background coordination here.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await perform("provider/connect", { consent, brand });
              }}
            >
              <label>
                Provider name clients will see
                <input
                  value={brand}
                  readOnly={Boolean(status.branding?.name)}
                  maxLength={100}
                  required
                  onChange={(e) => setBrand(e.target.value)}
                />
              </label>
              <label className="coord-check">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                I authorize StreamLion to process client updates, notifications
                and archives in this selected Google workspace for one year. I
                can revoke access here or by disconnecting Google.
              </label>
              <p>
                Eligible Core purchasers receive 600 starter credits once,
                shared with AI assistance. The project fee is taken when you
                deliver the Completion Brief. Scope approval uses no project
                credits.
              </p>
              <button disabled={busy || !consent}>
                Enable client coordination
              </button>
            </form>
          </section>
        )}
        {!client && status?.connected && (
          <>
            {mail?.stalled > 0 && (
              <p className="coord-alert">
                {mail.stalled} notification(s) need review. Keep the client’s
                project link and ask the service administrator to review the
                email transport.
              </p>
            )}
            {jobs.some(
              (j) =>
                j.archiveAt &&
                j.archiveAt <= Date.now() &&
                j.state !== "archived",
            ) && (
              <p className="coord-alert">
                Google archival is delayed for a closed project. Client access
                has ended; original records are retained. Check Google
                authorization and archive recovery.
              </p>
            )}
            {pending.length > 0 && (
              <section
                className="coord-alert coord-section"
                id="coord-pending"
                tabIndex={-1}
              >
                <h2>A save needs recovery</h2>
                <p>
                  Later writes to this workbook are held until its outcome is
                  verified.
                </p>
                {pending.map((p) => (
                  <button
                    key={p.id}
                    disabled={busy}
                    onClick={() =>
                      perform("provider/retry", { operation: p.id })
                    }
                  >
                    Recover original save
                  </button>
                ))}
              </section>
            )}
            <section
              className="coord-card coord-invite"
              id="coord-invite"
              tabIndex={-1}
              aria-labelledby="coord-invite-title"
            >
              <h2 id="coord-invite-title">Invite a client</h2>
              <ProviderBrand
                branding={status.branding}
                name={brand}
                recipient
              />
              <p>
                Requests go to the provider who creates this link, even if
                someone else forwards it. Set your business name and operational contact details in{" "}
                <a href="/?page=Account">Account → Your business details</a>.
              </p>
              <p>
                Choose an invitation, set the details, then create and share.
                Use a public form for new prospects or a private email for a
                known client.
              </p>
              <form
                className="coord-invite-flow"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const result = await perform("provider/create", {
                    operation: operation(),
                    email: shareLink && status.publicForms ? "" : email,
                    title,
                    contactName,
                    companyName,
                    ...(status.publicForms && shareLink
                      ? { publicForm: true, verificationRequired }
                      : status.shareLinks
                        ? { shareLink }
                        : {}),
                    ...(shareLink && budgetChoice
                      ? {
                          clientBudget:
                            clientBudget ?? budgetChoice.allowBudget,
                        }
                      : {}),
                    ...(selectedTemplate.startsWith("preset:")
                      ? { preset: selectedTemplate.slice("preset:".length) }
                      : selectedTemplate
                        ? {
                            template: {
                              id: selectedTemplate,
                              version:
                                templates.find((t) => t.id === selectedTemplate)
                                  .revision + 1,
                            },
                          }
                        : {}),
                  });
                  if (startingProjectTemplate && (result?.form || result?.jobId)) {
                    try {
                      window.sessionStorage.removeItem(pendingTemplateKey);
                    } catch {
                      // Storage is optional.
                    }
                    const url = new URL(window.location.href);
                    url.searchParams.delete("projectTemplate");
                    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
                  }
                  if (result?.form) {
                    setCreatedInvitation(result);
                    selectRequest(null);
                    setMessage(
                      "Public form ready. Share this reusable link anywhere; each submission creates a separate request.",
                    );
                  } else if (result) {
                    selectRequest(result.jobId);
                    setCreatedInvitation({
                      ...result,
                      title,
                      email,
                      contactName,
                      companyName,
                    });
                    setPrepareBrief(false);
                    setMessage(
                      result.shareLink
                        ? "Request link ready. Share it by text, DM, email or QR. Waiting for the prospect to open and submit."
                        : "Invitation queued. Starting details are retained below.",
                    );
                  }
                }}
              >
                <fieldset className="coord-invite-step">
                  <legend>
                    <span className="coord-step-number">1</span> Choose your
                    invitation
                  </legend>
                  <p>
                    Choose how clients reach you and which questions they will
                    answer.
                  </p>
                  {(status.shareLinks || status.publicForms !== undefined) && (
                    <label>
                      Invitation method
                      <select
                        value={shareLink ? "share" : "email"}
                        disabled={busy || Boolean(createdInvitation)}
                        onChange={(e) =>
                          setShareLink(e.target.value === "share")
                        }
                      >
                        <option value="share">
                          Public form · share link or QR
                        </option>
                        <option value="email">Invite a known email</option>
                      </select>
                    </label>
                  )}
                  <label>
                    Service & intake
                    <select
                      value={selectedTemplate}
                      disabled={busy || Boolean(createdInvitation)}
                      onChange={(e) => {
                        setSelectedTemplate(e.target.value);
                        setClientBudget(null);
                      }}
                    >
                      <option value="">Standard work order</option>
                      <option value="preset:tm-spatial">
                        Optional TM service questions
                      </option>
                      {PROJECT_TEMPLATES.map((template) => (
                        <option key={template.id} value={"preset:" + template.id}>
                          {template.intake.name}
                        </option>
                      ))}
                      {createdInvitation &&
                        selectedJob?.intake &&
                        !projectTemplateFromIntake(selectedJob.intake) &&
                        selectedJob.intake.id !== "intake-tm-spatial" && (
                          <option value={selectedJob.intake.id}>
                            {selectedJob.intake.name} · version{" "}
                            {selectedJob.intake.version} (this request)
                          </option>
                        )}
                      {templates
                        .filter(
                          (t) =>
                            !(
                              createdInvitation &&
                              t.id === selectedJob?.intake?.id
                            ),
                        )
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.config.name} · version {t.revision + 1}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="coord-secondary"
                    onClick={() => {
                      const pinned = createdInvitation ? selectedJob?.intake : null;
                      const preset = { ...TM_CAPTURE_PRESET, id: "intake-tm-spatial" };
                      const options = [
                        ["", "Standard work order", null],
                        ["preset:tm-spatial", "Optional TM service questions", pinned?.id === preset.id ? pinned : preset],
                        ...PROJECT_TEMPLATES.map((template) => [
                          "preset:" + template.id,
                          template.intake.name,
                          pinned?.id === projectTemplateIntakeId(template)
                            ? pinned
                            : pinIntakeTemplate(
                                projectIntakeRecord(template, "preview", 0),
                              ),
                        ]),
                        ...templates.filter((template) => template.id !== pinned?.id).map((template) => {
                          const intake = pinIntakeTemplate(template);
                          return [intake.id, intake.name + " · version " + intake.version, intake];
                        }),
                      ];
                      if (
                        pinned &&
                        pinned.id !== preset.id &&
                        !projectTemplateFromIntake(pinned)
                      ) {
                        options.push([pinned.id, pinned.name + " · version " + pinned.version + " (this request)", pinned]);
                      }
                      const forms = options.map(([id, label, intake]) => ({
                        id,
                        label,
                        descriptor: {
                          brand: branding?.name || brand || "Sample provider",
                          reusable: Boolean(shareLink && status.publicForms),
                          verificationRequired,
                          intake,
                          pricing: (status.pricingProfiles || []).find(
                            (profile) => profile.id === (intake?.pricingProfile || "default"),
                          ) || null,
                        },
                      }));
                      if (!openIntakePreview({ selected: selectedTemplate, forms })) {
                        setError("Allow pop-ups for StreamLion to open the sample forms.");
                      }
                    }}
                  >
                    View sample forms ↗
                  </button>
                </fieldset>
                <fieldset className="coord-invite-step">
                  <legend>
                    <span className="coord-step-number">2</span>{" "}
                    {shareLink && status.publicForms !== undefined
                      ? "Set form access"
                      : "Add client details"}
                  </legend>
                  <p>
                    {shareLink && status.publicForms !== undefined
                      ? "Anyone with your public link can open the form. Each submission creates a separate request."
                      : shareLink && status.shareLinks
                        ? "Add any starting details you already know. The prospect can provide the rest when they open your link."
                        : "Enter the client’s email for a private invitation. Add any starting details you already know."}
                  </p>
                  {shareLink && status.publicForms && (
                    <label className="coord-check">
                      <input
                        type="checkbox"
                        checked={verificationRequired}
                        disabled={busy || Boolean(createdInvitation)}
                        onChange={(e) =>
                          setVerificationRequired(e.target.checked)
                        }
                      />
                      Require email confirmation before submission
                    </label>
                  )}
                  {shareLink && status.publicForms && (
                    <p className="coord-field-help">
                      Email confirmation asks the client to verify their address
                      before submitting. Leave it off to accept requests without
                      email.
                    </p>
                  )}
                  {status.publicForms === false && shareLink && (
                    <p role="status">
                      Public forms await deployment activation. Your prospect
                      email is not required to share a public form.
                    </p>
                  )}
                  {shareLink && budgetChoice && (
                    <>
                      <label className="coord-check">
                        <input
                          type="checkbox"
                          checked={clientBudget ?? budgetChoice.allowBudget}
                          disabled={busy || Boolean(createdInvitation)}
                          onChange={(e) => setClientBudget(e.target.checked)}
                        />
                        {status.publicForms
                          ? "Let clients using this form propose their own budget"
                          : "Let this client propose their own budget"}
                      </label>
                      <p className="coord-field-help">
                        Your pricing decides budgets per client. When this is
                        off, the client sees your set rates only.
                      </p>
                    </>
                  )}
                  {(!shareLink || status.publicForms === undefined) && (
                    <div className="coord-invite-fields">
                      <label>
                        Project name
                        <input
                          value={title}
                          disabled={Boolean(createdInvitation)}
                          maxLength={1000}
                          onChange={(e) => setTitle(e.target.value)}
                        />
                      </label>

                      <label>
                        Client email
                        <input
                          type="email"
                          required={!shareLink}
                          disabled={Boolean(createdInvitation)}
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </label>
                      <label>
                        Contact name · optional
                        <input
                          maxLength={1000}
                          value={contactName}
                          disabled={Boolean(createdInvitation)}
                          onChange={(e) => setContactName(e.target.value)}
                        />
                      </label>
                      <label>
                        Company · optional
                        <input
                          maxLength={1000}
                          value={companyName}
                          disabled={Boolean(createdInvitation)}
                          onChange={(e) => setCompanyName(e.target.value)}
                        />
                      </label>
                      <p className="coord-small">
                        Project name can wait until agreement.
                        {shareLink && " Client email can also be left blank."}
                      </p>
                    </div>
                  )}
                </fieldset>
                <div
                  className="coord-invite-finish"
                  aria-labelledby="coord-invite-finish-title"
                >
                  <div>
                    <h3 id="coord-invite-finish-title">
                      <span className="coord-step-number">3</span>{" "}
                      {createdInvitation
                        ? "Your invitation is ready"
                        : "Create and share"}
                    </h3>
                    <p>
                      {createdInvitation?.form
                        ? "Your reusable link and QR sharing options are in Your public forms below."
                        : createdInvitation
                          ? "Your request is ready below. Share its link, or review the invitation status before preparing the brief."
                          : shareLink
                            ? "Create your link, then copy it or show its QR code. Share it through your usual channels."
                            : "Create the request and queue the private email invitation. Your client verifies their email to open it."}
                    </p>
                    <p className="coord-small">
                      Creating a form or request uses no project credits.
                    </p>
                    {createdInvitation?.form && (
                      <a href="#coord-public-forms">
                        Go to your link and QR code ↓
                      </a>
                    )}
                  </div>
                  <div className="coord-invite-submit">
                    <p>
                      Estimates use your published Account pricing, or the
                      pricing profile selected for this service.{" "}
                      <a href="/?page=Account">
                        Review Pricing &amp; Estimates
                      </a>
                      . Without published pricing, the provider prepares a
                      quote.
                    </p>
                    {!createdInvitation && (
                      <button
                        disabled={
                          busy ||
                          (shareLink && status.publicForms === false) ||
                          ((!status.shareLinks || !shareLink) &&
                            status.delivery?.email === false)
                        }
                      >
                        {status.publicForms && shareLink
                          ? "Create public form link"
                          : status.shareLinks && shareLink
                            ? "Create request link"
                            : "Create request & invite"}
                      </button>
                    )}
                    {createdInvitation && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setCreatedInvitation(null);
                          setClientBudget(null);
                          setMessage("");
                          selectRequest(null);
                          setTitle("");
                          setEmail("");
                          setContactName("");
                          setCompanyName("");
                          setPrepareBrief(false);
                        }}
                      >
                        Start another invitation
                      </button>
                    )}
                  </div>
                </div>
              </form>
            </section>
            {visibleForms.length > 0 && (
              <section
                className="coord-card"
                id="coord-public-forms"
                tabIndex={-1}
                aria-label="Your public forms"
              >
                <h2>Your public forms</h2>
                <ProviderBrand
                  branding={status.branding}
                  name={brand}
                  recipient
                />
                <p>
                  Copy a saved link, show its QR code or update who can submit.
                  Reuse a form whenever you need a new request.
                </p>
                <div className="coord-public-form-grid">
                  {visibleForms.map((form) => (
                    <article key={form.id} className="coord-public-form">
                      <div>
                        <h3>{form.intake?.name || "Public work-order form"}</h3>
                        <p>
                          Pricing:{" "}
                          {form.pricing
                            ? `${form.pricing.name} · version ${form.pricing.version}`
                            : form.pricingKey === "legacy"
                              ? "Legacy saved estimate settings"
                              : "Provider prepares a quote"}
                          . Submitted requests keep their original prices.
                        </p>
                        <FormPricingControls
                          form={form}
                          profiles={status.pricingProfiles || []}
                          available={status.pricingAvailable}
                          busy={busy}
                          update={(body) =>
                            perform("provider/form-pricing", body)
                          }
                        />
                        <p>
                          Requests go to{" "}
                          <strong>
                            {form.branding?.name ||
                              form.brand ||
                              status.branding?.name ||
                              brand}
                          </strong>
                          .
                        </p>
                        <p className="coord-small">
                          {form.openedAt
                            ? `First form open: ${date(form.openedAt)} · visitor unverified`
                            : "Waiting for first form open"}{" "}
                          · {form.requestCount || 0} submitted requests
                        </p>
                        <label className="coord-check">
                          <input
                            type="checkbox"
                            checked={form.active}
                            disabled={busy}
                            onChange={(e) =>
                              perform("provider/form", {
                                formId: form.id,
                                active: e.target.checked,
                                verificationRequired: form.verificationRequired,
                              })
                            }
                          />
                          Public form available
                        </label>
                        <label className="coord-check">
                          <input
                            type="checkbox"
                            checked={form.verificationRequired}
                            disabled={busy}
                            onChange={(e) =>
                              perform("provider/form", {
                                formId: form.id,
                                active: form.active,
                                verificationRequired: e.target.checked,
                              })
                            }
                          />
                          Require email confirmation
                        </label>
                      </div>
                      <ProjectInvitation
                        jobId={form.id}
                        link={{ ...form, reusable: true }}
                      />
                      <a href="https://www.frontiers3d.com/dashboard/profile#public" className="coord-secondary">
                        Manage website embeds in F|3D
                      </a>
                    </article>
                  ))}
                </div>
              </section>
            )}
            <section
              className="coord-card coord-projects"
              id="coord-projects"
              tabIndex={-1}
              aria-labelledby="coord-projects-title"
            >
              <h2 id="coord-projects-title">Your projects</h2>
              <p>
                Select a request to review the client’s answers, agree the scope
                and confirm the appointment.
              </p>
              <label className="coord-check">
                <input
                  type="checkbox"
                  checked={showClosed}
                  onChange={(e) => setShowClosed(e.target.checked)}
                />
                Include closed projects
              </label>
              <div className="coord-job-list">
                {jobs
                  .filter((j) => showClosed || !j.closedAt)
                  .map((j) => (
                    <button
                      key={j.id}
                      className={j.id === selected ? "selected" : ""}
                      onClick={() => {
                        selectRequest(j.id);
                        setPrepareBrief(false);
                        // Move keyboard and screen-reader users to the brief below the list.
                        setTimeout(() => {
                          const detail = document.getElementById(
                            "coord-selected-request",
                          );
                          detail?.focus({ preventScroll: true });
                          detail?.scrollIntoView?.({ block: "start" });
                        }, 0);
                      }}
                    >
                      <strong>{j.fields.title || "Untitled request"}</strong>
                      <span>{states[j.state]}</span>
                    </button>
                  ))}
                {!jobs.length && <p>Your first request starts here.</p>}
              </div>
            </section>
            {selectedJob && (
              <div id="coord-selected-request" tabIndex={-1}>
                {selectedJob.state !== "archived" &&
                  (!selectedJob.archiveAt ||
                    selectedJob.archiveAt > Date.now()) && (
                    <section
                      className="coord-card coord-request-sharing"
                      aria-label="Selected request sharing"
                    >
                      <h3>Client access for this request</h3>
                      <ProviderBrand
                        branding={status.branding}
                        name={brand}
                        recipient
                      />
                      {selectedJob.source === "public-form" &&
                      !selectedJob.emailVerified ? (
                        <p>
                          The prospect received a private status link after
                          submitting this request. Share your public form link
                          or QR above to collect another request. Email
                          confirmation was not required for this submission.
                        </p>
                      ) : (
                        <ProjectInvitation
                          jobId={selectedJob.id}
                          link={links.find((l) => l.jobId === selectedJob.id)}
                        />
                      )}
                    </section>
                  )}
                {selectedJob &&
                links.some((l) => l.jobId === selectedJob.id && !l.claimedAt) &&
                !prepareBrief &&
                !selectedJob.submittedAt ? (
                  <section className="coord-card coord-detail">
                    <h2>
                      {selectedJob.fields.title ||
                        "Project name to be confirmed"}
                    </h2>
                    <p>
                      {[
                        selectedJob.fields.requesterName,
                        selectedJob.fields.companyName,
                        selectedJob.fields.requesterEmail,
                      ]
                        .filter(Boolean)
                        .join(" · ") ||
                        "Prospect details have not been provided yet."}
                    </p>
                    <RequestProgress
                      job={selectedJob}
                      link={links.find((l) => l.jobId === selectedJob.id)}
                      activity={activity.filter(
                        (e) => e.jobId === selectedJob.id,
                      )}
                    />
                    <p>
                      Share the invitation first. The prospect’s verified
                      submission will appear here for your review. A project
                      name is required when both sides formalize the agreement.
                    </p>
                    <div className="coord-actions">
                      <button onClick={() => setPrepareBrief(true)}>
                        Prepare the brief yourself
                      </button>
                      <button
                        className="coord-secondary"
                        disabled={busy}
                        onClick={() =>
                          perform("provider/revoke-link", {
                            jobId: selectedJob.id,
                          })
                        }
                      >
                        Revoke this unclaimed link
                      </button>
                    </div>
                  </section>
                ) : selectedJob ? (
                  <JobPanel
                    key={selectedJob.id}
                    job={selectedJob}
                    activity={activity.filter(
                      (e) => e.jobId === selectedJob.id,
                    )}
                    link={links.find((l) => l.jobId === selectedJob.id)}
                    client={false}
                    prepareCompletion={(id) =>
                      api("provider/completion?job=" + encodeURIComponent(id))
                    }
                    tab={workOrderTab}
                    onTabChange={setWorkOrderTab}
                    busy={busy}
                    command={command}
                    upload={(file) =>
                      perform("provider/upload", {
                        operation: operation(),
                        jobId: selectedJob.id,
                        file,
                      })
                    }
                    archive={archives.find((a) => a.jobId === selectedJob.id)}
                    invite={
                      selectedJob.source === "public-form" &&
                      !selectedJob.emailVerified
                        ? undefined
                        : () =>
                            perform("provider/invite", {
                              jobId: selectedJob.id,
                            })
                    }
                    inviteAvailable={
                      status.delivery?.email !== false &&
                      (!links.find((l) => l.jobId === selectedJob.id) ||
                        Boolean(
                          links.find((l) => l.jobId === selectedJob.id)
                            ?.claimedAt,
                        ))
                    }
                    price={status.projectMicros}
                  />
                ) : null}
              </div>
            )}
            <details
              className="coord-card coord-guide coord-section"
              id="coord-request-guide"
              tabIndex={-1}
            >
              <summary>How client requests work</summary>
              <RequestGuide />
            </details>
            <div
              id="coord-notifications"
              className="coord-section"
              tabIndex={-1}
            >
              <NotificationSettings
                role="provider"
                subject={status.subject}
                api={api}
              />
            </div>
            <div id="coord-services" className="coord-section" tabIndex={-1}>
              <IntakeTemplateSettings
                templates={templates}
                pricingProfiles={status.pricingProfiles || []}
                busy={busy}
                recovering={pending.length > 0}
                save={(body) =>
                  perform("provider/template", {
                    ...body,
                    operation: operation(),
                  })
                }
              />
            </div>
            <div id="coord-recovery" className="coord-section" tabIndex={-1}>
              <ArchiveRecoverySettings
                busy={busy}
                recovering={pending.length > 0}
                capacity={capacity}
                restore={async (body) => {
                  const result = await perform(
                    "provider/archive-restore",
                    body,
                  );
                  if (result?.complete) {
                    setSelected(result.jobId);
                    setShowClosed(true);
                    setMessage(
                      "Archive recovery verified. The job remains archived and client access remains expired.",
                    );
                  }
                  return result;
                }}
              />
            </div>
            <footer
              className="coord-footer coord-section"
              id="coord-provider-access"
              tabIndex={-1}
            >
              <span>
                Background authorization expires {date(status.expiresAt)}.
              </span>
              <button
                disabled={busy}
                onClick={() => perform("provider/disconnect", {})}
              >
                Revoke client coordination
              </button>
            </footer>
          </>
        )}
        {client && verified && selectedJob && (
          <JobPanel
            key={selectedJob.id}
            job={selectedJob}
            activity={activity.filter((e) => e.jobId === selectedJob.id)}
            brand={brand}
            client
            tab={workOrderTab}
            onTabChange={setWorkOrderTab}
            busy={busy}
            command={command}
            upload={(file) =>
              perform("client/upload", { operation: operation(), file })
            }
          />
        )}
        {client && verified && (
          <section
            className="coord-client-access coord-section"
            id="coord-client-access"
            tabIndex={-1}
            aria-label="Client access"
          >
            <span>Private project access</span>
            <button
              disabled={busy}
              onClick={async () => {
                const result = await perform("client/logout", {});
                if (!result) return;
                let draftsCleared = true;
                try {
                  clearCoordinationDrafts(
                    "client",
                    "client",
                    window.localStorage,
                  );
                } catch {
                  draftsCleared = false;
                }
                setVerified(false);
                setJobs([]);
                setActivity([]);
                setRefreshStatus(null);
                refreshRef.current = null;
                setBrand("");
                setAccess("verification");
                setMessage(
                  draftsCleared
                    ? "Signed out. Client drafts were removed from this browser."
                    : "Signed out. This browser could not clear client drafts. Clear StreamLion site data before sharing this device.",
                );
              }}
            >
              Sign out
            </button>
          </section>
        )}
        <footer className="coord-footer">
          <a href="/api/privacy">Privacy</a>
          <a href="/api/terms">Terms</a>
          <a href="mailto:info@transcendencemedia.com">Support</a>
        </footer>
        {!selectedJob && <ProjectValue client={client} compact />}
      </main>
      <SectionNavigation
        sections={sections}
        disabled={busy || Boolean(verification)}
      />
    </div>
  );
}
function JobProgress({ job }) {
  const { stopped, steps } = jobMilestones(job);
  if (stopped) return <p className="coord-milestones-stopped">{stopped}</p>;
  if (!steps.length) return null;
  return (
    <ol className="coord-milestones" aria-label="Project progress">
      {steps.map((step) => (
        <li key={step.label} className={`is-${step.state}`}>
          <span className="coord-milestones-mark" aria-hidden="true">
            {step.state === "done" ? <Check size={14} /> : null}
          </span>
          <span>
            <strong>{step.label}</strong>
            <span className="sr-only">
              {step.state === "done"
                ? " · done"
                : step.state === "current"
                  ? " · next up"
                  : ""}
            </span>
            {step.detail && <small>{step.detail}</small>}
          </span>
        </li>
      ))}
    </ol>
  );
}
function RequestGuide() {
  return (
    <ol className="coord-request-guide">
      <li>
        <strong>Invite your client.</strong> Create a request link or QR with
        the details you know. Project name and client email can wait.
      </li>
      <li>
        <strong>Build the work order.</strong> Your client verifies their email,
        adds site details, scope, access instructions and reference files.
      </li>
      <li>
        <strong>Agree before starting.</strong> Review missing details, clarify
        the brief and approve the scope together. For new jobs, the displayed
        project fee is taken when you deliver the Completion Brief.
      </li>
      <li>
        <strong>Work, deliver and close.</strong> Follow changes and
        acknowledgments, record progress, share delivery and retain the record
        in your Google workspace.
      </li>
    </ol>
  );
}
function CoordinationAccess({ access, client, retry }) {
  if (access === "loading")
    return (
      <p role="status" id="coord-access" tabIndex={-1}>
        Checking client coordination…
      </p>
    );
  const unavailable = access === "unavailable";
  return (
    <section
      className="coord-card coord-guide coord-section"
      id="coord-access"
      tabIndex={-1}
    >
      <h2>
        {unavailable
          ? "Client coordination is unavailable"
          : access === "offline"
            ? "We couldn’t check your access"
            : access === "core_required"
              ? "StreamLion Core is required"
              : "Sign in to manage client requests"}
      </h2>
      <p>
        {unavailable
          ? "Invitations and client updates are paused. Signing in with Google does not activate this service. You can continue using your field workspace."
          : access === "offline"
            ? "Check your connection and try again. Your existing work is preserved."
            : access === "core_required"
              ? "Use the Google account that purchased Core, or restore your purchase before setting up client coordination."
              : "Use your purchased Core account, choose your Google workbook and private Drive folder, then enable the client workspace."}
      </p>
      {(unavailable || access === "offline") && (
        <button onClick={retry}>Check availability again</button>
      )}
      {access === "sign_in" && (
        <a href="/api/google/start?returnTo=%2Fapi%2Fclient-requests">
          Sign in with Google
        </a>
      )}
      {access === "core_required" && (
        <a href="/api/purchase">Purchase or restore Core</a>
      )}
      {!client && (
        <div id="coord-request-guide" className="coord-section" tabIndex={-1}>
          <h3>From invitation to completed work</h3>
          <RequestGuide />
          <a href="/?page=Projects">Open field workspace</a>
        </div>
      )}
    </section>
  );
}
function ProjectInvitation({ jobId, link }) {
  const [notice, setNotice] = useState("");
  const [qr, setQR] = useState(false);
  const url = new URL("/api/client-portal", window.location.origin);
  url.searchParams.set("job", jobId);
  const shareURL = link?.url || url.href;
  const matrix = qr
    ? QRCode.create(shareURL, { errorCorrectionLevel: "M" }).modules
    : null;
  useEffect(() => setNotice(""), [jobId]);
  if (link && !link.claimedAt && !link.url)
    return (
      <div className="coord-project-link">
        <p role="status">
          This intake link {link.revoked ? "was revoked" : "has expired"}. Start
          another invitation to generate a new prospect link.
        </p>
      </div>
    );
  return (
    <div className="coord-project-link">
      <label>
        {link?.url ? "Trackable intake link" : "Private project link"}
        <input readOnly value={shareURL} onFocus={(e) => e.target.select()} />
      </label>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(shareURL);
            setNotice("Project link copied.");
          } catch {
            setNotice(
              "Select the project link above and copy it. Your client must verify their invited email.",
            );
          }
        }}
      >
        Copy client link
      </button>
      <div className="coord-actions">
        <button
          type="button"
          className="coord-secondary"
          onClick={() => setQR(!qr)}
        >
          {qr ? "Hide QR code" : "Show QR code"}
        </button>
        <button
          type="button"
          className="coord-secondary"
          onClick={async () => {
            try {
              if (navigator.share)
                await navigator.share({
                  title: "Work-order request",
                  text: "Complete your estimate and work-order request",
                  url: shareURL,
                });
              else {
                await navigator.clipboard.writeText(shareURL);
                setNotice("Link copied. Paste it into your text, DM or email.");
              }
            } catch (e) {
              if (e.name !== "AbortError")
                setNotice("Use Copy client link, or select and copy the URL.");
            }
          }}
        >
          Share link
        </button>
        <a
          className="coord-share-action"
          href={
            "mailto:?subject=Work-order%20request&body=" +
            encodeURIComponent(
              "Complete your estimate and work-order request: " + shareURL,
            )
          }
        >
          Email link
        </a>
        <a
          className="coord-share-action"
          href={
            "sms:?&body=" +
            encodeURIComponent(
              "Complete your estimate and work-order request: " + shareURL,
            )
          }
        >
          Text link
        </a>
      </div>
      {matrix && (
        <svg
          className="coord-qr"
          role="img"
          aria-label="QR code for this client invitation"
          viewBox={`0 0 ${matrix.size + 8} ${matrix.size + 8}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect width="100%" height="100%" fill="white" />
          <path
            fill="black"
            d={Array.from(matrix.data)
              .flatMap((value, i) =>
                value
                  ? [
                      `M${(i % matrix.size) + 4} ${Math.floor(i / matrix.size) + 4}h1v1h-1z`,
                    ]
                  : [],
              )
              .join("")}
          />
        </svg>
      )}
      <p className="coord-small">
        {link?.reusable
          ? "Reusable public form. Every submission creates its own private request page. Share this link or QR anywhere. " +
            (link.verificationRequired
              ? "Email confirmation is enabled."
              : "Email confirmation is off; email is optional.")
          : link?.url
            ? "One prospect per link. Valid for 30 days; private project access requires email verification. Share through your usual messaging app."
            : "Only the invited client can open the work order after verifying their email."}
      </p>
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
function JobPanel({
  activity = [],
  link,
  job,
  client,
  busy,
  command,
  prepareCompletion,
  upload,
  invite,
  inviteAvailable = true,
  price,
  archive,
  brand,
  tab,
  onTabChange,
}) {
  const role = client ? "client" : "provider";
  const termLabels = {
    ...labels,
    ...Object.fromEntries(
      (job.intake?.questions || []).map((q) => [q.field, q.label]),
    ),
  };
  const fields = PROJECT_FIELDS.filter(
    (f) => !privateFields.has(f.key) && (!client || CLIENT_FIELDS.has(f.key)),
  );
  const draftKey = coordinationDraftKey(
    role,
    client ? "client" : job.provider,
    job.id,
  );
  const [restored] = useState(() => {
    try {
      return readCoordinationDraft(
        draftKey,
        job,
        fields.map((f) => f.key),
        window.localStorage,
      );
    } catch {
      return null;
    }
  });
  const [group, setGroup] = useState("Scope"),
    [draft, setDraft] = useState(restored?.fields || job.fields),
    [text, setText] = useState(""),
    [reason, setReason] = useState(""),
    [notifyDecline, setNotifyDecline] = useState(false);
  const [authorized, setAuthorized] = useState(false),
    [fileError, setFileError] = useState("");
  const [baseFields, setBaseFields] = useState(
      restored?.baseFields || job.fields,
    ),
    [draftRevision, setDraftRevision] = useState(
      restored?.revision ?? job.revision,
    ),
    [newer, setNewer] = useState(false);
  const [draftStorageError, setDraftStorageError] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState("");
  const closed = Boolean(job.closedAt),
    issues = readiness(job);
  const canEdit =
    !closed && !["activation_pending", "delivery_pending"].includes(job.state);
  useEffect(() => {
    // Initial state already uses this revision. Its passive effect must not
    // replace wording entered immediately after the first form commit.
    if (job.revision === draftRevision) {
      setAuthorized(false);
      return;
    }
    const normalized = Object.fromEntries(
      Object.entries(draft).map(([k, v]) => [
        k,
        typeof v === "string" ? v.trim() : v,
      ]),
    );
    if (
      stableJSON(draft) === stableJSON(baseFields) ||
      stableJSON(normalized) === stableJSON(job.fields)
    ) {
      setDraft(job.fields);
      setBaseFields(job.fields);
      setDraftRevision(job.revision);
      setNewer(false);
    } else setNewer(job.revision !== draftRevision);
    setAuthorized(false);
  }, [job.revision]);
  const dirty = stableJSON(draft) !== stableJSON(baseFields);
  useEffect(() => {
    try {
      if (!dirty || closed)
        clearCoordinationDraft(draftKey, window.localStorage);
      else
        writeCoordinationDraft(
          draftKey,
          job,
          fields.map((f) => f.key),
          draft,
          baseFields,
          draftRevision,
          window.localStorage,
        );
      setDraftStorageError(false);
    } catch {
      setDraftStorageError(true);
    }
  }, [draftKey, draft, baseFields, draftRevision, closed]);
  const changed = Object.fromEntries(
    fields
      .filter((f) => draft[f.key] !== baseFields[f.key])
      .map((f) => [f.key, draft[f.key] || ""]),
  );
  const needsProposal = Boolean(
    job.accepted && Object.keys(changed).some((k) => isMaterialField(job, k)),
  );
  async function save(e) {
    e.preventDefault();
    if (Object.keys(changed).length) {
      const result = await command(job, needsProposal ? "propose" : "edit", {
        fields: changed,
        expectedRevision: draftRevision,
      });
      if (result?.latestJob) {
        setDraft(result.latestJob.fields);
        setBaseFields(result.latestJob.fields);
        setDraftRevision(result.latestJob.revision);
        setNewer(false);
      }
    }
  }
  const activeQuestions = activeIntakeQuestions(job, draft);
  const questionFields = new Set(
    (job.intake?.questions || []).map((q) => q.field),
  );
  const visibleFields = fields.filter(
    (f) =>
      !questionFields.has(f.key) ||
      activeQuestions.some((q) => q.field === f.key),
  );
  const fieldNodes = visibleFields
    .filter((f) => f.group === group)
    .map((f) => (
      <label key={f.key}>
        {activeQuestions.find((q) => q.field === f.key)?.label || f.label}
        {(REQUIRED_FIELDS.includes(f.key) ||
          activeQuestions.some((q) => q.field === f.key && q.required)) && (
          <span className="coord-required"> · required</span>
        )}
        {activeQuestions.find((q) => q.field === f.key)?.help && (
          <span className="coord-field-help">
            {activeQuestions.find((q) => q.field === f.key).help}
          </span>
        )}
        {activeQuestions.find((q) => q.field === f.key)?.options?.length ? (
          <select
            value={draft[f.key] || ""}
            disabled={!canEdit || busy}
            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
          >
            <option value="">Not known yet</option>
            {activeQuestions
              .find((q) => q.field === f.key)
              .options.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
          </select>
        ) : f.type === "textarea" ? (
          <textarea
            rows={3}
            value={draft[f.key] || ""}
            maxLength={6000}
            disabled={!canEdit || busy}
            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
          />
        ) : f.type === "appointment" ? (
          <select
            value={draft[f.key] || ""}
            disabled={!canEdit || busy}
            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
          >
            <option value="">Not set</option>
            <option value="proposed">Proposed</option>
            <option value="confirmed">Confirmed</option>
          </select>
        ) : (
          <input
            type={
              ["email", "tel", "url", "date", "datetime-local"].includes(f.type)
                ? f.type
                : "text"
            }
            inputMode={
              ["money", "number"].includes(f.type) ? "decimal" : undefined
            }
            value={draft[f.key] || ""}
            maxLength={1000}
            disabled={!canEdit || busy}
            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
          />
        )}
      </label>
    ));
  return (
    <section className="coord-card coord-detail" aria-label="Work order">
      {newer && (
        <p className="coord-alert">
          A newer brief arrived. Your unsaved wording is preserved. Review the
          latest version before submitting.
          <button
            type="button"
            onClick={() => {
              setDraft(job.fields);
              setBaseFields(job.fields);
              setDraftRevision(job.revision);
              setNewer(false);
            }}
          >
            Use latest brief and discard my unsaved edit
          </button>
        </p>
      )}
      <div className="coord-state">
        <span className="coord-pill">{states[job.state]}</span>
        <span>
          Version {job.revision} · updated {date(job.updatedAt)}
        </span>
      </div>
      {!client && (
        <h2 className="coord-job-title">
          Request · {job.fields.title || "Project name to be confirmed"}
        </h2>
      )}
      <p className="coord-identity">
        {[
          job.fields.requesterName,
          job.fields.companyName,
          job.fields.requesterEmail,
        ]
          .filter(Boolean)
          .join(" · ") || "Client details pending"}
      </p>
      {job.source === "public-form" && (
        <p className="coord-small">
          {job.emailVerified
            ? "Email confirmed"
            : job.fields.requesterEmail
              ? "Email supplied by prospect · unverified"
              : "No email provided · use this request page"}
        </p>
      )}
      <RequestProgress
        job={job}
        link={link}
        activity={activity}
        client={client}
      />
      {!client &&
        job.accepted &&
        !closed &&
        projectTemplateFromIntake(job.intake) && (
          <a className="coord-secondary" href={`/?page=Projects&project=${encodeURIComponent(job.id)}`}>
            Open provider checklist
          </a>
        )}
      <SubmittedPricing request={job.pricingRequest} />
      {job.estimate && (
        <p className="coord-estimate">
          Submitted estimate:{" "}
          <strong>
            {estimateMoney(job.estimate.totalCents, job.estimate.currency)}
          </strong>{" "}
          · {job.estimate.sqft} sq ft. Preliminary, subject to provider review;
          this does not set the agreed fee.
        </p>
      )}
      {job.reopenReason && (
        <p className="coord-notice">
          Provider reopened for correction {date(job.reopenedAt)}:{" "}
          {job.reopenReason}
        </p>
      )}
      {closed && (
        <p className="coord-notice">
          {job.archiveAt <= Date.now()
            ? "Client access has ended"
            : "Client access ends " + date(job.archiveAt)}
          . The provider keeps the project record.
        </p>
      )}
      <nav className="coord-tabs" aria-label="Project sections">
        {workOrderSections.map(({ label: t }) => (
          <button
            key={t}
            aria-current={tab === t ? "page" : undefined}
            onClick={() => onTabChange(t)}
          >
            {t}
            {t === "Updates" && issues.length ? " · " + issues.length : ""}
          </button>
        ))}
      </nav>
      <section
        id="coord-work-brief"
        className="coord-work-section coord-section"
        tabIndex={-1}
        hidden={tab !== "Brief"}
        aria-label="Brief"
      >
        <BriefPrivacyNotice client={client} />
        <div className="coord-summary">
          <div>
            <span>Location</span>
            <strong>{job.fields.address || "Address needed"}</strong>
          </div>
          <div>
            <span>Appointment</span>
            <strong>
              {job.fields.startLocal
                ? (job.fields.appointmentStatus === "confirmed"
                    ? ""
                    : "Proposed · ") +
                  job.fields.startLocal.replace("T", " ") +
                  (job.fields.timeZone ? " · " + job.fields.timeZone : "")
                : "Visit not scheduled"}
            </strong>
          </div>
        </div>
        {!client && (
          <details className="quiet-details">
            <summary>Briefing highlights</summary>
            <section aria-label="Briefing highlights">
              <p className="coord-small">
                {job.accepted
                  ? "Agreed brief wording"
                  : "Saved request wording"}
                ; review and edit the fields below as needed.
              </p>
              <dl className="coord-terms">
                <dt>Requested work and any exclusions</dt>
                <dd className="coord-pre">
                  {(job.accepted || job.fields).scope || "Not provided"}
                </dd>
                {(job.accepted || job.fields).exclusions && (
                  <>
                    <dt>Separate exclusions</dt>
                    <dd className="coord-pre">
                      {(job.accepted || job.fields).exclusions}
                    </dd>
                  </>
                )}
                {(job.accepted || job.fields).notes
                  ?.split(/\r?\n/)
                  .filter((line) =>
                    line.startsWith("Exact dimensions needed for: "),
                  )
                  .map((line, i) => (
                    <React.Fragment key={i}>
                      <dt>Exact dimensions requested</dt>
                      <dd className="coord-pre">
                        {line.slice("Exact dimensions needed for: ".length)}
                      </dd>
                    </React.Fragment>
                  ))}
                {(job.accepted || job.fields).notes && (
                  <>
                    <dt>Additional notes</dt>
                    <dd className="coord-pre">
                      {(job.accepted || job.fields).notes}
                    </dd>
                  </>
                )}
                {(job.accepted || job.fields).unresolved && (
                  <>
                    <dt>Questions to resolve</dt>
                    <dd className="coord-pre">
                      {(job.accepted || job.fields).unresolved}
                    </dd>
                  </>
                )}
                {job.questions
                  ?.filter((question) => !question.answer)
                  .map((question) => (
                    <React.Fragment key={question.id}>
                      <dt>Unanswered question</dt>
                      <dd className="coord-pre">{question.text}</dd>
                    </React.Fragment>
                  ))}
              </dl>
            </section>
          </details>
        )}
        {job.intake && (
          <section className="coord-notice" aria-label="Service intake">
            <h3>
              {job.intake.name} · intake version {job.intake.version}
            </h3>
            <p>{job.intake.description}</p>
            <p className="coord-small">
              Leave an answer blank if it is not known yet. Missing required
              answers stay on the action list and must be resolved before
              agreement.
            </p>
          </section>
        )}
        <form onSubmit={save}>
          <div className="coord-groups" role="group" aria-label="Brief fields">
            {groups
              .filter((g) => visibleFields.some((f) => f.group === g))
              .map((g) => (
                <button
                  type="button"
                  key={g}
                  aria-pressed={group === g}
                  onClick={() => setGroup(g)}
                >
                  {g}
                </button>
              ))}
          </div>
          <div className="coord-fields">{fieldNodes}</div>
          <p role="status" className="coord-draft-status">
            {busy
              ? "Saving — waiting for verified readback…"
              : dirty
                ? closed
                  ? "This work order is closed. Unsaved wording remains in this page only."
                  : draftStorageError
                    ? "Unsaved changes. Device storage is unavailable; keep this page open until you save."
                    : "Draft saved on this device. Save current information to share it with the other party."
                : "Current information is saved in the shared work order."}
          </p>
          {canEdit && (
            <button disabled={busy || !Object.keys(changed).length}>
              {needsProposal
                ? "Propose these changes"
                : "Save current information"}
            </button>
          )}
          {needsProposal && (
            <p>
              Agreed scope stays in effect until both sides accept this
              proposal.
            </p>
          )}
        </form>
        <details>
          <summary>Current {job.accepted ? "agreed" : "draft"} scope</summary>
          <p className="coord-pre">
            {(job.accepted || job.fields).scope || "Scope needed"}
          </p>
          <p className="coord-pre">
            {(job.accepted || job.fields).deliverables || "Deliverables needed"}
          </p>
        </details>
      </section>
      <section
        id="coord-work-agreement"
        className="coord-work-section coord-section"
        tabIndex={-1}
        hidden={tab !== "Agreement"}
        aria-label="Agreement"
      >
        <h2>
          {job.accepted ? "Your agreed project" : "Review before confirming"}
        </h2>
        <dl className="coord-terms">
          {[
            "scope",
            "exclusions",
            "deliverables",
            "deliveryDeadline",
            "startLocal",
            "timeZone",
            "offeredFee",
            "agreedFee",
            "currency",
            "paymentTerms",
            ...(job.intake?.questions || [])
              .map((q) => q.field)
              .filter(
                (k) =>
                  ![
                    "scope",
                    "exclusions",
                    "deliverables",
                    "deliveryDeadline",
                    "startLocal",
                    "timeZone",
                    "agreedFee",
                    "currency",
                    "paymentTerms",
                  ].includes(k),
              ),
          ]
            .filter((k) => job.fields[k])
            .map((k) => (
              <React.Fragment key={k}>
                <dt>{termLabels[k]}</dt>
                <dd>{(job.accepted || job.fields)[k]}</dd>
              </React.Fragment>
            ))}
        </dl>
        {job.proposal && (
          <section className="coord-notice">
            <h3>Proposed revision</h3>
            <p>
              Submitted by {job.proposal.author}. Current agreed terms remain
              active.
            </p>
            <dl className="coord-terms">
              {Object.keys(job.proposal.fields)
                .filter(
                  (k) =>
                    job.proposal.fields[k] !== job.accepted[k] &&
                    !privateFields.has(k),
                )
                .map((k) => (
                  <React.Fragment key={k}>
                    <dt>{termLabels[k]}</dt>
                    <dd>{job.proposal.fields[k] || "Removed"}</dd>
                  </React.Fragment>
                ))}
            </dl>
            <button
              disabled={
                busy ||
                !canEdit ||
                (client
                  ? job.proposal.clientApproved
                  : job.proposal.providerApproved)
              }
              onClick={() =>
                command(job, "accept_proposal", {
                  proposalId: job.proposal.id,
                })
              }
            >
              {(
                client
                  ? job.proposal.clientApproved
                  : job.proposal.providerApproved
              )
                ? "Your approval is recorded"
                : "Accept proposed revision"}
            </button>
            <button
              disabled={busy || !canEdit}
              onClick={() => command(job, "reject_proposal")}
            >
              Reject proposal
            </button>
          </section>
        )}
        {!job.accepted && canEdit && (
          <>
            <p>
              Provider: {job.providerApproved ? "approved" : "not yet approved"}{" "}
              · Client: {job.clientApproved ? "approved" : "not yet approved"}
            </p>
            <p>
              {issues.length
                ? issues.length +
                  " item(s) need attention in the brief or updates."
                : "Required information is complete."}
            </p>
            {["draft", "clarification", "submitted"].includes(job.state) && (
              <button
                disabled={busy || Object.keys(changed).length > 0}
                onClick={() => command(job, "submit")}
              >
                Submit current request
              </button>
            )}
            {!client && (
              <label className="coord-check">
                <input
                  type="checkbox"
                  checked={authorized}
                  onChange={(e) => setAuthorized(e.target.checked)}
                />
                I authorize {price / CREDIT_UNIT} credits when I deliver this
                job’s Completion Brief. Scope approval and field progress use no
                project credits. AI is quoted separately. Later edits and
                reopening carry no second project charge.
              </label>
            )}
            <button
              disabled={
                busy ||
                issues.length > 0 ||
                job.state === "draft" ||
                (!client && !authorized) ||
                Object.keys(changed).length > 0
              }
              onClick={() =>
                command(
                  job,
                  "approve",
                  client ? {} : { authorizedMicros: price },
                )
              }
            >
              {client
                ? "Approve this project"
                : "Approve & authorize job credits"}
            </button>
          </>
        )}
      </section>
      <section
        id="coord-work-updates"
        className="coord-work-section coord-section"
        tabIndex={-1}
        hidden={tab !== "Updates"}
        aria-label="Updates"
      >
        <h2>What needs attention</h2>
        {activity.length > 0 && (
          <details>
            <summary>Recent project activity</summary>
            <ol className="coord-activity">
              {activity.slice(0, 20).map((e) => (
                <li key={e.id}>
                  <strong>{e.label}</strong>
                  <span>
                    {date(e.at)} · Revision {e.revision}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}
        {issues
          .filter((i) => i.kind === "missing")
          .map((i) => (
            <p key={i.field}>{i.label || labels[i.field]} is required.</p>
          ))}
        {job.questions.map((q) => (
          <div className="coord-thread" key={q.id}>
            <strong>{q.text}</strong>
            {q.answer ? (
              <p>{q.answer}</p>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const answer = new FormData(e.currentTarget).get("answer");
                  await command(job, "answer", {
                    questionId: q.id,
                    text: answer,
                  });
                }}
              >
                <label>
                  Your answer
                  <textarea
                    name="answer"
                    rows={2}
                    required
                    maxLength={2000}
                    disabled={!canEdit || busy}
                  />
                </label>
                <button disabled={!canEdit || busy}>Send answer</button>
              </form>
            )}
          </div>
        ))}
        {job.updates.map((u) => (
          <div className="coord-thread" key={u.id}>
            <strong>{u.fields.map((k) => labels[k]).join(", ")} changed</strong>
            <p>
              {date(u.at)} ·{" "}
              {u.acknowledged
                ? "Provider acknowledged"
                : "Provider acknowledgment needed"}
            </p>
            {!client && !u.acknowledged && (
              <button
                disabled={busy || !canEdit}
                onClick={() => command(job, "acknowledge", { updateId: u.id })}
              >
                I’ve reviewed this update
              </button>
            )}
          </div>
        ))}
        {!client && canEdit && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const result = await command(job, "question", { text });
              if (result) setText("");
            }}
          >
            <label>
              Ask the client to clarify
              <textarea
                value={text}
                maxLength={2000}
                required
                rows={2}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <button disabled={busy}>Send question</button>
          </form>
        )}
        {!issues.length && !job.questions.length && !job.updates.length && (
          <p>No unresolved updates.</p>
        )}
      </section>
      <section
        id="coord-work-files"
        className="coord-work-section coord-section"
        tabIndex={-1}
        hidden={tab !== "Files"}
        aria-label="Files"
      >
        <h2>Plans and reference files</h2>
        <p>
          PDF, JPEG or PNG, up to 512 KiB each. Files stay in the provider’s
          private Google Drive.
        </p>
        {fileError && <p role="alert">{fileError}</p>}
        <ul>
          {job.attachments
            .filter((a) => !client || a.visibility === "client")
            .map((a) => (
              <li key={a.id}>
                <a
                  href={
                    "/api/coordination/" +
                    role +
                    "/file?id=" +
                    encodeURIComponent(a.id) +
                    (client ? "" : "&job=" + encodeURIComponent(job.id))
                  }
                >
                  {a.name}
                </a>
                {!client && (
                  <span>
                    {" "}
                    ·{" "}
                    {a.visibility === "client"
                      ? "Shared with client"
                      : "Provider only"}
                  </span>
                )}
              </li>
            ))}
        </ul>
        {canEdit && (
          <label>
            Add a reference file
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              disabled={busy}
              onChange={async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                setFileError("");
                if (file.size > 512 * 1024) {
                  setFileError("Use a file up to 512 KiB.");
                  return;
                }
                try {
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  let content = "";
                  for (let i = 0; i < bytes.length; i += 8192)
                    content += String.fromCharCode(...bytes.slice(i, i + 8192));
                  await upload({
                    name: file.name,
                    type: file.type,
                    content: btoa(content),
                    expectedRevision: job.revision,
                    visibility: "client",
                  });
                  e.target.value = "";
                } catch {
                  setFileError(
                    "File could not be read. Keep the original and try again.",
                  );
                }
              }}
            />
          </label>
        )}
        {(job.fields.otherDocuments || job.fields.reference1Url) && (
          <p className="coord-pre">
            {job.fields.otherDocuments}
            <br />
            {job.fields.reference1Url}
          </p>
        )}
      </section>
      <section
        id="coord-work-progress"
        className="coord-work-section coord-section"
        tabIndex={-1}
        hidden={tab !== "Progress"}
        aria-label="Progress"
      >
        <h2>Project status</h2>
        <JobProgress job={job} />
        <p>{states[job.state]}</p>
        {client && (
          <div className="coord-notice">
            <button
              onClick={() => {
                try {
                  downloadClientWorkOrder(job, { brand });
                  setDownloadNotice(
                    "Work order download started. Check Downloads or your file manager; shared attachments are downloaded separately from Files.",
                  );
                } catch {
                  setDownloadNotice(
                    "The download could not start. Keep this page open and try again.",
                  );
                }
              }}
            >
              Download work order
            </button>
            {downloadNotice && <p role="status">{downloadNotice}</p>}
          </div>
        )}
        {job.completion && (
          <p className="coord-notice">
            <a
              href={
                "/api/coordination/" +
                (client ? "client" : "provider") +
                "/file?job=" +
                encodeURIComponent(job.id) +
                "&id=" +
                encodeURIComponent(job.completion.attachmentId)
              }
            >
              Download{" "}
              {projectTemplateFromIntake(job.intake)?.handoverTitle ||
                "Completion Brief"}
            </a>{" "}
            · Delivered report; original attachments are available in Files.
          </p>
        )}
        {!client &&
          job.projectBilling === "delivery" &&
          job.state === "work_completed" &&
          issues.length === 0 && (
            <CompletionDelivery
              job={job}
              busy={busy}
              command={command}
              prepareCompletion={prepareCompletion}
            />
          )}
        <div className="coord-payment">
          <strong>Provider-reported payment</strong>
          <p>
            {job.fields.paidAmount
              ? job.fields.paidAmount +
                " " +
                job.fields.currency +
                " recorded received" +
                (job.fields.paidDate ? " on " + job.fields.paidDate : "")
              : "Payment receipt has not been confirmed."}
          </p>
          <span className="coord-small">
            This is the provider’s record. Bank settlement is not connected.
          </span>
        </div>
        {client && job.state === "delivered" && (
          <button
            disabled={busy || job.deliveryAccepted}
            onClick={() => command(job, "accept_delivery")}
          >
            {job.deliveryAccepted
              ? "Delivery acknowledged"
              : "Acknowledge delivery"}
          </button>
        )}
        {!client && (
          <>
            {["confirmed", "in_progress", "work_completed"].includes(
              job.state,
            ) && (
              <div className="coord-actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    command(job, "progress", { state: "in_progress" })
                  }
                >
                  Mark in progress
                </button>
                <button
                  disabled={busy || issues.length > 0}
                  onClick={() =>
                    command(job, "progress", { state: "work_completed" })
                  }
                >
                  Mark work completed
                </button>
                {job.projectBilling !== "delivery" && (
                  <button
                    disabled={busy || issues.length > 0}
                    onClick={() =>
                      command(job, "progress", { state: "delivered" })
                    }
                  >
                    Mark delivered
                  </button>
                )}
              </div>
            )}
            <label>
              {closed ? "Reason to reopen" : "Closure / cancellation reason"}
              <textarea
                rows={2}
                value={reason}
                maxLength={2000}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {!closed && !job.accepted && (
              <>
                <label className="coord-check">
                  <input
                    type="checkbox"
                    checked={notifyDecline}
                    disabled={busy || !job.fields.requesterEmail}
                    onChange={(e) => setNotifyDecline(e.target.checked)}
                  />
                  Email the decline response{" "}
                  {job.fields.requesterEmail
                    ? "(optional)"
                    : "(no email provided)"}
                </label>
                <button
                  disabled={busy}
                  onClick={() =>
                    command(job, "decline", { reason, notify: notifyDecline })
                  }
                >
                  Decline request
                </button>
                <p className="coord-small">
                  The client status page will show Declined and any response
                  above, with access ending in 30 days.
                </p>
              </>
            )}
            <div className="coord-actions">
              {job.state === "delivered" && (
                <button
                  disabled={
                    busy ||
                    issues.length > 0 ||
                    (!job.deliveryAccepted && !reason.trim())
                  }
                  onClick={() => command(job, "close", { reason })}
                >
                  Close completed job
                </button>
              )}
              {canEdit && (
                <button
                  disabled={busy || !reason.trim()}
                  onClick={() => command(job, "cancel", { reason })}
                >
                  Cancel job
                </button>
              )}
              {closed && (
                <button
                  disabled={busy || !reason.trim()}
                  onClick={() => command(job, "reopen", { reason })}
                >
                  Reopen for correction
                </button>
              )}
              {closed && job.state !== "archived" && (
                <button
                  disabled={busy}
                  onClick={() =>
                    command(job, "extend", {
                      until: Date.now() + 90 * 86400000,
                    })
                  }
                >
                  Extend client access 90 days
                </button>
              )}
              {closed && job.state !== "archived" && (
                <button
                  disabled={busy || !reason.trim()}
                  onClick={() => command(job, "archive_early", { reason })}
                >
                  Archive now · end client access
                </button>
              )}
              {job.state === "archived" && (
                <p>
                  This archived history is available to the provider. To resume
                  corrections, enter a reason and reopen the job.
                  {invite
                    ? " Send a fresh client sign-in link when ready."
                    : " The prospect uses the private status link received after submission."}
                </p>
              )}
            </div>
            {closed && job.state !== "archived" && (
              <p>
                Archiving now ends client access immediately, retains the
                original records and files, and verifies an archive in your
                private Drive folder. Record a reason before choosing this
                action.
              </p>
            )}
            {invite && !closed && (
              <button disabled={busy || !inviteAvailable} onClick={invite}>
                Send a fresh client sign-in link
              </button>
            )}
            {archive && (
              <p>
                <a
                  href={
                    "https://drive.google.com/file/d/" +
                    encodeURIComponent(archive.fileId) +
                    "/view"
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  Open verified archive in your Google Drive
                </a>
              </p>
            )}
          </>
        )}
      </section>
    </section>
  );
}
