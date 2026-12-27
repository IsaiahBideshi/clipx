import { useRef } from "react";
import { Button, Slider, TextField, ToggleButton, ToggleButtonGroup } from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import SubtitlesIcon from "@mui/icons-material/Subtitles";
import TitleIcon from "@mui/icons-material/Title";
import { TEXT_FONTS, TEXT_SIZES } from "../lib/texts.js";

const LOOKS = [
  { value: "outline", label: "Outline" },
  { value: "box", label: "Box" },
  { value: "plain", label: "Plain" },
];
const COLORS = ["#ffffff", "#000000", "#ffe14d", "#ff5c5c", "#5ce07f", "#5cc8ff", "#c98bff"];

function blurWhenPicked(input) {
  input?.addEventListener("change", () => input.blur());
}

function blurControls() {
  if (!document.activeElement?.matches("textarea, input[type=color]")) {
    document.activeElement?.blur();
  }
}

export default function TextOptions({ item, inputRef, onAdd, onChange, onDelete }) {
  const typingRef = useRef(null);
  const startTyping = () => {
    typingRef.current = {};
  };

  return (
    <div className="part-options" onPointerUp={blurControls}>
      <div className="text-options-add">
        <Button variant="outlined" size="small" startIcon={<TitleIcon />} onClick={() => onAdd("text")}>Add text</Button>
        <Button variant="outlined" size="small" startIcon={<SubtitlesIcon />} onClick={() => onAdd("subtitle")}>Add subtitle</Button>
      </div>
      {!item && (
        <p className="part-options-note">
          Text can go anywhere on the video. Subtitles share one place and style. Click one on the video or the timeline to change it.
        </p>
      )}

      {item && (
        <>
          <div className="text-options-heading">
            <p className="eyebrow">{item.kind === "subtitle" ? "Subtitle" : "Text"}</p>
            <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>
          </div>
          <TextField
            fullWidth
            multiline
            minRows={2}
            maxRows={6}
            size="small"
            value={item.text}
            inputRef={inputRef}
            slotProps={{ htmlInput: { "aria-label": item.kind === "subtitle" ? "Subtitle" : "Text", maxLength: 500 } }}
            onFocus={startTyping}
            onChange={(e) => onChange({ text: e.target.value }, typingRef.current)}
            onKeyDown={(e) => e.key === "Escape" && e.target.blur()}
          />

          {item.kind === "subtitle" && <p className="part-options-note">The style and place below apply to every subtitle.</p>}

          <h5 id="text-font">Font</h5>
          <ToggleButtonGroup exclusive fullWidth size="small" color="primary" className="text-options-fonts" aria-labelledby="text-font" value={item.font} onChange={(_event, font) => font && onChange({ font })}>
            {TEXT_FONTS.map(({ name, label, weight }) => (
              <ToggleButton key={name} value={name} style={{ fontFamily: `"${name}"`, fontWeight: weight }}>{label}</ToggleButton>
            ))}
          </ToggleButtonGroup>

          <h5>Size</h5>
          <Slider
            size="small"
            min={TEXT_SIZES.text[0] * 100}
            max={TEXT_SIZES.text[1] * 100}
            step={0.5}
            value={item.size * 100}
            aria-label="Text size"
            onChange={(_event, value) => onChange({ size: value / 100 })}
          />

          <h5 id="text-look">Look</h5>
          <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="text-look" value={item.look} onChange={(_event, look) => look && onChange({ look })}>
            {LOOKS.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
          </ToggleButtonGroup>

          <h5>Color</h5>
          <input
            ref={blurWhenPicked}
            type="color"
            className="text-options-color"
            list="text-colors"
            value={item.color}
            aria-label="Text color"
            onFocus={startTyping}
            onChange={(e) => onChange({ color: e.target.value }, typingRef.current)}
          />
          <datalist id="text-colors">
            {COLORS.map((color) => <option key={color} value={color} />)}
          </datalist>
        </>
      )}
    </div>
  );
}
