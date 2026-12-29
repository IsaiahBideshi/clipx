import { Button, Slider, ToggleButton, ToggleButtonGroup } from "@mui/material";
import BlurOnIcon from "@mui/icons-material/BlurOn";
import FilterBAndWIcon from "@mui/icons-material/FilterBAndW";
import FlashOnIcon from "@mui/icons-material/FlashOn";
import VibrationIcon from "@mui/icons-material/Vibration";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ItemHeading from "./ItemHeading.jsx";
import SizeField from "./SizeField.jsx";
import { BLUR_SIZES, NEW_EFFECTS, ZOOM_SIZES } from "../lib/effects.js";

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

const BLUR_SIDES = [{ side: "width", label: "Width" }, { side: "height", label: "Height" }];

export default function EffectOptions({ item, steps, onAdd, onChange, onDelete }) {
  return (
    <div className="part-options" onPointerUp={() => document.activeElement?.blur()}>
      <div className="text-options-add">
        {Object.entries(NEW_EFFECTS).map(([effect, { name }]) => {
          const Icon = ICONS[effect];
          return <Button key={effect} variant="outlined" size="small" startIcon={<Icon />} onClick={() => onAdd(effect)}>{name}</Button>;
        })}
      </div>
      <ItemHeading title={item?.name} steps={steps} onDelete={onDelete} />
      {!item && <p className="part-options-note">Effects start at the playhead. Drag their ends on the timeline to change how long they last. Text and images stay on top.</p>}

      {item && (
        <>
          <p className="part-options-note">{HINTS[item.effect] ?? "Drag its ends on the timeline to change how long it lasts."}</p>

          {item.effect === "zoom" && (
            <>
              <SizeField
                label="Zoom"
                unit="×"
                min={1 / ZOOM_SIZES[1]}
                max={1 / ZOOM_SIZES[0]}
                step={0.1}
                value={1 / item.size}
                onChange={(zoom, typing) => onChange({ size: 1 / zoom }, typing)}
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
              {BLUR_SIDES.map(({ side, label }) => (
                <SizeField
                  key={side}
                  label={label}
                  min={BLUR_SIZES[0] * 100}
                  max={BLUR_SIZES[1] * 100}
                  value={item[side] * 100}
                  onChange={(size, typing) => onChange({ [side]: size / 100 }, typing)}
                />
              ))}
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
