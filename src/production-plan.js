export const productionLimits = {
  crew: 2000,
  gear: 2000,
  pilot: 200,
  flightNote: 1000,
};

export const flightDecisions = {
  pending: "Decision pending",
  go: "Pilot recorded go",
  "no-go": "Pilot recorded no-go",
};

export const emptyProductionPlan = {
  crew: "",
  gear: "",
  pilot: "",
  flightDecision: "pending",
  flightNote: "",
};

export function validateProductionPlan(plan) {
  if (
    !plan ||
    Object.entries(productionLimits).some(
      ([key, limit]) => typeof plan[key] !== "string" || plan[key].length > limit,
    ) ||
    !Object.hasOwn(flightDecisions, plan.flightDecision)
  )
    throw new Error("Check the crew, gear and flight-decision details.");
}

export function productionShot(line) {
  const match = line.match(/^(ground|aerial):\s*(\S.*)$/i);
  if (!match || /^(no|skip|omit|avoid|exclude|do not|don't)\b/i.test(match[2]))
    return null;
  const coverage = match[1].toLowerCase();
  const title = coverage === "aerial" ? "Aerial" : "Ground";
  return {
    label: `${title}: ${match[2]}`,
    area: `${title} · ${match[2]}`.slice(0, 200).trimEnd(),
    kind: "capture",
  };
}

export function productionIssues(template, plan) {
  if (!template?.production) return [];
  const details = plan.production || emptyProductionPlan;
  const issues = [];
  if (!details.crew.trim()) issues.push("Record the crew assignments and roles.");
  if (!details.gear.trim()) issues.push("Record the equipment and backup kit.");
  for (const coverage of ["ground", "aerial"]) {
    if (!template.production[coverage]) continue;
    const shots = plan.requirements.filter(
      ({ kind, label }) =>
        kind === "capture" && label.toLowerCase().startsWith(coverage + ":"),
    );
    if (!shots.length) issues.push(`Add at least one ${coverage} shot to the checklist.`);
    if (
      coverage === "aerial" &&
      details.flightDecision !== "go" &&
      shots.some(({ state }) => state === "done")
    )
      issues.push("Resolve the checked aerial shots against the pilot’s flight decision.");
  }
  if (template.production.aerial) {
    if (!details.pilot.trim()) issues.push("Record the remote pilot in command.");
    if (details.flightDecision === "pending" || !details.flightNote.trim())
      issues.push("Record the pilot’s go/no-go decision and reason.");
  }
  return issues;
}
