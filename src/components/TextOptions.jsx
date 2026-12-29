import { useRef } from "react";
import { Button, LinearProgress, TextField, ToggleButton, ToggleButtonGroup } from "@mui/material";
import ClosedCaptionIcon from "@mui/icons-material/ClosedCaption";
import SubtitlesIcon from "@mui/icons-material/Subtitles";
import TitleIcon from "@mui/icons-material/Title";
import ItemHeading from "./ItemHeading.jsx";
import SizeField from "./SizeField.jsx";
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

function AutoCaptions({ captions, disabled, onStart }) {
  const { progress, message, installed, cancel } = captions;
  if (progress) {
    const { listening, percent } = progress;
    const waiting = listening && !percent;
    return (
      <div className="text-options-captions" role="status">
        <div className="text-options-heading">
          <span>{listening ? "Listening" : "Downloading"}…{waiting ? "" : ` ${percent}%`}</span>
          <Button size="small" onClick={cancel}>Cancel</Button>
        </div>
        <LinearProgress variant={waiting ? "indeterminate" : "determinate"} value={percent} aria-label="Auto captions" />
      </div>
    );
  }

  return (
    <div className="text-options-captions">
      <Button fullWidth variant="outlined" size="small" startIcon={<ClosedCaptionIcon />} disabled={disabled} onClick={onStart}>Auto captions</Button>
      {message
        ? <p className={message.failed ? "part-options-error" : "part-options-note"} role="status">{message.text}</p>
        : !installed && <p className="part-options-note">Auto captions needs a 200 MB download the first time.</p>}
    </div>
  );
}

export default function TextOptions({ item, inputRef, captions, canCaption, steps, onAdd, onCaptions, onChange, onDelete, onDeleteAll }) {
  const typingRef = useRef(null);
  const startTyping = () => {
    typingRef.current = {};
  };
  const stepTo = (target) => {
    startTyping();
    steps.onStep(target);
  };

  return (
    <div className="part-options" onPointerUp={blurControls}>
      <div className="text-options-add">
        <Button variant="outlined" size="small" startIcon={<TitleIcon />} onClick={() => onAdd("text")}>Add text</Button>
        <Button variant="outlined" size="small" startIcon={<SubtitlesIcon />} onClick={() => onAdd("subtitle")}>Add subtitle</Button>
      </div>
      <AutoCaptions captions={captions} disabled={!canCaption} onStart={onCaptions} />
      <ItemHeading
        title={item?.kind === "subtitle" ? "Subtitle" : "Text"}
        steps={{ ...steps, onStep: stepTo }}
        nextHint="Next (Ctrl + Enter)"
        onDelete={onDelete}
      />
      {!item && (
        <p className="part-options-note">
          Text can go anywhere on the video. Subtitles share one place and style, and Auto captions writes them from what's said into your mic. Click one on the video or the timeline to change it.
        </p>
      )}

      {item && (
        <>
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
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.target.blur();
              } else if (e.key === "Enter" && e.ctrlKey) {
                e.preventDefault();
                if (steps.next) {
                  stepTo(steps.next);
                }
              }
            }}
          />

          {item.kind === "subtitle" && (
            <div className="text-options-heading">
              <p className="part-options-note">The style and place below apply to every subtitle.</p>
              {steps.count > 1 && <Button size="small" color="error" onClick={onDeleteAll}>Delete all</Button>}
            </div>
          )}

          <h5 id="text-font">Font</h5>
          <ToggleButtonGroup exclusive fullWidth size="small" color="primary" className="text-options-fonts" aria-labelledby="text-font" value={item.font} onChange={(_event, font) => font && onChange({ font })}>
            {TEXT_FONTS.map(({ name, label, weight }) => (
              <ToggleButton key={name} value={name} style={{ fontFamily: `"${name}"`, fontWeight: weight }}>{label}</ToggleButton>
            ))}
          </ToggleButtonGroup>

          <SizeField
            label="Size"
            min={TEXT_SIZES.text[0] * 100}
            max={TEXT_SIZES.text[1] * 100}
            step={0.5}
            value={item.size * 100}
            onChange={(size, typing) => onChange({ size: size / 100 }, typing)}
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
