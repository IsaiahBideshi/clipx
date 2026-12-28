import { Button, Slider, ToggleButton, ToggleButtonGroup } from "@mui/material";
import BlurOnIcon from "@mui/icons-material/BlurOn";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FilterBAndWIcon from "@mui/icons-material/FilterBAndW";
import FlashOnIcon from "@mui/icons-material/FlashOn";
import VibrationIcon from "@mui/icons-material/Vibration";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import { NEW_EFFECTS, ZOOM_SIZES } from "../lib/effects.js";

const ICONS = { zoom: ZoomInIcon, blur: BlurOnIcon, shake: VibrationIcon, flash: FlashOnIcon, gray: FilterBAndWIcon };
const HINTS = {
  zoom: "Drag the box on the video to choose what to zoom in on, and a corner to zoom more or less. Press play to see it.",
  blur: "Drag the box on the video over what you want to hide, and a corner to resize it. Check it again if you change the video's shape or screen.",
};
const MOVES = [
  { value: "smooth", label: "Smooth" },
  { value: "instant", label: "Instant" },
  { value: "slow", label: "Slow" },
];
const LOOKS = [
  { value: "blur", label: "Blurred" },
  { value: "pixels", label: "Pixelated" },
];

export default function EffectOptions({ item, onAdd, onChange, onDelete }) {
  return (
    <div className="part-options" onPointerUp={() => document.activeElement?.blur()}>
      <div className="text-options-add">
        {Object.entries(NEW_EFFECTS).map(([effect, { name }]) => {
          const Icon = ICONS[effect];
          return <Button key={effect} variant="outlined" size="small" startIcon={<Icon />} onClick={() => onAdd(effect)}>{name}</Button>;
        })}
      </div>
      {!item && <p className="part-options-note">Effects start at the playhead. Drag their ends on the timeline to change how long they last. Text and images stay on top.</p>}

      {item && (
        <>
          <div className="text-options-heading">
            <p className="eyebrow">{item.name}</p>
            <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>
          </div>
          <p className="part-options-note">{HINTS[item.effect] ?? "Drag its ends on the timeline to change how long it lasts."}</p>

          {item.effect === "zoom" && (
            <>
              <h5>Zoom <span>{(1 / item.size).toFixed(1)}×</span></h5>
              <Slider
                size="small"
                min={1 / ZOOM_SIZES[1]}
                max={1 / ZOOM_SIZES[0]}
                step={0.05}
                value={1 / item.size}
                aria-label="Zoom"
                onChange={(_event, value) => onChange({ size: 1 / value })}
              />
              <h5 id="effect-move">Movement</h5>
              <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="effect-move" value={item.move} onChange={(_event, move) => move && onChange({ move })}>
                {MOVES.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
              </ToggleButtonGroup>
            </>
          )}

          {item.effect === "blur" && (
            <>
              <h5 id="effect-look">Look</h5>
              <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="effect-look" value={item.look} onChange={(_event, look) => look && onChange({ look })}>
                {LOOKS.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
              </ToggleButtonGroup>
            </>
          )}

          {item.strength !== undefined && (
            <>
              <h5>Strength <span>{item.strength}%</span></h5>
              <Slider size="small" min={10} max={100} step={5} value={item.strength} aria-label="Strength" onChange={(_event, strength) => onChange({ strength })} />
            </>
          )}
        </>
      )}
    </div>
  );
}
