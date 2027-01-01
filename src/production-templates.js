const work = (label) => ({ label, kind: "review" });
const delivery = (label) => ({ label, kind: "delivery" });
const question = (field, label, help, required = true) => ({
  field,
  label,
  help,
  required,
});

const deliveryQuestion = question(
  "deliveryDestination",
  "Who reviews and receives the media?",
  "Name the approving contact, preferred review channel, and final delivery location.",
);

const ground = {
  crew: "Producer or client lead, camera operator, sound or lighting support, and editor. One person can cover several roles.",
  gear: "Camera bodies and lenses, gimbal or tripod, microphones and headphones, lights, spare batteries, media, and backup storage.",
};

const aerial = {
  crew: "Remote pilot in command, visual observer if used, and client or site contact.",
  gear: "Aircraft, controller, charged flight batteries and spares, props, filters, media, and backup storage.",
};

const aerialShots = [
  "Aerial: Exterior establishing view",
  "Aerial: Property and surrounding context",
].join("\n");

const aerialOutput =
  "Aerial photo or video files in the agreed format and resolution.";
const aerialChecklist = [
  work("Confirm the pilot, site access, weather window, and applicable permissions"),
  work("Check aircraft, controller, batteries, media, and backup equipment"),
  work("Review aerial footage for coverage and log skipped views"),
  delivery("Confirm aerial files, exclusions, and any agreed reshoot"),
];

export const locationVideo = {
  id: "on-location-video-v1",
  pickerSummary: "Plan a property walkthrough, interview, or small-crew commercial shoot.",
  pickerBrief: "Locations, shots, access, revisions, and delivery formats.",
  pickerChecklist: "Crew assignments, gear, shot list, and media backup.",
  handoverTitle: "On-Location Video Handover",
  evidenceTitle: "Coverage notes and reference clips",
  production: { ground },
  intake: {
    name: "On-Location Video Shoot",
    description: "Plan a single-location video shoot for a freelancer or small crew.",
    defaults: {
      scope: [
        "Ground: Entrance or location establishing shot",
        "Ground: Walkthrough of the agreed spaces",
        "Ground: Featured details and B-roll",
      ].join("\n"),
      deliverables: "Agreed footage or edited masters and cutdowns.",
    },
    questions: [
      question("scope", "What should we film and which shots are essential?", "Describe the audience and shoot type. Put each approved shot on its own Ground: line. Include interviews and B-roll where applicable."),
      question("accessInstructions", "How do we get in, load in, and work on site?", "Record the site contact, access window, staging or parking, room access, power, noise limits, and location or appearance permissions."),
      question("proposedTimes", "What is the proposed shoot window?", "Include time zone and any availability constraints for participants."),
      question("notes", "Are there crew, gear, or technical requirements?", "Share client requirements for sound, lighting, stabilization, accessibility, crew access, or capture format. The crew can keep its assignments and kit list in Prepare.", false),
      question("exclusions", "What should stay off camera?", "List restricted areas, people, signs, or unapproved material.", false),
      question("deliverables", "What versions and usage are included?", "Specify shoot-only or edit, runtimes, aspect ratios, captions, revision rounds, and whether originals are included."),
      question("deliveryDeadline", "When are the review and final files due?", "Specify dates and time zone when timing matters."),
      deliveryQuestion,
    ],
  },
  checklist: [
    work("Confirm access, shoot schedule, approvals, and appearance or location releases"),
    work("Assign crew roles and check camera, stabilization, lighting, and audio gear"),
    work("Check focus, exposure, audio where applicable, and media backup before wrap"),
    delivery("Verify agreed masters, cutdowns, captions, original files, and review status"),
  ],
};

export const droneCoverage = {
  id: "drone-photo-video-v1",
  pickerSummary: "Coordinate aerial photography or video for one property or site.",
  pickerBrief: "Site, aerial views, proposed flight window, and weather fallback.",
  pickerChecklist: "Pilot and crew, aircraft kit, flight decision, and aerial shot list.",
  handoverTitle: "Drone Photo & Video Handover",
  evidenceTitle: "Aerial coverage notes and sample media",
  production: { aerial },
  intake: {
    name: "Drone Photo & Video",
    description: "Plan aerial stills or footage with a remote pilot for a property or site.",
    defaults: { scope: aerialShots, deliverables: aerialOutput },
    questions: [
      question("scope", "Which aerial views and outputs are needed?", "Put each approved shot on its own Aerial: line and describe the subject or feature."),
      question("accessInstructions", "Who controls site access and ground permissions?", "Record the site contact, property boundaries, restrictions, and areas to keep clear."),
      question("proposedTimes", "What are the primary and backup windows?", "Include time zone and who can approve a weather or access reschedule."),
      question("notes", "What crew, equipment, or restrictions should the pilot know about?", "Identify coordination or insurance requirements and restrictions. The remote pilot confirms the actual crew, equipment and go/no-go decision in Prepare.", false),
      question("exclusions", "Which views, properties, or people should be excluded?", "List privacy restrictions and any approved ground-only alternatives.", false),
      question("deliverables", "Which stills or clips should be handed over?", "Specify stills, source clips, edited footage, resolution, format, usage, and any approved fallback if coverage is missed."),
      question("deliveryDeadline", "When are the files due?", "Include time zone when timing matters."),
      deliveryQuestion,
    ],
  },
  checklist: aerialChecklist,
};

export function withAerialCoverage(base) {
  const defaults = base.intake.defaults;
  return {
    ...base,
    id: base.id.replace(/-v1$/, "-aerial-v1"),
    baseId: base.id,
    handoverTitle: base.handoverTitle.replace(" Handover", " & Aerial Handover"),
    production: {
      ground: base.production?.ground || {
        crew: "Lead photographer, assistant if used, and client or site contact.",
        gear: "Camera bodies, lenses, tripod, lighting, batteries, media, and backup storage.",
      },
      aerial,
    },
    intake: {
      ...base.intake,
      name: base.intake.name + " + Drone Coverage",
      description: base.intake.description + " Include aerial coverage in the same job.",
      defaults: {
        ...defaults,
        scope: [defaults.scope || "Ground: Agreed interiors and exterior views", aerialShots].join("\n"),
        deliverables: [defaults.deliverables, aerialOutput].filter(Boolean).join("\n"),
      },
      questions: [
        question("scope", "Which ground and aerial views are required?", "List each must-have shot on its own Ground: or Aerial: line. Agree which areas and angles are excluded."),
        question("accessInstructions", "What access and location permissions are confirmed?", "Include the site contact, crew access, applicable permissions, and site restrictions for ground and aerial work."),
        question("proposedTimes", "What are the shoot window and aerial weather fallback?", "Include the time zone and who approves any reschedule."),
        question("notes", "What crew, gear, or technical requirements apply?", "Share client requirements. The provider records roles, equipment, and the pilot decision in Prepare.", false),
        question("exclusions", "What should stay out of the coverage?", "Include privacy restrictions and any fallback coverage the client accepts.", false),
        question("deliverables", "What files and versions are included?", "Distinguish ground and aerial media, formats and usage, and any edits, review rounds or original files."),
        question("deliveryDeadline", "When are review and delivery due?", "Include review, final dates and the time zone as applicable."),
        deliveryQuestion,
      ],
    },
    checklist: [...base.checklist, ...aerialChecklist],
  };
}
