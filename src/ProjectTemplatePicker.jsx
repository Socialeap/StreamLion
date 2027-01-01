import { useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Camera,
  FileText,
  HardHat,
  Ruler,
  Video,
  Plane,
} from "lucide-react";
import { aerialTemplateFor, PROJECT_TEMPLATES } from "./project-templates.js";

const cards = [
  {
    name: "General Project",
    summary: "Start a custom project and add the requirements you need.",
    checklist: "Build from a brief or add tasks as you go.",
    handover: "Completion Brief",
    brief: "Use your own brief or enter the details.",
    icon: FileText,
  },
  ...PROJECT_TEMPLATES.map((template) => ({
    name: template.intake.name,
    summary: template.pickerSummary,
    checklist: template.pickerChecklist,
    handover: template.handoverTitle,
    brief: template.pickerBrief,
    icon: {
      "3d-capture-v1": Box,
      "floor-plan-v1": Ruler,
      "property-photography-v1": Camera,
      "construction-progress-photography-v1": HardHat,
      "on-location-video-v1": Video,
      "drone-photo-video-v1": Plane,
    }[template.id] || FileText,
    template,
  })),
];

export default function ProjectTemplatePicker({
  selected,
  disabled,
  onSelect,
}) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      cards.findIndex(({ template }) => template?.id === (selected?.baseId || selected?.id)),
    ),
  );
  const [aerialSelection, setAerialSelection] = useState(selected?.baseId);
  const startTouch = useRef(null);
  const card = cards[index];
  const Icon = card.icon;
  const aerial = aerialTemplateFor(card.template?.id);
  const includeAerial = Boolean(aerial && aerialSelection === card.template?.id);
  const choice = includeAerial ? aerial : card.template;

  function browse(direction) {
    setIndex(
      (previous) => (previous + direction + cards.length) % cards.length,
    );
  }

  return (
    <section
      className="project-template-picker"
      aria-label="Project templates"
      aria-roledescription="carousel"
      onKeyDown={(event) => {
        if (disabled || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        browse(event.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      {selected && (
        <p className="hint">
          Current template: <strong>{selected.intake.name}</strong>
        </p>
      )}
      <div className="project-template-controls">
        <button
          type="button"
          disabled={disabled}
          aria-label="Previous template"
          onClick={() => browse(-1)}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <div className="project-template-pagination" role="group" aria-label="Browse templates">
          {cards.map(({ name }, position) => (
            <button
              key={name}
              type="button"
              disabled={disabled}
              aria-label={`Show ${name} template`}
              aria-current={position === index ? "true" : undefined}
              onClick={() => setIndex(position)}
            >
              <span aria-hidden="true" />
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={disabled}
          aria-label="Next template"
          onClick={() => browse(1)}
        >
          <ArrowRight size={18} aria-hidden="true" />
        </button>
      </div>
      <div
        className="project-template-card"
        role="group"
        aria-roledescription="slide"
        aria-label={`${index + 1} of ${cards.length}`}
        onTouchStart={(event) => {
          startTouch.current =
            event.touches.length === 1
              ? [event.touches[0].clientX, event.touches[0].clientY]
              : null;
        }}
        onTouchEnd={(event) => {
          const start = startTouch.current;
          startTouch.current = null;
          const touch = event.changedTouches[0];
          if (disabled || !start || !touch) return;
          const x = touch.clientX - start[0];
          const y = touch.clientY - start[1];
          if (Math.abs(x) >= 44 && Math.abs(x) > Math.abs(y) * 1.5)
            browse(x < 0 ? 1 : -1);
        }}
        onTouchCancel={() => {
          startTouch.current = null;
        }}
      >
        <div className="project-template-card-header">
          <span className="project-template-icon">
            <Icon size={25} aria-hidden="true" />
          </span>
          <div>
            <h3>{card.name}</h3>
            <p>{card.summary}</p>
          </div>
        </div>
        <dl className="project-template-outcomes">
          <div>
            <dt>Client brief</dt>
            <dd>{card.brief}{includeAerial && " Includes aerial views and a backup window."}</dd>
          </div>
          <div>
            <dt>Checklist</dt>
            <dd>{card.checklist}{includeAerial && " Includes pilot, aircraft kit, and flight decision."}</dd>
          </div>
          <div>
            <dt>Handover</dt>
            <dd>{choice?.handoverTitle || card.handover}</dd>
          </div>
        </dl>
        {aerial && (
          <label className="check-label">
            <input
              type="checkbox"
              checked={includeAerial}
              disabled={disabled}
              onChange={(event) => setAerialSelection(event.target.checked ? card.template.id : undefined)}
            />
            Add drone coverage to this project
          </label>
        )}
        <button
          type="button"
          className="primary"
          disabled={disabled}
          onClick={() => onSelect(choice)}
        >
          {includeAerial ? "Use template with drone coverage" : `Use ${card.name}`} <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {card.name}, {index + 1} of {cards.length}
      </span>
    </section>
  );
}
