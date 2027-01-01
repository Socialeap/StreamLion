import {
  emptyProductionPlan,
  flightDecisions,
  productionLimits,
} from "./production-plan.js";

export default function ProductionPlan({ template, value, onChange }) {
  const plan = value || emptyProductionPlan;
  const update = (event) => {
    const { name, value } = event.currentTarget;
    onChange({ ...plan, [name]: value });
  };
  const fields = [
    { name: "crew", label: "Crew assignments and roles" },
    { name: "gear", label: "Professional gear and backup kit" },
  ];

  return (
    <section className="access-card" aria-label="Crew, gear and flight planning">
      <h3>Crew and gear</h3>
      {fields.map(({ name, label }) => (
        <label key={name}>
          {label}
          <small className="hint">
            {[template.ground?.[name], template.aerial?.[name]].filter(Boolean).join(" ")}
          </small>
          <textarea
            name={name}
            value={plan[name]}
            maxLength={productionLimits[name]}
            rows={3}
            onChange={update}
          />
        </label>
      ))}
      {template.aerial && (
        <>
          <h3>Aerial readiness</h3>
          <label>
            Remote pilot in command
            <input name="pilot" value={plan.pilot} maxLength={productionLimits.pilot} onChange={update} />
          </label>
          <label>
            Pilot’s flight decision
            <select name="flightDecision" value={plan.flightDecision} onChange={update}>
              {Object.entries(flightDecisions).map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Decision and coverage notes for the client
            <textarea
              name="flightNote"
              value={plan.flightNote}
              maxLength={productionLimits.flightNote}
              rows={3}
              onChange={update}
              placeholder="Confirm conditions and any applicable permissions. If coverage was skipped, record why and the agreed fallback."
            />
          </label>
          <p className="hint">The remote pilot makes the flight decision and confirms any required permissions and authorizations.</p>
        </>
      )}
    </section>
  );
}
