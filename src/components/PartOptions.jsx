import { Slider, ToggleButton, ToggleButtonGroup } from "@mui/material";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4];

export default function PartOptions({ part, split, vertical, onSpeed, onMuted, onVertical, onCrop }) {
  const target = split ? "this part" : "the clip";

  return (
    <div className="part-options" onPointerUp={() => document.activeElement?.blur()}>
      <p className="eyebrow">{split ? "Highlighted part" : "Clip"}</p>
      {!part && <p className="part-options-note">Click a part on the timeline to change its speed, sound or screen.</p>}

      <h5 id="part-speed">Speed</h5>
      <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="part-speed" disabled={!part} value={part?.speed ?? null} onChange={(_event, speed) => speed && onSpeed(speed)}>
        {SPEEDS.map((speed) => <ToggleButton key={speed} value={speed}>{speed}×</ToggleButton>)}
      </ToggleButtonGroup>

      <h5 id="part-sound">Sound</h5>
      <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="part-sound" disabled={!part} value={part?.muted ?? null} onChange={(_event, muted) => muted !== null && onMuted(muted)}>
        <ToggleButton value={false}>On</ToggleButton>
        <ToggleButton value>Muted</ToggleButton>
      </ToggleButtonGroup>

      <p className="eyebrow">Whole video</p>
      <h5 id="clip-shape">Shape</h5>
      <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="clip-shape" value={vertical} onChange={(_event, value) => value !== null && onVertical(value)}>
        <ToggleButton value={false}>Original</ToggleButton>
        <ToggleButton value>Vertical 9:16</ToggleButton>
      </ToggleButtonGroup>

      {vertical && (
        <>
          <h5>Picture position for {target}</h5>
          <Slider
            size="small"
            min={0}
            max={100}
            marks={[{ value: 50 }]}
            value={Math.round((part?.crop ?? 0.5) * 100)}
            disabled={!part}
            aria-label={`Picture position for ${target}`}
            onChange={(_event, value) => onCrop(value / 100)}
          />
          <div className="part-options-ends">
            <span>Left</span>
            <span>Right</span>
          </div>
        </>
      )}
    </div>
  );
}
