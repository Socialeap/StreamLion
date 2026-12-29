const constructionProgressPhotography = {
  id: "construction-progress-photography-v1",
  pickerSummary: "One site, two visits, and a handover showing what changed.",
  visits: [
    { id: "baseline", label: "Baseline visit" },
    { id: "follow-up", label: "Follow-up visit" },
  ],
  handoverTitle: "Construction Progress Handover",
  intake: {
    name: "Construction Progress Photography",
    description:
      "Document one jobsite over two visits. Capture a baseline, then return at an agreed milestone to repeat the same views and describe what changed.",
    defaults: {
      scope:
        "Document the baseline and a follow-up at the same site. Repeat the agreed photo viewpoints and record visible changes or access exceptions.",
      deliverables: [
        "Photograph V01 storefront exterior",
        "Photograph V02 sales floor from the entry",
        "Photograph V03 sales floor from the rear corner",
        "Photograph V04 agreed build-out detail",
        "Deliver the dated baseline photo set",
        "Deliver the dated follow-up photo set and a summary of visible changes and blocked views",
      ].join("\n"),
      exclusions:
        "Exclude restricted areas and people or sensitive information unless specifically approved for photography.",
    },
    questions: [
      {
        field: "address",
        label: "What is the exact jobsite street address?",
        help: "Confirm the address with the site contact. Use the separate unit, city, state and ZIP fields for the rest of the address.",
        required: true,
      },
      {
        field: "city",
        label: "Which city or locality is the jobsite in?",
        required: true,
      },
      {
        field: "postal",
        label: "What is the jobsite ZIP or postal code?",
        required: true,
      },
      {
        field: "accessInstructions",
        label: "Where should the photographer enter and check in?",
        help: "Include the suite or storefront, the exact entrance, any escort or check-in arrangements, and site access requirements.",
        required: true,
      },
      {
        field: "contact1Name",
        label: "Who is the on-site contact?",
        required: true,
      },
      {
        field: "contact1Phone",
        label: "What number reaches the on-site contact?",
        required: true,
      },
      {
        field: "scope",
        label: "Which areas and fixed viewpoints should both visits cover?",
        help: "List the agreed views, such as storefront, sales floor and back of house, and flag any construction milestone that needs a close-up.",
        required: true,
      },
      {
        field: "proposedTimes",
        label: "What are the two proposed visit windows or milestones?",
        help: "List the baseline visit and the follow-up separately. Include the time zone for timed windows.",
        required: true,
      },
      {
        field: "exclusions",
        label: "What should stay out of the photos?",
        help: "List restricted areas, people, signage or sensitive information to exclude.",
        required: false,
      },
      {
        field: "deliverables",
        label: "What should be delivered after each visit?",
        help: "Review the proposed photo sets and change summary. Keep each viewpoint on its own line so it can be checked on both visits.",
        required: true,
      },
      {
        field: "deliveryDestination",
        label: "Who should receive the photos and where?",
        help: "Specify the approved recipient and delivery channel.",
        required: true,
      },
    ],
  },
};

export const PROJECT_TEMPLATES = [constructionProgressPhotography];

export function projectTemplateById(id) {
  return PROJECT_TEMPLATES.find((template) => template.id === id);
}

export const projectTemplateIntakeId = (template) =>
  "intake-builtin-" + template.id;

export function projectTemplateFromIntake(intake) {
  return intake?.version === 1
    ? PROJECT_TEMPLATES.find(
        (template) => projectTemplateIntakeId(template) === intake.id,
      )
    : undefined;
}

// Record the service preset alongside the project's existing source provenance
// so workbooks and project exports keep its version in the same project row.
const sourcePrefix = "StreamLion project template: ";
export function projectTemplateFor(project) {
  const firstLine = project?.sourceNotes?.split(/\r?\n/, 1)[0] || "";
  return firstLine.startsWith(sourcePrefix)
    ? projectTemplateById(firstLine.slice(sourcePrefix.length))
    : undefined;
}

export function projectSourceText(project) {
  const value = project?.sourceNotes || "";
  return projectTemplateFor(project)
    ? value.split(/\r?\n/).slice(1).join("\n")
    : value;
}

export function templateSourceNotes(template, sources = "") {
  return [sourcePrefix + template.id, sources].filter(Boolean).join("\n");
}

export function applyProjectTemplate(fields, template) {
  const next = { ...fields };
  for (const [field, value] of Object.entries(template.intake.defaults)) {
    if (!next[field]?.trim()) next[field] = value;
  }
  next.sourceNotes = templateSourceNotes(template, projectSourceText(fields));
  return next;
}
