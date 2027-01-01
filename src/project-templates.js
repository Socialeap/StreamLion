import { droneCoverage, locationVideo, withAerialCoverage } from "./production-templates.js";

const spatialIntake = {
  name: "3D capture",
  description:
    "Define the rooms, access and final hosting or handoff before confirming the visit.",
  defaults: {
    deliverables: "3D tour; confirm any additional outputs in the brief.",
  },
  questions: [
    {
      field: "scope",
      label: "Which areas need a 3D capture?",
      help: "List rooms, floors, outdoor areas and any special purpose for the capture.",
      required: true,
    },
    {
      field: "propertySizeSqFt",
      label: "Approximate area to capture (sq ft)",
      help: "Leave blank if unknown and ask the provider for help confirming the size.",
      required: true,
    },
    {
      field: "deliveryDestination",
      label: "Hosting and account handoff",
      help: "Who should receive or own the tour? Describe hosting and transfer expectations.",
      required: true,
    },
    {
      field: "document1Url",
      label: "Large-site floor plan or reference link",
      help: "Use an HTTPS reference link, or ask the provider to agree another way to supply it.",
      required: false,
      when: { field: "propertySizeSqFt", op: "greater_than", value: "10000" },
    },
  ],
};

const floorPlanIntake = {
  name: "Floor plan",
  description:
    "Confirm coverage, required outputs and the intended use of the plan.",
  defaults: {
    deliverables:
      "Floor plan; confirm dimensions, format and intended use with the provider.",
  },
  questions: [
    {
      field: "scope",
      label: "Which floors and areas need a plan?",
      help: "Describe the intended use and any measurements or spaces that need special attention.",
      required: true,
    },
    {
      field: "propertySizeSqFt",
      label: "Approximate plan area (sq ft)",
      help: "Leave blank if the area still needs to be confirmed.",
      required: true,
    },
    {
      field: "deliveryDestination",
      label: "Plan format and delivery instructions",
      help: "State the file format and who should receive it.",
      required: true,
    },
  ],
};

const propertyPhotoIntake = {
  name: "Property photography",
  description:
    "Agree the shot coverage, exclusions, delivery and access arrangements.",
  defaults: {
    deliverables:
      "Property photographs; agree the final selection and delivery format.",
  },
  questions: [
    {
      field: "scope",
      label: "Which spaces and shots are needed?",
      help: "Describe the purpose, priority rooms and required views.",
      required: true,
    },
    {
      field: "exclusions",
      label: "Photography exclusions",
      help: "List people, belongings or areas that must stay out of the photographs.",
      required: false,
    },
    {
      field: "deliveryDeadline",
      label: "When are the photographs needed?",
      help: "Include a timezone if the exact delivery time matters.",
      required: true,
    },
  ],
};

const standardTemplates = [
  {
    id: "3d-capture-v1",
    intake: spatialIntake,
    pickerSummary: "Capture an agreed space and hand off a working 3D tour or model.",
    pickerBrief: "Scan areas, access, hosting, and ownership.",
    pickerChecklist: "Access, scan coverage, model review, and transfer.",
    handoverTitle: "3D Capture Handover",
    evidenceTitle: "Capture evidence and notes",
    checklist: [
      {
        label: "Confirm scan boundaries, access, and privacy restrictions",
        kind: "review",
      },
      {
        label: "Capture the agreed areas and record any gaps",
        kind: "capture",
      },
      {
        label: "Review the model for coverage, navigation, and privacy",
        kind: "review",
      },
      {
        label: "Verify the tour link and any agreed hosting or account transfer",
        kind: "delivery",
      },
    ],
  },
  {
    id: "floor-plan-v1",
    intake: floorPlanIntake,
    pickerSummary: "Survey the requested spaces and hand off a floor plan in the agreed format.",
    pickerBrief: "Floors, measurements, file format, and intended use.",
    pickerChecklist: "Floor coverage, measurements, and checks for scale and units.",
    handoverTitle: "Floor Plan Handover",
    evidenceTitle: "Room readings and survey evidence",
    checklist: [
      {
        label: "Confirm the floors, units, and any dimensions that need special attention",
        kind: "review",
      },
      {
        label: "Measure the agreed spaces and record inaccessible areas",
        kind: "capture",
      },
      {
        label: "Cross-check key readings and flag any discrepancies",
        kind: "review",
      },
      {
        label: "Verify floor labels, units, scale, and agreed file formats",
        kind: "delivery",
      },
    ],
  },
  {
    id: "property-photography-v1",
    intake: propertyPhotoIntake,
    pickerSummary: "Capture the agreed shot list and deliver a reviewed photo set.",
    pickerBrief: "Priority rooms, required shots, exclusions, and deadline.",
    pickerChecklist: "Shot list, exclusions, image review, and gallery delivery.",
    handoverTitle: "Property Photography Handover",
    evidenceTitle: "Field photos and notes",
    checklist: [
      {
        label: "Confirm the shot list, access, and privacy exclusions",
        kind: "review",
      },
      {
        label: "Photograph the priority rooms and agreed exterior views",
        kind: "capture",
      },
      {
        label: "Review image coverage, sharpness, and any missed shots",
        kind: "review",
      },
      {
        label: "Check the gallery or files against the agreed selection and format",
        kind: "delivery",
      },
    ],
  },
];

const constructionProgressPhotography = {
  id: "construction-progress-photography-v1",
  pickerSummary: "One site, two visits, and a handover showing what changed.",
  pickerBrief: "Site access, fixed viewpoints, and two visit windows.",
  pickerChecklist: "Repeat agreed viewpoints at baseline and follow-up.",
  evidenceTitle: "Field photos and notes",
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

export const PROJECT_TEMPLATES = [
  ...standardTemplates,
  constructionProgressPhotography,
  locationVideo,
  droneCoverage,
];

const aerialVariants = [
  standardTemplates.find(({ id }) => id === "property-photography-v1"),
  locationVideo,
].map(withAerialCoverage);
export const PROJECT_TEMPLATE_OPTIONS = [...PROJECT_TEMPLATES, ...aerialVariants];

export function aerialTemplateFor(baseId) {
  return aerialVariants.find((template) => template.baseId === baseId);
}

export function projectTemplateById(id) {
  return PROJECT_TEMPLATE_OPTIONS.find((template) => template.id === id);
}

export const projectTemplateIntakeId = (template) =>
  "intake-builtin-" + template.id;

export function projectTemplateFromIntake(intake) {
  return intake?.version === 1
    ? PROJECT_TEMPLATE_OPTIONS.find(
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

export function withProjectTemplate(fields, template) {
  const previous = projectTemplateFor(fields);
  if (previous?.id === template?.id) return fields;

  const next = { ...fields, sourceNotes: projectSourceText(fields) };
  for (const [field, value] of Object.entries(previous?.intake.defaults || {})) {
    if (next[field] === value) next[field] = "";
  }
  return template ? applyProjectTemplate(next, template) : next;
}
